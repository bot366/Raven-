BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS cleanup_jobs_transfer_delete_unique
  ON cleanup_jobs(transfer_id,job_type)
  WHERE transfer_id IS NOT NULL AND job_type='delete_transfer';
COMMIT;
