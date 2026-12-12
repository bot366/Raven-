BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 slug text NOT NULL UNIQUE,
 name text NOT NULL,
 max_file_bytes bigint NOT NULL CHECK(max_file_bytes>0),
 active_storage_bytes bigint NOT NULL CHECK(active_storage_bytes>0),
 max_recipients integer NOT NULL CHECK(max_recipients>0),
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO plans(slug,name,max_file_bytes,active_storage_bytes,max_recipients)
VALUES('free','Free',524288000,2147483648,1) ON CONFLICT(slug) DO NOTHING;
CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL,
 password_hash text NOT NULL,
 role text NOT NULL DEFAULT 'user' CHECK(role IN ('user','support_admin','super_admin','pending_admin')),
 plan_id uuid NOT NULL REFERENCES plans(id),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','closed')),
 email_verified_at timestamptz,
 notification_preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users(lower(email));
CREATE INDEX IF NOT EXISTS users_plan_id_idx ON users(plan_id);
CREATE UNIQUE INDEX IF NOT EXISTS users_single_admin_bootstrap_idx ON users(role) WHERE role IN ('super_admin','pending_admin');
CREATE TABLE IF NOT EXISTS sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash char(64) NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 user_agent text,
 ip_address inet
);
CREATE INDEX IF NOT EXISTS sessions_user_active_idx ON sessions(user_id,expires_at) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS auth_tokens (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 purpose text NOT NULL CHECK(purpose IN ('invite','email_verification','password_reset','admin_bootstrap')),
 token_hash char(64) NOT NULL UNIQUE,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_purpose_expiry_idx ON auth_tokens(user_id,purpose,expires_at);
CREATE INDEX IF NOT EXISTS auth_tokens_active_expiry_idx ON auth_tokens(purpose,expires_at) WHERE consumed_at IS NULL;
CREATE TABLE IF NOT EXISTS admin_audit_logs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
 action text NOT NULL,
 target_type text,
 target_id text,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_logs_actor_created_idx ON admin_audit_logs(actor_user_id,created_at DESC);
COMMIT;
