import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "./db.js";
import { assertStorageConfigured, createUploadUrl, createDownloadUrl, verifyAndPromote, storageDriver, storeLocalAttempt, readLocalObject } from "./storage.js";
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

  app.get("/api/v1/transfers",auth,async request=>{
    const r=await pool.query("SELECT id,state,file_name,declared_size_bytes,encrypted_size_bytes,chunk_count,created_at,completed_at,expires_at FROM transfers WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 100",[options.getUserId(request)]);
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
        const a=await db.query("INSERT INTO chunk_upload_attempts(id,transfer_id,chunk_index,object_key,idempotency_key,expected_size_bytes,upload_expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes') RETURNING id,expected_size_bytes,upload_expires_at",[attemptId,id.data,index.data,key,idempotency,size]);
        return {...a.rows[0],contentType:c.rows[0].content_type};
      });
      const uploadUrl=storageDriver()==="r2"
        ? await createUploadUrl(record.object_key,record.contentType,Number(record.expected_size_bytes),300)
        : `/api/v1/transfers/${id.data}/chunks/${index.data}/attempts/${record.id}/content`;
      return reply.code(201).send({attemptId:record.id,uploadUrl,uploadMode:storageDriver(),expiresAt:record.upload_expires_at,expectedCiphertextBytes:record.expected_size_bytes,requiredHeaders:{"Content-Type":record.contentType}});
    }catch(error){
      if((error as Error).message==="NOT_FOUND")return reply.code(404).send({error:"not_found",message:"Transfer chunk not found."});
      if((error as Error).message==="NOT_UPLOADABLE")return reply.code(409).send({error:"chunk_not_uploadable",message:"This chunk is not accepting uploads."});
      if((error as Error).message==="ATTEMPT_EXPIRED")return reply.code(410).send({error:"attempt_expired",message:"That idempotent attempt has expired. Use a new Idempotency-Key."});
      throw error;
    }
  });


  app.put("/api/v1/transfers/:transferId/chunks/:index/attempts/:attemptId/content",auth,async(request,reply)=>{
    if(storageDriver()!=="local")return reply.code(404).send({error:"not_found",message:"This upload route is only used by local storage mode."});
    const p=request.params as any,id=z.string().uuid().safeParse(p.transferId),index=z.coerce.number().int().min(0).safeParse(p.index),attemptId=z.string().uuid().safeParse(p.attemptId);
    if(!id.success||!index.success||!attemptId.success)return reply.code(400).send({error:"invalid_upload",message:"Invalid upload identifiers."});
    const bytes=request.body;
    if(!Buffer.isBuffer(bytes))return reply.code(400).send({error:"invalid_body",message:"Send the encrypted chunk as application/octet-stream."});
    const q=await pool.query("SELECT a.object_key,a.expected_size_bytes,a.state,a.upload_expires_at FROM chunk_upload_attempts a JOIN transfers t ON t.id=a.transfer_id WHERE a.id=$1 AND a.transfer_id=$2 AND a.chunk_index=$3 AND t.owner_user_id=$4",[attemptId.data,id.data,index.data,options.getUserId(request)]);
    if(!q.rowCount)return reply.code(404).send({error:"attempt_not_found",message:"Upload attempt not found."});
    const row=q.rows[0];
    if(row.state!=="issued"||new Date(row.upload_expires_at).getTime()<Date.now())return reply.code(410).send({error:"attempt_expired",message:"Create a new upload attempt."});
    if(bytes.byteLength!==Number(row.expected_size_bytes))return reply.code(413).send({error:"wrong_chunk_size",message:"Encrypted chunk size does not match the expected size."});
    try{await storeLocalAttempt(row.object_key,bytes);}catch(error){
      if((error as NodeJS.ErrnoException).code==="EEXIST")return reply.code(409).send({error:"attempt_already_uploaded",message:"This upload attempt already contains data."});
      throw error;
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
          await db.query("UPDATE usage_accounts SET reserved_bytes=reserved_bytes-$2,committed_bytes=committed_bytes+$3,updated_at=now() WHERE user_id=$1",[owner,Number(row.reservation_bytes),bytes]);
          await db.query("INSERT INTO usage_records(user_id,transfer_id,operation,bytes,idempotency_key) VALUES($1,$2,'commit',$3,$4),($1,$2,'release_reservation',$5,$6)",[owner,id.data,bytes,`transfer:${id.data}:commit`,Number(row.reservation_bytes),`transfer:${id.data}:reservation-release`]);
          ready=true;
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
      "SELECT c.accepted_object_key,t.state,t.expires_at FROM recipients r JOIN transfers t ON t.id=r.transfer_id JOIN transfer_chunks c ON c.transfer_id=t.id WHERE t.id=$1 AND c.chunk_index=$2 AND r.user_id=$3 AND r.recipient_type='registered' AND r.revoked_at IS NULL AND c.state='verified' AND t.state IN ('uploading','ready') AND (t.expires_at IS NULL OR t.expires_at>now()) AND (r.expires_at IS NULL OR r.expires_at>now())",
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
      "SELECT c.accepted_object_key,c.ciphertext_size_bytes,c.ciphertext_sha256,c.nonce FROM transfer_chunks c JOIN transfers t ON t.id=c.transfer_id LEFT JOIN recipients r ON r.transfer_id=t.id AND r.user_id=$3 AND r.revoked_at IS NULL WHERE t.id=$1 AND c.chunk_index=$2 AND c.state='verified' AND (t.owner_user_id=$3 OR r.id IS NOT NULL) AND (t.expires_at IS NULL OR t.expires_at>now())",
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

  app.get("/api/v1/storage/usage",auth,async request=>{
    const owner=options.getUserId(request);
    await pool.query("INSERT INTO usage_accounts(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING",[owner]);
    const q=await pool.query("SELECT committed_bytes,reserved_bytes FROM usage_accounts WHERE user_id=$1",[owner]);
    return {committedBytes:Number(q.rows[0].committed_bytes),reservedBytes:Number(q.rows[0].reserved_bytes)};
  });
}
