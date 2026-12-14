import { pool, transaction } from "./db.js";
import { deleteObject, listStoredObjects, storageDriver } from "./storage.js";

async function queueExpiryNotifications(){
  const audience="WITH audience AS ( SELECT id AS transfer_id,owner_user_id AS user_id FROM transfers UNION SELECT r.transfer_id,r.user_id FROM recipients r WHERE r.user_id IS NOT NULL AND r.revoked_at IS NULL ) INSERT INTO notifications(user_id,notification_type,payload) SELECT a.user_id,$1,jsonb_build_object('transferId',t.id,'fileName',t.file_name) FROM transfers t JOIN audience a ON a.transfer_id=t.id WHERE t.state='ready' AND t.expires_at<=$2::timestamptz AND t.expires_at>$3::timestamptz AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id=a.user_id AND n.notification_type=$1 AND n.payload->>'transferId'=t.id::text)";
  await pool.query(audience,["transfer_expiring_12h",new Date(Date.now()+12*60*60*1000),new Date(Date.now()+60*60*1000)]);
  await pool.query(audience,["transfer_expiring_1h",new Date(Date.now()+60*60*1000),new Date()]);
}


export async function runCleanupCycle(){
  await pool.query("UPDATE cleanup_jobs SET status='failed',run_after=now() WHERE status='running' AND created_at<now()-interval '15 minutes'");
  await pool.query(`UPDATE transfers SET state='expired',updated_at=now()
    WHERE (state='ready' AND expires_at<=now())
       OR (state='uploading' AND reservation_expires_at<=now())`);
  await queueExpiryNotifications();
  await pool.query(`INSERT INTO cleanup_jobs(transfer_id,job_type,status)
    SELECT t.id,'delete_transfer','queued'
    FROM transfers t
    WHERE t.state IN ('expired','cancelled')
      AND NOT EXISTS (
        SELECT 1 FROM cleanup_jobs j
        WHERE j.transfer_id=t.id AND j.job_type='delete_transfer' AND j.status IN ('queued','running','done','failed')
      ) ON CONFLICT DO NOTHING`);
  const jobs=await transaction(async client=>{
    const q=await client.query(`SELECT id,transfer_id FROM cleanup_jobs
      WHERE job_type='delete_transfer' AND status IN ('queued','failed') AND run_after<=now()
      ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 10`);
    for(const job of q.rows)await client.query("UPDATE cleanup_jobs SET status='running',attempts=attempts+1 WHERE id=$1",[job.id]);
    return q.rows as {id:string;transfer_id:string}[];
  });
  for(const job of jobs){
    try{
      const objects=await pool.query(`SELECT object_key FROM chunk_upload_attempts WHERE transfer_id=$1
        UNION SELECT accepted_object_key AS object_key FROM transfer_chunks WHERE transfer_id=$1 AND accepted_object_key IS NOT NULL`,[job.transfer_id]);
      for(const item of objects.rows)await deleteObject(item.object_key);
      await transaction(async client=>{
        const transfer=await client.query("SELECT owner_user_id,encrypted_size_bytes,reservation_bytes,completed_at FROM transfers WHERE id=$1 FOR UPDATE",[job.transfer_id]);
        if(transfer.rowCount){
          const row=transfer.rows[0];
          const completed=!!row.completed_at;
          const bytes=Number(completed?row.encrypted_size_bytes:row.reservation_bytes);
          const operation=completed?"release_committed":"release_reservation";
          const ledger=await client.query(
            "INSERT INTO usage_records(user_id,transfer_id,operation,bytes,idempotency_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id",
            [row.owner_user_id,job.transfer_id,operation,bytes,"transfer:"+job.transfer_id+":cleanup:"+operation]
          );
          if(ledger.rowCount){
            if(completed)await client.query("UPDATE usage_accounts SET committed_bytes=GREATEST(0,committed_bytes-$2),updated_at=now() WHERE user_id=$1",[row.owner_user_id,bytes]);
            else await client.query("UPDATE usage_accounts SET reserved_bytes=GREATEST(0,reserved_bytes-$2),updated_at=now() WHERE user_id=$1",[row.owner_user_id,bytes]);
          }
          await client.query("DELETE FROM key_envelopes WHERE transfer_id=$1",[job.transfer_id]);
          await client.query("DELETE FROM recipients WHERE transfer_id=$1",[job.transfer_id]);
          await client.query("DELETE FROM chunk_upload_attempts WHERE transfer_id=$1",[job.transfer_id]);
          await client.query("UPDATE transfer_chunks SET state='failed',ciphertext_size_bytes=NULL,ciphertext_sha256=NULL,nonce=NULL,accepted_object_key=NULL,verified_at=NULL WHERE transfer_id=$1",[job.transfer_id]);
        }
        await client.query("UPDATE cleanup_jobs SET status='done',completed_at=now(),last_error_code=NULL WHERE id=$1",[job.id]);
      });
    }catch(error){
      await pool.query("UPDATE cleanup_jobs SET status='failed',run_after=now()+make_interval(mins=>LEAST(60,GREATEST(1,attempts*2))),last_error_code=$2 WHERE id=$1",[job.id,(error as Error).name||"cleanup_error"]);
    }
  }

  const objectJobs=await transaction(async client=>{
    const q=await client.query(`SELECT id,object_key FROM cleanup_jobs
      WHERE job_type='delete_object' AND status IN ('queued','failed') AND run_after<=now()
      ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 25`);
    for(const job of q.rows)await client.query("UPDATE cleanup_jobs SET status='running',attempts=attempts+1 WHERE id=$1",[job.id]);
    return q.rows as {id:string;object_key:string}[];
  });
  for(const job of objectJobs){
    try{
      if(job.object_key)await deleteObject(job.object_key);
      await pool.query("UPDATE cleanup_jobs SET status='done',completed_at=now(),last_error_code=NULL WHERE id=$1",[job.id]);
    }catch(error){
      await pool.query("UPDATE cleanup_jobs SET status='failed',run_after=now()+make_interval(mins=>LEAST(60,GREATEST(1,attempts*2))),last_error_code=$2 WHERE id=$1",[job.id,(error as Error).name||"object_delete_error"]);
    }
  }
}

export async function runStorageReconciliation(){
  if(storageDriver()==="local")return {skipped:true,reason:"local_storage"};
  const run=await pool.query("INSERT INTO reconciliation_runs(status) VALUES('running') RETURNING id");
  const runId=run.rows[0].id as string;
  let scanned=0;
  let orphaned=0;
  let missing=0;
  try{
    const [attemptResult,acceptedResult]=await Promise.all([
      pool.query("SELECT object_key FROM chunk_upload_attempts WHERE state IN ('issued','uploaded','verifying') AND upload_expires_at>now()"),
      pool.query("SELECT accepted_object_key AS object_key FROM transfer_chunks WHERE state='verified' AND accepted_object_key IS NOT NULL")
    ]);
    const expected=new Set<string>([
      ...attemptResult.rows.map((row: { object_key: string })=>String(row.object_key)),
      ...acceptedResult.rows.map((row: { object_key: string })=>String(row.object_key))
    ]);
    const expectedAccepted=new Set<string>(acceptedResult.rows.map(row=>String(row.object_key)));
    const found=new Set<string>();
    let token:string|undefined;
    do{
      const page=await listStoredObjects("raven/transfers/",token);
      for(const item of page.Contents||[]){
        if(!item.Key)continue;
        scanned++;
        found.add(item.Key);
        if(!expected.has(item.Key)){
          const existing=await pool.query(`SELECT 1 FROM cleanup_jobs WHERE job_type='delete_object' AND object_key=$1 AND status IN ('queued','running','failed') LIMIT 1`,[item.Key]);
          if(!existing.rowCount){
            await pool.query("INSERT INTO cleanup_jobs(object_key,job_type,status) VALUES($1,'delete_object','queued')",[item.Key]);
            orphaned++;
          }
        }
      }
      token=page.IsTruncated?(page as {NextContinuationToken?:string}).NextContinuationToken||undefined:undefined;
    }while(token);
    for(const key of expectedAccepted)if(!found.has(key))missing++;
    await pool.query(
      "UPDATE reconciliation_runs SET completed_at=now(),status='completed',scanned_objects=$2,discrepancy_count=$3,summary=$4 WHERE id=$1",
      [runId,scanned,orphaned+missing,JSON.stringify({orphanedObjectsQueued:orphaned,missingExpectedObjects:missing})]
    );
    return {scanned,orphaned,missing};
  }catch(error){
    await pool.query("UPDATE reconciliation_runs SET completed_at=now(),status='failed',scanned_objects=$2,discrepancy_count=$3,summary=$4 WHERE id=$1",
      [runId,scanned,orphaned+missing,JSON.stringify({errorCode:(error as Error).name||"reconciliation_error"})]);
    throw error;
  }
}

export function startCleanupWorker(log:{error:(obj:unknown,message?:string)=>void}){
  const run=()=>runCleanupCycle().catch(error=>log.error({error},"Raven cleanup cycle failed"));
  const reconcile=()=>runStorageReconciliation().catch(error=>log.error({error},"Raven storage reconciliation failed"));
  void run();
  void reconcile();
  const cleanupTimer=setInterval(run,60_000);
  cleanupTimer.unref();
  const reconcileTimer=setInterval(reconcile,6*60*60*1000);
  reconcileTimer.unref();
}
