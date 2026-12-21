import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "./db.js";
import { assertStorageConfigured, createDownloadUrl, verifyAndPromote, storageDriver, storeLocalAttempt, storeObjectAttempt, readLocalObject } from "./storage.js";
import { config } from "./config.js";
import { createPublicKey, verify as verifySignature } from "node:crypto";

type Options = {
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  getUserId: (request: FastifyRequest) => string;
};
const CHUNK_SIZE=8*1024*1024;
const MAX_FILE=500*1024*1024;
const createSchema=z.object({
  fileName:z.string().trim().min(1).max(255).refine(v=>!/[\\/\\0]/.test(v)),
  sizeBytes:z.number().int().positive().max(MAX_FILE),
  contentType:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+-]*\/[A-Za-z0-9][A-Za-z0-9.+-]*$/).max(127).default("application/octet-stream")
});
const completeSchema=z.object({
  attemptId:z.string().uuid(),
  sha256:z.string().regex(/^[a-f0-9]{64}$/i),
  nonce:z.string().regex(/^[A-Za-z0-9+/]{16}$/)
});

export async function registerTransferRoutes(app:FastifyInstance,options:Options){
  const auth={preHandler:options.authenticate as any};

  app.post("/api/v1/transfers",auth,async(request,reply)=>{
    try{assertStorageConfigured();}catch{return reply.code(503).send({error:"storage_not_configured",message:"Raven storage is not configured yet."});}
    const parsed=createSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:"invalid_transfer",message:"Check the file name and size. V1 supports files up to 500 MB."});
    const owner=options.getUserId(request),{fileName,sizeBytes,contentType}=parsed.data;
    const idempotency=request.headers["idempotency-key"];
    if(typeof idempotency!=="string"||idempotency.length<16||idempotency.length>128)return reply.code(400).send({error:"idempotency_key_required",message:"Send a unique Idempotency-Key header for this transfer request."});
    const fingerprint=createHash("sha256").update(JSON.stringify({fileName,sizeBytes,contentType})).digest("hex");
    const count=Math.ceil(sizeBytes/CHUNK_SIZE),reserve=sizeBytes+count*16;
    try{
      const transfer=await transaction(async db=>{
        const prior=await db.query("SELECT id,state,chunk_count,created_at,request_fingerprint FROM transfers WHERE owner_user_id=$1 AND idempotency_key=$2",[owner,idempotency]);
        if(prior.rowCount){
          if(prior.rows[0].request_fingerprint!==fingerprint)throw new Error("IDEMPOTENCY_CONFLICT");
          return {...prior.rows[0],replayed:true};
        }
        await db.query("INSERT INTO usage_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING",[owner]);
        const q=await db.query("SELECT a.committed_bytes,a.reserved_bytes,p.active_storage_bytes,p.max_file_bytes FROM usage_accounts a JOIN users u ON u.id=a.user_id JOIN plans p ON p.id=u.plan_id WHERE a.user_id=$1 FOR UPDATE OF a",[owner]);
        if(!q.rowCount)throw new Error("ACCOUNT_MISSING");
        const usage=q.rows[0];
        if(sizeBytes>Number(usage.max_file_bytes))throw new Error("FILE_LIMIT");
        if(Number(usage.committed_bytes)+Number(usage.reserved_bytes)+reserve>Number(usage.active_storage_bytes))throw new Error("QUOTA_LIMIT");
        const t=await db.query("INSERT INTO transfers(owner_user_id,state,file_name,declared_size_bytes,chunk_size_bytes,chunk_count,content_type,reservation_bytes,reservation_expires_at,idempotency_key,request_fingerprint) VALUES($1,'uploading',$2,$3,$4,$5,$6,$7,now()+interval '24 hours',$8,$9) RETURNING id,state,chunk_count,created_at",[owner,fileName,sizeBytes,CHUNK_SIZE,count,contentType,reserve,idempotency,fingerprint]);
        for(let i=0;i<count;i++){
          const plain=Math.min(CHUNK_SIZE,sizeBytes-i*CHUNK_SIZE);
          await db.query("INSERT INTO transfer_chunks(transfer_id,chunk_index,plaintext_size_bytes) VALUES($1,$2,$3)",[t.rows[0].id,i,plain]);
        }
        await db.query("UPDATE usage_accounts SET reserved_bytes=reserved_bytes+$2,updated_at=now() WHERE user_id=$1",[owner,reserve]);
        await db.query("INSERT INTO usage_records(user_id,transfer_id,operation,bytes,idempotency_key) VALUES($1,$2,'reserve',$3,$4)",[owner,t.rows[0].id,reserve,`transfer:${t.rows[0].id}:reserve`]);
        return t.rows[0];
      });
      return reply.code(transfer.replayed?200:201).send({transferId:transfer.id,state:transfer.state,chunkSize:CHUNK_SIZE,chunkCount:transfer.chunk_count,createdAt:transfer.created_at,replayed:!!transfer.replayed});
    }catch(error){
      const code=(error as Error).message;
      if(code==="IDEMPOTENCY_CONFLICT")return reply.code(409).send({error:"idempotency_conflict",message:"That Idempotency-Key was already used with different transfer details."});
      if(code==="FILE_LIMIT")return reply.code(413).send({error:"file_too_large",message:"This file exceeds your plan limit."});
      if(code==="QUOTA_LIMIT")return reply.code(409).send({error:"quota_exceeded",message:"There is not enough available storage quota."});
      if(code==="ACCOUNT_MISSING")return reply.code(404).send({error:"account_not_found",message:"Account not found."});
      throw error;
    }
  });


  app.post("/api/v1/transfers/:transferId/cancel",auth,async(request,reply)=>{
    const id=z.string().uuid().safeParse((request.params as any).transferId);
    if(!id.success)return reply.code(400).send({error:"invalid_transfer",message:"Invalid transfer identifier."});
    const result=await transaction(async db=>{
      const q=await db.query("SELECT state FROM transfers WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",[id.data,options.getUserId(request)]);
      if(!q.rowCount)return "NOT_FOUND";
      if(["cancelled","expired"].includes(q.rows[0].state))return "ALREADY_CLOSED";
      if(!["uploading","ready"].includes(q.rows[0].state))return "NOT_CANCELLABLE";
      await db.query("UPDATE transfers SET state='cancelled',cancelled_at=now(),updated_at=now() WHERE id=$1",[id.data]);
      await db.query("INSERT INTO cleanup_jobs(transfer_id,job_type,status) VALUES($1,'delete_transfer','queued') ON CONFLICT DO NOTHING",[id.data]);
      return "CANCELLED";
    });
    if(result==="NOT_FOUND")return reply.code(404).send({error:"not_found",message:"Transfer not found."});
    if(result==="NOT_CANCELLABLE")return reply.code(409).send({error:"not_cancellable",message:"This transfer cannot be cancelled in its current state."});
    return {cancelled:result==="CANCELLED",alreadyClosed:result==="ALREADY_CLOSED"};
  });

  app.get("/api/v1/transfers",auth,async request=>{
    const r=await pool.query("SELECT t.id,t.state,t.file_name,t.declared_size_bytes,t.encrypted_size_bytes,t.chunk_count,t.created_at,t.completed_at,t.expires_at,(SELECT recipient_type FROM recipients r WHERE r.transfer_id=t.id LIMIT 1) AS recipient_type FROM transfers t WHERE t.owner_user_id=$1 ORDER BY t.created_at DESC LIMIT 100",[options.getUserId(request)]);
    return {transfers:r.rows};
  });

  app.post("/api/v1/transfers/:transferId/chunks/:index/attempts",auth,async(request,reply)=>{
    const params=request.params as any;
    const id=z.string().uuid().safeParse(params.transferId),index=z.coerce.number().int().min(0).safeParse(params.index);
    if(!id.success||!index.success)return reply.code(400).send({error:"invalid_chunk",message:"Invalid transfer or chunk identifier."});
    try{assertStorageConfigured();}catch{return reply.code(503).send({error:"storage_not_configured",message:"Raven storage is not configured yet."});}
    const idempotency=request.headers["idempotency-key"];
    if(typeof idempotency!=="string"||idempotency.length<16||idempotency.length>128)return reply.code(400).send({error:"idempotency_key_required",message:"Send an Idempotency-Key header for this upload attempt."});
    const attemptId=randomUUID(),key=`raven/transfers/${id.data}/chunks/${index.data}/attempts/${attemptId}`;
    let authorizationStage="database";
    try{
      const record=await transaction(async db=>{
        const prior=await db.query("SELECT id,object_key,expected_size_bytes,upload_expires_at,state FROM chunk_upload_attempts WHERE transfer_id=$1 AND chunk_index=$2 AND idempotency_key=$3",[id.data,index.data,idempotency]);
        if(prior.rowCount){
          if(prior.rows[0].state!=="issued"||new Date(prior.rows[0].upload_expires_at).getTime()<Date.now())throw new Error("ATTEMPT_EXPIRED");
          const meta=await db.query("SELECT content_type FROM transfers WHERE id=$1 AND owner_user_id=$2",[id.data,options.getUserId(request)]);
          if(!meta.rowCount)throw new Error("NOT_FOUND");
          return {...prior.rows[0],contentType:meta.rows[0].content_type};
        }
        const c=await db.query("SELECT c.plaintext_size_bytes,c.state,t.state AS transfer_state,t.content_type,t.reservation_expires_at FROM transfer_chunks c JOIN transfers t ON t.id=c.transfer_id WHERE c.transfer_id=$1 AND c.chunk_index=$2 AND t.owner_user_id=$3 FOR UPDATE OF c,t",[id.data,index.data,options.getUserId(request)]);
        if(!c.rowCount)throw new Error("NOT_FOUND");
        if(c.rows[0].transfer_state!=="uploading"||c.rows[0].state==="verified"||new Date(c.rows[0].reservation_expires_at).getTime()<Date.now())throw new Error("NOT_UPLOADABLE");
        const size=Number(c.rows[0].plaintext_size_bytes)+16;
        const a=await db.query("INSERT INTO chunk_upload_attempts(id,transfer_id,chunk_index,object_key,idempotency_key,expected_size_bytes,upload_expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes') RETURNING id,object_key,expected_size_bytes,upload_expires_at",[attemptId,id.data,index.data,key,idempotency,size]);
        return {...a.rows[0],contentType:c.rows[0].content_type};
      });
      const uploadUrl=`/api/v1/transfers/${id.data}/chunks/${index.data}/attempts/${record.id}/content`;
      return reply.code(201).send({attemptId:record.id,uploadUrl,uploadMode:storageDriver()==="local"?"local":"proxy",expiresAt:record.upload_expires_at,expectedCiphertextBytes:record.expected_size_bytes,requiredHeaders:{"Content-Type":"application/octet-stream"}});
    }catch(error){
      const code=(error as Error)?.message;
      if(code==="NOT_FOUND")return reply.code(404).send({error:"not_found",message:"Transfer chunk not found."});
      if(code==="NOT_UPLOADABLE")return reply.code(409).send({error:"chunk_not_uploadable",message:"This chunk is not accepting uploads."});
      if(code==="ATTEMPT_EXPIRED")return reply.code(410).send({error:"attempt_expired",message:"That idempotent attempt has expired. Use a new Idempotency-Key."});
      const detail=error instanceof Error?error.message:String(code||"Unknown error");
      const metadata=(error as any)?.$metadata;
      request.log.error({
        err:error,
        stage:authorizationStage,
        transferId:id.data,
        chunkIndex:index.data,
        errorName:(error as any)?.name,
        errorCode:(error as any)?.Code||(error as any)?.code,
        errorMessage:detail,
        httpStatus:metadata?.httpStatusCode,
        storageRequestId:metadata?.requestId
      },"Upload authorization failed");
      return reply.code(authorizationStage==="storage_url_signing"?502:500).send({
        error:"upload_authorization_failed",
        stage:authorizationStage,
        requestId:request.id,
        message:"Raven could not authorize this chunk upload. Retry once; if it continues, share the request ID with support."
      });
    }
  });


  app.put("/api/v1/transfers/:transferId/chunks/:index/attempts/:attemptId/content",auth,async(request,reply)=>{
    const p=request.params as any,id=z.string().uuid().safeParse(p.transferId),index=z.coerce.number().int().min(0).safeParse(p.index),attemptId=z.string().uuid().safeParse(p.attemptId);
    if(!id.success||!index.success||!attemptId.success)return reply.code(400).send({error:"invalid_upload",message:"Invalid upload identifiers."});
    const bytes=request.body;
    if(!Buffer.isBuffer(bytes))return reply.code(400).send({error:"invalid_body",message:"Send the encrypted chunk as application/octet-stream."});
    const q=await pool.query("SELECT a.object_key,a.expected_size_bytes,a.state,a.upload_expires_at FROM chunk_upload_attempts a JOIN transfers t ON t.id=a.transfer_id WHERE a.id=$1 AND a.transfer_id=$2 AND a.chunk_index=$3 AND t.owner_user_id=$4",[attemptId.data,id.data,index.data,options.getUserId(request)]);
    if(!q.rowCount)return reply.code(404).send({error:"attempt_not_found",message:"Upload attempt not found."});
    const row=q.rows[0];
    if(row.state!=="issued"||new Date(row.upload_expires_at).getTime()<Date.now())return reply.code(410).send({error:"attempt_expired",message:"Create a new upload attempt."});
    if(bytes.byteLength!==Number(row.expected_size_bytes))return reply.code(413).send({error:"wrong_chunk_size",message:"Encrypted chunk size does not match the expected size."});
    try{
      if(storageDriver()==="local") await storeLocalAttempt(row.object_key,bytes);
      else await storeObjectAttempt(row.object_key,bytes);
    }catch(error){
      if((error as NodeJS.ErrnoException).code==="EEXIST")return reply.code(409).send({error:"attempt_already_uploaded",message:"This upload attempt already contains data."});
      request.log.error({err:error,transferId:id.data,chunkIndex:index.data},"Encrypted chunk storage failed");
      return reply.code(502).send({error:"chunk_storage_failed",message:"Raven could not store this encrypted chunk. Retry the upload."});
    }
    await pool.query("UPDATE chunk_upload_attempts SET state='uploaded' WHERE id=$1",[attemptId.data]);
    return {uploaded:true,bytes:bytes.byteLength};
  });

  app.post("/api/v1/transfers/:transferId/chunks/:index/complete",auth,async(request,reply)=>{
    const p=request.params as any,id=z.string().uuid().safeParse(p.transferId),index=z.coerce.number().int().min(0).safeParse(p.index),body=completeSchema.safeParse(request.body);
    if(!id.success||!index.success||!body.success)return reply.code(400).send({error:"invalid_completion",message:"Provide a valid attempt ID, 96-bit nonce and SHA-256 digest."});
    try{assertStorageConfigured();}catch{return reply.code(503).send({error:"storage_not_configured",message:"Raven storage is not configured yet."});}
    const owner=options.getUserId(request);
    try{
      const result=await transaction(async db=>{
        const q=await db.query("SELECT a.*,c.state AS chunk_state,t.state AS transfer_state,t.chunk_count,t.reservation_bytes,t.reservation_expires_at,t.owner_user_id FROM chunk_upload_attempts a JOIN transfer_chunks c ON c.transfer_id=a.transfer_id AND c.chunk_index=a.chunk_index JOIN transfers t ON t.id=a.transfer_id WHERE a.id=$1 AND a.transfer_id=$2 AND a.chunk_index=$3 FOR UPDATE OF a,c,t",[body.data.attemptId,id.data,index.data]);
        if(!q.rowCount||q.rows[0].owner_user_id!==owner)throw new Error("NOT_FOUND");
        const row=q.rows[0];
        if(row.chunk_state==="verified")return {alreadyVerified:true,transferReady:row.transfer_state==="ready"};
        if(!["issued","uploaded"].includes(row.state)||new Date(row.upload_expires_at).getTime()<Date.now())throw new Error("ATTEMPT_EXPIRED");
        if(row.transfer_state!=="uploading"||new Date(row.reservation_expires_at).getTime()<Date.now())throw new Error("TRANSFER_CLOSED");
        await db.query("UPDATE chunk_upload_attempts SET state='verifying',expected_sha256=$2 WHERE id=$1",[row.id,body.data.sha256]);
        const acceptedKey=`raven/transfers/${id.data}/chunks/${index.data}/accepted`;
        const verified=await verifyAndPromote(row.object_key,acceptedKey,Number(row.expected_size_bytes),body.data.sha256);
        await db.query("UPDATE transfer_chunks SET state='verified',ciphertext_size_bytes=$3,ciphertext_sha256=$4,nonce=$5,accepted_object_key=$6,verified_at=now() WHERE transfer_id=$1 AND chunk_index=$2",[id.data,index.data,verified.size,verified.sha256,body.data.nonce,acceptedKey]);
        await db.query("UPDATE chunk_upload_attempts SET state='accepted',verified_size_bytes=$2,verified_sha256=$3,verified_at=now() WHERE id=$1",[row.id,verified.size,verified.sha256]);
        const count=await db.query("SELECT count(*)::int AS n FROM transfer_chunks WHERE transfer_id=$1 AND state='verified'",[id.data]);
        let ready=false;
        if(Number(count.rows[0].n)===Number(row.chunk_count)){
          const total=await db.query("SELECT COALESCE(sum(ciphertext_size_bytes),0)::bigint AS n FROM transfer_chunks WHERE transfer_id=$1",[id.data]);
          const bytes=Number(total.rows[0].n);
          await db.query("UPDATE transfers SET state='ready',encrypted_size_bytes=$2,completed_at=now(),expires_at=now()+interval '24 hours',updated_at=now() WHERE id=$1",[id.data,bytes]);
          await db.query("UPDATE recipients SET expires_at=now()+interval '24 hours' WHERE transfer_id=$1",[id.data]);
          await db.query("UPDATE usage_accounts SET reserved_bytes=reserved_bytes-$2,committed_bytes=committed_bytes+$3,updated_at=now() WHERE user_id=$1",[owner,Number(row.reservation_bytes),bytes]);
          await db.query("INSERT INTO usage_records(user_id,transfer_id,operation,bytes,idempotency_key) VALUES($1,$2,'commit',$3,$4),($1,$2,'release_reservation',$5,$6)",[owner,id.data,bytes,`transfer:${id.data}:commit`,Number(row.reservation_bytes),`transfer:${id.data}:reservation-release`]);
          ready=true;
        }else{
          await db.query("UPDATE transfers SET reservation_expires_at=now()+interval '24 hours',updated_at=now() WHERE id=$1",[id.data]);
        }
        return {alreadyVerified:false,transferReady:ready,verifiedSize:verified.size,verifiedSha256:verified.sha256};
      });
      return {success:true,...result};
    }catch(error){
      const code=(error as Error).message;
      if(code==="NOT_FOUND")return reply.code(404).send({error:"not_found",message:"Upload attempt not found."});
      if(code==="ATTEMPT_EXPIRED")return reply.code(410).send({error:"attempt_expired",message:"Create a fresh upload attempt."});
      if(code==="TRANSFER_CLOSED")return reply.code(409).send({error:"transfer_closed",message:"Transfer is no longer accepting chunks."});
      if(code==="OBJECT_SIZE_MISMATCH"||code==="OBJECT_HASH_MISMATCH"||code==="PROMOTED_OBJECT_VERIFICATION_FAILED")return reply.code(422).send({error:"object_verification_failed",message:"The uploaded ciphertext failed independent verification."});
      request.log.error({error:code},"Chunk verification failed");
      return reply.code(502).send({error:"storage_verification_failed",message:"Raven could not verify this chunk. Retry with a new upload attempt."});
    }
  });

  app.get("/api/v1/transfers/:transferId/chunks",auth,async(request,reply)=>{
    const id=z.string().uuid().safeParse((request.params as any).transferId);
    if(!id.success)return reply.code(400).send({error:"invalid_transfer",message:"Invalid transfer identifier."});
    const t=await pool.query("SELECT id,state,chunk_count FROM transfers WHERE id=$1 AND owner_user_id=$2",[id.data,options.getUserId(request)]);
    if(!t.rowCount)return reply.code(404).send({error:"not_found",message:"Transfer not found."});
    const c=await pool.query("SELECT chunk_index,plaintext_size_bytes,ciphertext_size_bytes,ciphertext_sha256,nonce,state,verified_at FROM transfer_chunks WHERE transfer_id=$1 ORDER BY chunk_index",[id.data]);
    return {transferId:id.data,state:t.rows[0].state,chunkCount:t.rows[0].chunk_count,chunks:c.rows};
  });


  app.post("/api/v1/transfers/:transferId/chunks/:index/download",auth,async(request,reply)=>{
    const p=request.params as any,id=z.string().uuid().safeParse(p.transferId),index=z.coerce.number().int().min(0).safeParse(p.index);
    if(!id.success||!index.success)return reply.code(400).send({error:"invalid_chunk",message:"Invalid transfer or chunk identifier."});
    try{assertStorageConfigured();}catch{return reply.code(503).send({error:"storage_not_configured",message:"Raven storage is not configured yet."});}
    const recipient=await pool.query(
      "SELECT c.accepted_object_key,t.state,t.expires_at FROM transfers t JOIN transfer_chunks c ON c.transfer_id=t.id LEFT JOIN recipients r ON r.transfer_id=t.id AND r.user_id=$3 AND r.recipient_type='registered' AND r.revoked_at IS NULL WHERE t.id=$1 AND c.chunk_index=$2 AND (t.owner_user_id=$3 OR r.id IS NOT NULL) AND c.state='verified' AND t.state IN ('uploading','ready') AND (t.expires_at IS NULL OR t.expires_at>now()) AND (r.expires_at IS NULL OR r.expires_at>now())",
      [id.data,index.data,options.getUserId(request)]
    );
    if(!recipient.rowCount)return reply.code(404).send({error:"chunk_unavailable",message:"This verified chunk is not available to this recipient."});
    if(storageDriver()==="local")return {downloadPath:`/api/v1/transfers/${id.data}/chunks/${index.data}/content`};
    const downloadUrl=await createDownloadUrl(recipient.rows[0].accepted_object_key,300);
    return {downloadUrl,expiresInSeconds:300};
  });


  app.get("/api/v1/transfers/:transferId/chunks/:index/content",auth,async(request,reply)=>{
    if(storageDriver()!=="local")return reply.code(404).send({error:"not_found",message:"Direct content route is only used by local storage mode."});
    const p=request.params as any,id=z.string().uuid().safeParse(p.transferId),index=z.coerce.number().int().min(0).safeParse(p.index);
    if(!id.success||!index.success)return reply.code(400).send({error:"invalid_chunk",message:"Invalid transfer or chunk identifier."});
    const q=await pool.query(
      "SELECT c.accepted_object_key,c.ciphertext_size_bytes,c.ciphertext_sha256,c.nonce FROM transfer_chunks c JOIN transfers t ON t.id=c.transfer_id LEFT JOIN recipients r ON r.transfer_id=t.id AND r.user_id=$3 AND r.revoked_at IS NULL WHERE t.id=$1 AND c.chunk_index=$2 AND c.state='verified' AND t.state IN ('uploading','ready') AND (t.owner_user_id=$3 OR r.id IS NOT NULL) AND (t.expires_at IS NULL OR t.expires_at>now()) AND (r.expires_at IS NULL OR r.expires_at>now())",
      [id.data,index.data,options.getUserId(request)]
    );
    if(!q.rowCount)return reply.code(404).send({error:"chunk_unavailable",message:"Verified chunk is unavailable."});
    const bytes=await readLocalObject(q.rows[0].accepted_object_key);
    reply.header("Content-Type","application/octet-stream");
    reply.header("Content-Length",String(bytes.byteLength));
    reply.header("X-Raven-SHA256",q.rows[0].ciphertext_sha256.trim());
    reply.header("X-Raven-Nonce",q.rows[0].nonce);
    return reply.send(bytes);
  });


  const envelopeSchema=z.object({
    protocolVersion:z.literal(1),transferId:z.string().uuid(),recipientKeyVersion:z.number().int().positive(),
    ephemeralPublicKey:z.string().min(40).max(60),salt:z.string().min(40).max(60),
    nonce:z.string().min(16).max(24),ciphertext:z.string().min(40).max(80),
    senderSigningPublicKey:z.string().min(40).max(60),signature:z.string().min(80).max(100)
  });

  app.get("/api/v1/users/lookup",auth,async(request,reply)=>{
    const username=z.string().trim().toLowerCase().min(3).max(24).safeParse((request.query as any)?.username);
    if(!username.success)return reply.code(400).send({error:"invalid_username",message:"Enter a valid Raven username."});
    const q=await pool.query(
      "SELECT u.id,u.username,k.key_version,k.key_agreement_public_key,k.signing_public_key,k.fingerprint FROM users u JOIN user_keys k ON k.user_id=u.id AND k.retired_at IS NULL WHERE u.username=$1 AND u.status='active' LIMIT 1",
      [username.data]
    );
    if(!q.rowCount)return reply.code(404).send({error:"recipient_not_found",message:"No active Raven account with an encryption identity was found."});
    const row=q.rows[0];
    return {userId:row.id,username:row.username,keyVersion:row.key_version,keyAgreementPublicKey:Buffer.from(row.key_agreement_public_key).toString("base64"),signingPublicKey:Buffer.from(row.signing_public_key).toString("base64"),fingerprint:row.fingerprint};
  });

  app.post("/api/v1/transfers/:transferId/recipient",auth,async(request,reply)=>{
    const transferId=z.string().uuid().safeParse((request.params as any).transferId);
    const body=z.object({username:z.string().trim().toLowerCase().min(3).max(24),envelope:envelopeSchema}).safeParse(request.body);
    if(!transferId.success||!body.success)return reply.code(400).send({error:"invalid_recipient",message:"Recipient details or encrypted key envelope are invalid."});
    if(body.data.envelope.transferId!==transferId.data)return reply.code(400).send({error:"envelope_transfer_mismatch",message:"The key envelope belongs to a different transfer."});
    const senderId=options.getUserId(request);
    const transfer=await pool.query("SELECT id,state,recipient_count FROM transfers WHERE id=$1 AND owner_user_id=$2",[transferId.data,senderId]);
    if(!transfer.rowCount)return reply.code(404).send({error:"transfer_not_found",message:"Transfer not found."});
    if(!["uploading","ready"].includes(transfer.rows[0].state)||Number(transfer.rows[0].recipient_count)>0)return reply.code(409).send({error:"recipient_locked",message:"This transfer already has a recipient or is no longer available."});
    const [recipient,sender]=await Promise.all([
      pool.query("SELECT u.id,k.key_version FROM users u JOIN user_keys k ON k.user_id=u.id AND k.retired_at IS NULL WHERE u.username=$1 AND u.status='active'",[body.data.username]),
      pool.query("SELECT k.signing_public_key FROM user_keys k WHERE k.user_id=$1 AND k.retired_at IS NULL",[senderId])
    ]);
    if(!recipient.rowCount)return reply.code(404).send({error:"recipient_not_found",message:"Recipient account or encryption identity not found."});
    if(!sender.rowCount)return reply.code(409).send({error:"sender_key_missing",message:"Set up your encryption identity first."});
    const envelope=body.data.envelope;
    if(Number(envelope.recipientKeyVersion)!==Number(recipient.rows[0].key_version) ||
      envelope.senderSigningPublicKey!==Buffer.from(sender.rows[0].signing_public_key).toString("base64")) {
      return reply.code(409).send({error:"key_changed",message:"A recipient or sender encryption key changed. Refresh the key details and try again."});
    }
    try {
      const prefix=Buffer.from("302a300506032b6570032100","hex");
      const publicKey=createPublicKey({key:Buffer.concat([prefix,Buffer.from(sender.rows[0].signing_public_key)]),format:"der",type:"spki"});
      const payload=["RAVEN-KEY-ENVELOPE-v1",envelope.protocolVersion,envelope.transferId,envelope.recipientKeyVersion,envelope.ephemeralPublicKey,envelope.salt,envelope.nonce,envelope.ciphertext,envelope.senderSigningPublicKey].join("\n");
      if(!verifySignature(null,Buffer.from(payload,"utf8"),publicKey,Buffer.from(envelope.signature,"base64")))return reply.code(400).send({error:"invalid_envelope_signature",message:"Raven could not verify the sender's signature."});
      await transaction(async db=>{
        const locked=await db.query("SELECT recipient_count FROM transfers WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",[transferId.data,senderId]);
        if(!locked.rowCount||Number(locked.rows[0].recipient_count)>0)throw new Error("RECIPIENT_ALREADY_SET");
        const inserted=await db.query("INSERT INTO recipients(transfer_id,recipient_type,user_id) VALUES($1,'registered',$2) RETURNING id",[transferId.data,recipient.rows[0].id]);
        await db.query("INSERT INTO key_envelopes(transfer_id,recipient_id,recipient_key_version,protocol_version,envelope,sender_signature) VALUES($1,$2,$3,1,$4,$5)",[transferId.data,inserted.rows[0].id,envelope.recipientKeyVersion,JSON.stringify(envelope),envelope.signature]);
        await db.query("UPDATE transfers SET recipient_count=1,updated_at=now() WHERE id=$1",[transferId.data]);
        await db.query("INSERT INTO notifications(user_id,notification_type,payload) VALUES($1,'transfer_received',$2)",[recipient.rows[0].id,JSON.stringify({transferId:transferId.data})]);
      });
    } catch(error) {
      if((error as Error).message==="RECIPIENT_ALREADY_SET")return reply.code(409).send({error:"recipient_locked",message:"A recipient has already been assigned."});
      throw error;
    }
    return reply.code(201).send({recipientAdded:true});
  });

  app.post("/api/v1/transfers/:transferId/guest",auth,async(request,reply)=>{
    const transferId=z.string().uuid().safeParse((request.params as any).transferId);
    const body=z.object({accessToken:z.string().min(40).max(64),envelope:envelopeSchema}).safeParse(request.body);
    if(!transferId.success||!body.success)return reply.code(400).send({error:"invalid_guest_recipient",message:"Guest access details are invalid."});
    if(body.data.envelope.transferId!==transferId.data||body.data.envelope.recipientKeyVersion!==1)return reply.code(400).send({error:"invalid_guest_envelope",message:"The guest key envelope does not match this transfer."});
    const senderId=options.getUserId(request);
    const sender=await pool.query("SELECT k.signing_public_key FROM user_keys k WHERE k.user_id=$1 AND k.retired_at IS NULL",[senderId]);
    if(!sender.rowCount)return reply.code(409).send({error:"sender_key_missing",message:"Set up your encryption identity first."});
    const envelope=body.data.envelope;
    if(envelope.senderSigningPublicKey!==Buffer.from(sender.rows[0].signing_public_key).toString("base64"))return reply.code(409).send({error:"sender_key_changed",message:"Your encryption identity changed. Refresh and try again."});
    const prefix=Buffer.from("302a300506032b6570032100","hex");
    const publicKey=createPublicKey({key:Buffer.concat([prefix,Buffer.from(sender.rows[0].signing_public_key)]),format:"der",type:"spki"});
    const payload=["RAVEN-KEY-ENVELOPE-v1",envelope.protocolVersion,envelope.transferId,envelope.recipientKeyVersion,envelope.ephemeralPublicKey,envelope.salt,envelope.nonce,envelope.ciphertext,envelope.senderSigningPublicKey].join("\n");
    if(!verifySignature(null,Buffer.from(payload,"utf8"),publicKey,Buffer.from(envelope.signature,"base64")))return reply.code(400).send({error:"invalid_envelope_signature",message:"Raven could not verify the sender's signature."});
    const tokenHash=createHash("sha256").update(body.data.accessToken).digest("hex");
    try{
      await transaction(async db=>{
        const transfer=await db.query("SELECT recipient_count,state FROM transfers WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",[transferId.data,senderId]);
        if(!transfer.rowCount)throw new Error("TRANSFER_NOT_FOUND");
        if(transfer.rows[0].state!=="uploading"||Number(transfer.rows[0].recipient_count)>0)throw new Error("RECIPIENT_ALREADY_SET");
        const inserted=await db.query("INSERT INTO recipients(transfer_id,recipient_type,credential_hash) VALUES($1,'guest',$2) RETURNING id",[transferId.data,tokenHash]);
        await db.query("INSERT INTO key_envelopes(transfer_id,recipient_id,recipient_key_version,protocol_version,envelope,sender_signature) VALUES($1,$2,1,1,$3,$4)",[transferId.data,inserted.rows[0].id,JSON.stringify(envelope),envelope.signature]);
        await db.query("UPDATE transfers SET recipient_count=1,updated_at=now() WHERE id=$1",[transferId.data]);
      });
    }catch(error){
      if((error as Error).message==="TRANSFER_NOT_FOUND")return reply.code(404).send({error:"transfer_not_found",message:"Transfer not found."});
      if((error as Error).message==="RECIPIENT_ALREADY_SET")return reply.code(409).send({error:"recipient_locked",message:"A recipient has already been assigned."});
      throw error;
    }
    return reply.code(201).send({guestRecipientAdded:true});
  });

  app.post("/api/v1/transfers/:transferId/guest/revoke",auth,async(request,reply)=>{
    const transferId=z.string().uuid().safeParse((request.params as any).transferId);
    if(!transferId.success)return reply.code(400).send({error:"invalid_transfer",message:"Invalid transfer identifier."});
    const result=await pool.query(
      "UPDATE recipients r SET revoked_at=now() FROM transfers t WHERE r.transfer_id=t.id AND t.id=$1 AND t.owner_user_id=$2 AND r.recipient_type='guest' AND r.revoked_at IS NULL RETURNING r.id",
      [transferId.data,options.getUserId(request)]
    );
    if(!result.rowCount)return reply.code(404).send({error:"guest_not_found",message:"No active guest recipient was found for this transfer."});
    return {revoked:true};
  });

  app.post("/api/v1/guest/open",async(request,reply)=>{
    const body=z.object({accessToken:z.string().min(40).max(64)}).safeParse(request.body);
    if(!body.success)return reply.code(400).send({error:"invalid_guest_token",message:"The guest access token is invalid."});
    const tokenHash=createHash("sha256").update(body.data.accessToken).digest("hex");
    const q=await pool.query(
      "SELECT t.id,t.file_name,t.declared_size_bytes,t.encrypted_size_bytes,t.chunk_count,t.state,t.expires_at,u.id AS sender_user_id,u.username AS sender_username,k.key_version AS sender_key_version,k.signing_public_key,k.fingerprint AS sender_fingerprint,ke.envelope FROM recipients r JOIN transfers t ON t.id=r.transfer_id JOIN key_envelopes ke ON ke.recipient_id=r.id JOIN users u ON u.id=t.owner_user_id JOIN user_keys k ON k.user_id=u.id AND k.signing_public_key=decode(ke.envelope->>'senderSigningPublicKey','base64') WHERE r.recipient_type='guest' AND r.credential_hash=$1 AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>now()) AND t.state IN ('uploading','ready') AND (t.expires_at IS NULL OR t.expires_at>now())",
      [tokenHash]
    );
    if(!q.rowCount)return reply.code(404).send({error:"guest_transfer_unavailable",message:"This guest transfer is invalid, revoked or expired."});
    const row=q.rows[0];
    await pool.query("UPDATE recipients SET last_accessed_at=now() WHERE credential_hash=$1",[tokenHash]);
    const chunks=await pool.query("SELECT chunk_index,plaintext_size_bytes,ciphertext_size_bytes,ciphertext_sha256,nonce,state FROM transfer_chunks WHERE transfer_id=$1 ORDER BY chunk_index",[row.id]);
    return {
      transfer:{id:row.id,fileName:row.file_name,declaredSizeBytes:Number(row.declared_size_bytes),encryptedSizeBytes:Number(row.encrypted_size_bytes),chunkCount:row.chunk_count,state:row.state,expiresAt:row.expires_at},
      sender:{userId:row.sender_user_id,username:row.sender_username,keyVersion:row.sender_key_version,signingPublicKey:Buffer.from(row.signing_public_key).toString("base64"),fingerprint:row.sender_fingerprint},
      envelope:row.envelope,chunks:chunks.rows,trusted:false
    };
  });

  app.post("/api/v1/guest/chunks/:index/download",async(request,reply)=>{
    const body=z.object({accessToken:z.string().min(40).max(64)}).safeParse(request.body);
    const index=z.coerce.number().int().min(0).safeParse((request.params as any).index);
    if(!body.success||!index.success)return reply.code(400).send({error:"invalid_guest_download",message:"Guest download details are invalid."});
    try{assertStorageConfigured();}catch{return reply.code(503).send({error:"storage_not_configured",message:"Raven storage is not configured yet."});}
    const tokenHash=createHash("sha256").update(body.data.accessToken).digest("hex");
    const q=await pool.query(
      "SELECT c.accepted_object_key FROM recipients r JOIN transfers t ON t.id=r.transfer_id JOIN transfer_chunks c ON c.transfer_id=t.id WHERE r.recipient_type='guest' AND r.credential_hash=$1 AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>now()) AND t.state IN ('uploading','ready') AND (t.expires_at IS NULL OR t.expires_at>now()) AND c.chunk_index=$2 AND c.state='verified'",
      [tokenHash,index.data]
    );
    if(!q.rowCount)return reply.code(404).send({error:"guest_chunk_unavailable",message:"This verified chunk is not available."});
    if(storageDriver()==="local")return reply.code(503).send({error:"guest_local_storage_unsupported",message:"Guest downloads require configured object storage."});
    const downloadUrl=await createDownloadUrl(q.rows[0].accepted_object_key,300);
    await pool.query("UPDATE recipients SET last_accessed_at=now() WHERE credential_hash=$1",[tokenHash]);
    return {downloadUrl,expiresInSeconds:300};
  });

  app.get("/api/v1/inbox",auth,async request=>{
    const q=await pool.query(
      "SELECT t.id,t.file_name,t.declared_size_bytes,t.encrypted_size_bytes,t.chunk_count,t.state,t.created_at,t.expires_at,u.username AS sender_username,u.id AS sender_user_id,k.key_version AS sender_key_version,k.fingerprint AS sender_fingerprint,ke.envelope FROM recipients r JOIN transfers t ON t.id=r.transfer_id JOIN key_envelopes ke ON ke.recipient_id=r.id JOIN users u ON u.id=t.owner_user_id JOIN user_keys k ON k.user_id=u.id AND k.signing_public_key=decode(ke.envelope->>'senderSigningPublicKey','base64') WHERE r.user_id=$1 AND r.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now()) ORDER BY t.created_at DESC LIMIT 100",
      [options.getUserId(request)]
    );
    return {transfers:q.rows};
  });

  app.get("/api/v1/inbox/:transferId",auth,async(request,reply)=>{
    const id=z.string().uuid().safeParse((request.params as any).transferId);
    if(!id.success)return reply.code(400).send({error:"invalid_transfer",message:"Invalid transfer identifier."});
    const q=await pool.query(
      "SELECT t.id,t.file_name,t.declared_size_bytes,t.encrypted_size_bytes,t.chunk_count,t.state,t.expires_at,u.id AS sender_user_id,u.username AS sender_username,k.key_version AS sender_key_version,k.signing_public_key,k.fingerprint AS sender_fingerprint,ke.envelope,r.id AS recipient_id FROM recipients r JOIN transfers t ON t.id=r.transfer_id JOIN key_envelopes ke ON ke.recipient_id=r.id JOIN users u ON u.id=t.owner_user_id JOIN user_keys k ON k.user_id=u.id AND k.signing_public_key=decode(ke.envelope->>'senderSigningPublicKey','base64') WHERE t.id=$1 AND r.user_id=$2 AND r.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())",
      [id.data,options.getUserId(request)]
    );
    if(!q.rowCount)return reply.code(404).send({error:"transfer_not_found",message:"Transfer not found or expired."});
    const row=q.rows[0];
    const chunks=await pool.query("SELECT chunk_index,plaintext_size_bytes,ciphertext_size_bytes,ciphertext_sha256,nonce,state FROM transfer_chunks WHERE transfer_id=$1 ORDER BY chunk_index",[id.data]);
    const trusted=await pool.query("SELECT 1 FROM trusted_keys WHERE owner_user_id=$1 AND trusted_user_id=$2 AND key_version=$3 AND fingerprint=$4 AND revoked_at IS NULL",[options.getUserId(request),row.sender_user_id,row.sender_key_version,row.sender_fingerprint]);
    return {transfer:{id:row.id,fileName:row.file_name,declaredSizeBytes:Number(row.declared_size_bytes),encryptedSizeBytes:Number(row.encrypted_size_bytes),chunkCount:row.chunk_count,state:row.state,expiresAt:row.expires_at},sender:{userId:row.sender_user_id,username:row.sender_username,keyVersion:row.sender_key_version,signingPublicKey:Buffer.from(row.signing_public_key).toString("base64"),fingerprint:row.sender_fingerprint},envelope:row.envelope,chunks:chunks.rows,trusted:!!trusted.rowCount};
  });

  app.post("/api/v1/trusted-keys",auth,async(request,reply)=>{
    const body=z.object({userId:z.string().uuid(),keyVersion:z.number().int().positive(),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),replace:z.boolean().optional()}).safeParse(request.body);
    if(!body.success)return reply.code(400).send({error:"invalid_trusted_key",message:"Trusted key details are invalid."});
    const key=await pool.query("SELECT fingerprint FROM user_keys WHERE user_id=$1 AND key_version=$2",[body.data.userId,body.data.keyVersion]);
    if(!key.rowCount||key.rows[0].fingerprint!==body.data.fingerprint)return reply.code(409).send({error:"fingerprint_mismatch",message:"The key fingerprint no longer matches."});
    const result=await transaction(async db=>{
      const owner=options.getUserId(request);
      await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[owner]);
      const existing=await db.query("SELECT key_version,fingerprint FROM trusted_keys WHERE owner_user_id=$1 AND trusted_user_id=$2 AND revoked_at IS NULL FOR UPDATE",[owner,body.data.userId]);
      if(existing.rowCount){
        const trusted=existing.rows[0];
        if(Number(trusted.key_version)!==body.data.keyVersion||trusted.fingerprint!==body.data.fingerprint){
          if(!body.data.replace)return "KEY_CHANGED";
          await db.query("UPDATE trusted_keys SET key_version=$3,fingerprint=$4,accepted_at=now() WHERE owner_user_id=$1 AND trusted_user_id=$2 AND revoked_at IS NULL",[owner,body.data.userId,body.data.keyVersion,body.data.fingerprint]);
          return "REPLACED";
        }
        return "ALREADY_TRUSTED";
      }
      await db.query("INSERT INTO trusted_keys(owner_user_id,trusted_user_id,key_version,fingerprint) VALUES($1,$2,$3,$4)",[owner,body.data.userId,body.data.keyVersion,body.data.fingerprint]);
      return "TRUSTED";
    });
    if(result==="KEY_CHANGED")return reply.code(409).send({error:"trusted_key_changed",message:"This person's encryption key has changed. Raven stopped the transfer to protect your files."});
    return reply.code(result==="TRUSTED"?201:200).send({trusted:true,firstSeen:result==="TRUSTED",replaced:result==="REPLACED"});
  });

  app.get("/api/v1/notifications",auth,async request=>{
    const q=await pool.query("SELECT id,notification_type,payload,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",[options.getUserId(request)]);
    return {notifications:q.rows};
  });

  app.post("/api/v1/notifications/:notificationId/read",auth,async(request,reply)=>{
    const id=z.string().uuid().safeParse((request.params as any).notificationId);
    if(!id.success)return reply.code(400).send({error:"invalid_notification",message:"Invalid notification identifier."});
    const result=await pool.query("UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id",[id.data,options.getUserId(request)]);
    if(!result.rowCount)return reply.code(404).send({error:"notification_not_found",message:"Notification not found."});
    return {read:true};
  });

  app.get("/api/v1/storage/usage",auth,async request=>{
    const owner=options.getUserId(request);
    await pool.query("INSERT INTO usage_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING",[owner]);
    const q=await pool.query("SELECT committed_bytes,reserved_bytes FROM usage_accounts WHERE user_id=$1",[owner]);
    return {committedBytes:Number(q.rows[0].committed_bytes),reservedBytes:Number(q.rows[0].reserved_bytes)};
  });
}
