BEGIN;

ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_purpose_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_purpose_check
  CHECK (purpose IN ('invite','email_verification','password_reset','admin_bootstrap','key_wrapper_update'));

-- Stage 2: durable metadata, recipient, chunk-attempt, quota and cleanup foundation.
CREATE TABLE IF NOT EXISTS trusted_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trusted_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version > 0),
  fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CHECK (owner_user_id <> trusted_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS trusted_keys_active_unique
  ON trusted_keys(owner_user_id, trusted_user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'uploading'
    CHECK (state IN ('draft','uploading','verifying','ready','expired','cancelled','failed')),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  declared_size_bytes bigint NOT NULL CHECK (declared_size_bytes > 0),
  encrypted_size_bytes bigint NOT NULL DEFAULT 0 CHECK (encrypted_size_bytes >= 0),
  chunk_size_bytes integer NOT NULL CHECK (chunk_size_bytes BETWEEN 1048576 AND 16777216),
  chunk_count integer NOT NULL CHECK (chunk_count BETWEEN 1 AND 1000),
  content_type text NOT NULL DEFAULT 'application/octet-stream',
  protocol_version integer NOT NULL DEFAULT 1 CHECK (protocol_version > 0),
  recipient_count integer NOT NULL DEFAULT 0 CHECK (recipient_count BETWEEN 0 AND 1),
  reservation_bytes bigint NOT NULL CHECK (reservation_bytes >= 0),
  reservation_expires_at timestamptz NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz,
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (encrypted_size_bytes <= declared_size_bytes + (chunk_count * 64))
);
CREATE UNIQUE INDEX IF NOT EXISTS transfers_owner_idempotency_unique ON transfers(owner_user_id,idempotency_key);
CREATE INDEX IF NOT EXISTS transfers_owner_state_created_idx
  ON transfers(owner_user_id,state,created_at DESC);
CREATE INDEX IF NOT EXISTS transfers_expiry_idx
  ON transfers(expires_at) WHERE state='ready';

CREATE TABLE IF NOT EXISTS recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL UNIQUE REFERENCES transfers(id) ON DELETE CASCADE,
  recipient_type text NOT NULL CHECK (recipient_type IN ('registered','guest')),
  user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  guest_email text,
  credential_hash char(64),
  revoked_at timestamptz,
  expires_at timestamptz,
  last_accessed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (recipient_type='registered' AND user_id IS NOT NULL AND credential_hash IS NULL)
    OR
    (recipient_type='guest' AND user_id IS NULL AND credential_hash IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS recipients_user_idx ON recipients(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS key_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  recipient_key_version integer NOT NULL CHECK (recipient_key_version > 0),
  protocol_version integer NOT NULL CHECK (protocol_version > 0),
  envelope jsonb NOT NULL,
  sender_signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(transfer_id,recipient_id,recipient_key_version)
);

CREATE TABLE IF NOT EXISTS transfer_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  plaintext_size_bytes integer NOT NULL CHECK (plaintext_size_bytes > 0),
  ciphertext_size_bytes integer CHECK (ciphertext_size_bytes > 0),
  ciphertext_sha256 char(64),
  nonce text,
  accepted_object_key text UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','verified','failed')),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(transfer_id,chunk_index),
  CHECK (
    (state='verified' AND accepted_object_key IS NOT NULL AND ciphertext_sha256 IS NOT NULL AND nonce IS NOT NULL AND verified_at IS NOT NULL)
    OR state <> 'verified'
  )
);
CREATE INDEX IF NOT EXISTS transfer_chunks_transfer_idx ON transfer_chunks(transfer_id,chunk_index);

CREATE TABLE IF NOT EXISTS chunk_upload_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  object_key text NOT NULL UNIQUE,
  idempotency_key text NOT NULL,
  state text NOT NULL DEFAULT 'issued' CHECK (state IN ('issued','uploaded','verifying','accepted','rejected','deleted')),
  expected_size_bytes integer NOT NULL CHECK (expected_size_bytes > 0),
  expected_sha256 char(64) CHECK (expected_sha256 IS NULL OR expected_sha256 ~ '^[a-f0-9]{64}$'),
  verified_size_bytes integer,
  verified_sha256 char(64),
  upload_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  FOREIGN KEY (transfer_id,chunk_index) REFERENCES transfer_chunks(transfer_id,chunk_index) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS chunk_attempts_idempotency_unique ON chunk_upload_attempts(transfer_id,chunk_index,idempotency_key);
CREATE INDEX IF NOT EXISTS chunk_attempts_state_expiry_idx ON chunk_upload_attempts(state,upload_expires_at);
CREATE INDEX IF NOT EXISTS chunk_attempts_chunk_idx ON chunk_upload_attempts(transfer_id,chunk_index,created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','push')),
  provider text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE(notification_id,channel)
);
CREATE INDEX IF NOT EXISTS notification_deliveries_retry_idx
  ON notification_deliveries(status,next_attempt_at);

CREATE TABLE IF NOT EXISTS usage_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  committed_bytes bigint NOT NULL DEFAULT 0 CHECK (committed_bytes >= 0),
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO usage_accounts(user_id)
SELECT id FROM users ON CONFLICT(user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  transfer_id uuid REFERENCES transfers(id) ON DELETE SET NULL,
  operation text NOT NULL CHECK (operation IN ('reserve','commit','release_reservation','release_committed','adjustment')),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  idempotency_key text NOT NULL UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_records_user_created_idx ON usage_records(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid REFERENCES transfers(id) ON DELETE SET NULL,
  object_key text,
  job_type text NOT NULL CHECK (job_type IN ('delete_object','delete_transfer','release_reservation','reconcile')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  run_after timestamptz NOT NULL DEFAULT now(),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS cleanup_jobs_due_idx ON cleanup_jobs(status,run_after);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  scanned_objects bigint NOT NULL DEFAULT 0 CHECK (scanned_objects >= 0),
  discrepancy_count bigint NOT NULL DEFAULT 0 CHECK (discrepancy_count >= 0),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Existing users get a zero-balance ledger account; future users are provisioned lazily.
CREATE OR REPLACE FUNCTION raven_reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'usage_records is append-only';
END;
$$;
DROP TRIGGER IF EXISTS usage_records_no_update ON usage_records;
CREATE TRIGGER usage_records_no_update BEFORE UPDATE OR DELETE ON usage_records
  FOR EACH ROW EXECUTE FUNCTION raven_reject_ledger_mutation();

CREATE OR REPLACE FUNCTION raven_reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
CREATE OR REPLACE FUNCTION raven_reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
END;
$$;
DROP TRIGGER IF EXISTS admin_audit_logs_no_update ON admin_audit_logs;
CREATE TRIGGER admin_audit_logs_no_update BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION raven_reject_audit_mutation();

COMMIT;
),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz,
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (encrypted_size_bytes <= declared_size_bytes + (chunk_count * 64))
);
CREATE INDEX IF NOT EXISTS transfers_owner_state_created_idx
  ON transfers(owner_user_id,state,created_at DESC);
CREATE INDEX IF NOT EXISTS transfers_expiry_idx
  ON transfers(expires_at) WHERE state='ready';

CREATE TABLE IF NOT EXISTS recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL UNIQUE REFERENCES transfers(id) ON DELETE CASCADE,
  recipient_type text NOT NULL CHECK (recipient_type IN ('registered','guest')),
  user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  guest_email text,
  credential_hash char(64),
  revoked_at timestamptz,
  expires_at timestamptz,
  last_accessed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (recipient_type='registered' AND user_id IS NOT NULL AND credential_hash IS NULL)
    OR
    (recipient_type='guest' AND user_id IS NULL AND credential_hash IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS recipients_user_idx ON recipients(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS key_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  recipient_key_version integer NOT NULL CHECK (recipient_key_version > 0),
  protocol_version integer NOT NULL CHECK (protocol_version > 0),
  envelope jsonb NOT NULL,
  sender_signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(transfer_id,recipient_id,recipient_key_version)
);

CREATE TABLE IF NOT EXISTS transfer_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  plaintext_size_bytes integer NOT NULL CHECK (plaintext_size_bytes > 0),
  ciphertext_size_bytes integer CHECK (ciphertext_size_bytes > 0),
  ciphertext_sha256 char(64),
  nonce text,
  accepted_object_key text UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','verified','failed')),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(transfer_id,chunk_index),
  CHECK (
    (state='verified' AND accepted_object_key IS NOT NULL AND ciphertext_sha256 IS NOT NULL AND nonce IS NOT NULL AND verified_at IS NOT NULL)
    OR state <> 'verified'
  )
);
CREATE INDEX IF NOT EXISTS transfer_chunks_transfer_idx ON transfer_chunks(transfer_id,chunk_index);

CREATE TABLE IF NOT EXISTS chunk_upload_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  object_key text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'issued' CHECK (state IN ('issued','uploaded','verifying','accepted','rejected','deleted')),
  expected_size_bytes integer NOT NULL CHECK (expected_size_bytes > 0),
  expected_sha256 char(64) CHECK (expected_sha256 IS NULL OR expected_sha256 ~ '^[a-f0-9]{64}$'),
  verified_size_bytes integer,
  verified_sha256 char(64),
  upload_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  FOREIGN KEY (transfer_id,chunk_index) REFERENCES transfer_chunks(transfer_id,chunk_index) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chunk_attempts_state_expiry_idx ON chunk_upload_attempts(state,upload_expires_at);
CREATE INDEX IF NOT EXISTS chunk_attempts_chunk_idx ON chunk_upload_attempts(transfer_id,chunk_index,created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','push')),
  provider text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE(notification_id,channel)
);
CREATE INDEX IF NOT EXISTS notification_deliveries_retry_idx
  ON notification_deliveries(status,next_attempt_at);

CREATE TABLE IF NOT EXISTS usage_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  committed_bytes bigint NOT NULL DEFAULT 0 CHECK (committed_bytes >= 0),
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO usage_accounts(user_id)
SELECT id FROM users ON CONFLICT(user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  transfer_id uuid REFERENCES transfers(id) ON DELETE SET NULL,
  operation text NOT NULL CHECK (operation IN ('reserve','commit','release_reservation','release_committed','adjustment')),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  idempotency_key text NOT NULL UNIQUE,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_records_user_created_idx ON usage_records(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS cleanup_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid REFERENCES transfers(id) ON DELETE SET NULL,
  object_key text,
  job_type text NOT NULL CHECK (job_type IN ('delete_object','delete_transfer','release_reservation','reconcile')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  run_after timestamptz NOT NULL DEFAULT now(),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS cleanup_jobs_due_idx ON cleanup_jobs(status,run_after);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  scanned_objects bigint NOT NULL DEFAULT 0 CHECK (scanned_objects >= 0),
  discrepancy_count bigint NOT NULL DEFAULT 0 CHECK (discrepancy_count >= 0),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Existing users get a zero-balance ledger account; future users are provisioned lazily.
CREATE OR REPLACE FUNCTION raven_reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'usage_records is append-only';
END;
$$;
DROP TRIGGER IF EXISTS usage_records_no_update ON usage_records;
CREATE TRIGGER usage_records_no_update BEFORE UPDATE OR DELETE ON usage_records
  FOR EACH ROW EXECUTE FUNCTION raven_reject_ledger_mutation();

CREATE OR REPLACE FUNCTION raven_reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only';
END;
$$;
DROP TRIGGER IF EXISTS admin_audit_logs_no_update ON admin_audit_logs;
CREATE TRIGGER admin_audit_logs_no_update BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION raven_reject_audit_mutation();

COMMIT;
