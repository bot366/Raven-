BEGIN;

CREATE TABLE IF NOT EXISTS user_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version > 0),
  key_agreement_algorithm text NOT NULL CHECK (key_agreement_algorithm = 'X25519'),
  key_agreement_public_key bytea NOT NULL CHECK (octet_length(key_agreement_public_key) = 32),
  signing_algorithm text NOT NULL CHECK (signing_algorithm = 'Ed25519'),
  signing_public_key bytea NOT NULL CHECK (octet_length(signing_public_key) = 32),
  fingerprint char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  UNIQUE(user_id, key_version),
  UNIQUE(user_id, fingerprint)
);

CREATE UNIQUE INDEX IF NOT EXISTS user_keys_one_active_version
  ON user_keys(user_id) WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS user_key_wrappers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key_id uuid NOT NULL REFERENCES user_keys(id) ON DELETE CASCADE,
  wrapper_type text NOT NULL CHECK (wrapper_type IN ('password', 'recovery')),
  format_version integer NOT NULL CHECK (format_version > 0),
  kdf_algorithm text NOT NULL,
  kdf_parameters jsonb NOT NULL,
  salt bytea NOT NULL CHECK (octet_length(salt) >= 16),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) >= 16),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_key_id, wrapper_type)
);

CREATE INDEX IF NOT EXISTS user_key_wrappers_key_idx ON user_key_wrappers(user_key_id);

COMMIT;
