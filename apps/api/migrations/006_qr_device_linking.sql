-- Per-device registrations and one-time QR linking.
-- The API stores only public keys, hashes, signatures and encrypted key envelopes.
CREATE TABLE IF NOT EXISTS raven_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_label text NOT NULL CHECK (char_length(device_label) BETWEEN 1 AND 80),
  key_agreement_algorithm text NOT NULL CHECK (key_agreement_algorithm = 'X25519'),
  key_agreement_public_key bytea NOT NULL CHECK (octet_length(key_agreement_public_key) = 32),
  signing_algorithm text NOT NULL CHECK (signing_algorithm = 'Ed25519'),
  signing_public_key bytea NOT NULL CHECK (octet_length(signing_public_key) = 32),
  fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  account_key_version integer NOT NULL CHECK (account_key_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE(user_id, fingerprint),
  UNIQUE(user_id, id)
);
CREATE INDEX IF NOT EXISTS raven_devices_active_user_idx
  ON raven_devices(user_id, created_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS raven_device_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_token_hash char(64) NOT NULL UNIQUE CHECK (request_token_hash ~ '^[a-f0-9]{64}$'),
  challenge bytea NOT NULL CHECK (octet_length(challenge) = 32),
  device_label text NOT NULL CHECK (char_length(device_label) BETWEEN 1 AND 80),
  key_agreement_algorithm text NOT NULL CHECK (key_agreement_algorithm = 'X25519'),
  key_agreement_public_key bytea NOT NULL CHECK (octet_length(key_agreement_public_key) = 32),
  signing_algorithm text NOT NULL CHECK (signing_algorithm = 'Ed25519'),
  signing_public_key bytea NOT NULL CHECK (octet_length(signing_public_key) = 32),
  device_fingerprint char(64) NOT NULL CHECK (device_fingerprint ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired','consumed')),
  approving_device_id uuid,
  approval_signature bytea,
  envelope_ephemeral_public_key bytea,
  envelope_nonce bytea,
  envelope_ciphertext bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  consumed_at timestamptz,
  FOREIGN KEY(user_id, approving_device_id) REFERENCES raven_devices(user_id, id),
  CHECK (
    (status NOT IN ('approved','consumed')) OR
    (approving_device_id IS NOT NULL AND approval_signature IS NOT NULL
     AND octet_length(approval_signature) = 64
     AND envelope_ephemeral_public_key IS NOT NULL
     AND octet_length(envelope_ephemeral_public_key) = 32
     AND envelope_nonce IS NOT NULL AND octet_length(envelope_nonce) = 12
     AND envelope_ciphertext IS NOT NULL AND octet_length(envelope_ciphertext) >= 16)
  ),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS raven_device_link_pending_user_idx
  ON raven_device_link_requests(user_id, expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS raven_device_link_expiry_idx
  ON raven_device_link_requests(expires_at) WHERE status IN ('pending','approved');
