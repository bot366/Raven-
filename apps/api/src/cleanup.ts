import { pool, transaction } from "./db.js";
import { deleteObject } from "./storage.js";

export async function runCleanupCycle(){
  await pool.query("UPDATE cleanup_jobs SET status='failed',run_after=now() WHERE status='running' AND created_at<now()-interval '15 minutes'");
  await pool.query(`UPDATE transfers SET state='expired',updated_at=now()
    WHERE (state='ready' AND expires_at<=now())
       OR (state='uploading' AND reservation_expires_at<=now())`);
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
}

export function startCleanupWorker(log:{error:(obj:unknown,message?:string)=>void}){
  const run=()=>runCleanupCycle().catch(error=>log.error({error},"Raven cleanup cycle failed"));
  void run();
  const timer=setInterval(run,60_000);
  timer.unref();
}
