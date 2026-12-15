# QR-linked devices — implementation contract

**Status:** Foundation schema only; API, browser protocol, UI and tests remain required.

## User experience
A user signs into Raven with Google on a new browser. The new browser creates a fresh device keypair and a short-lived pairing request, then displays a QR code. An already trusted device scans it, displays the device label and account, and the user explicitly approves. The existing device encrypts the account's existing private identity bundle to the new device's one-time X25519 public key. The new browser decrypts locally, registers its own device identity, and stores the private bundle in its local device vault.

Google authentication alone must never release the account private identity to a new device.

## Trust and cryptographic requirements
- QR payload contains only a version, request identifier, and high-entropy one-time bearer secret. It must not contain private keys or the encrypted account bundle.
- Server stores only SHA-256 of the one-time secret, a random 32-byte challenge, public device keys, approval signature, and an authenticated encrypted envelope.
- Pairing requests expire after 5 minutes, are single-use, and are rate-limited per account, IP and session. Expiry/rejection/consumption are terminal states.
- Existing device signs a canonical, domain-separated transcript binding protocol version, account ID, request ID, challenge, new-device fingerprint, and expiry. API verifies the signature against the approving registered device's Ed25519 public key.
- Existing device encrypts the legacy account private bundle to the new device's ephemeral X25519 public key using a vetted, documented KDF + AEAD construction. Bind the same transcript as AEAD associated data. Never send plaintext key material to the API.
- New device verifies the approving device signature and transcript before decrypting the envelope. It must reject replay, wrong-account, wrong-request, expired, malformed and substituted responses.
- Only after successful local decryption and integrity checks may the new device register its public keys and persist the account bundle in IndexedDB.
- Revoking a device prevents future approvals and future key-envelope retrieval. It cannot retroactively erase ciphertext or keys already copied to that device.
- Device labels are user-editable display metadata, not identity or proof of trust.

## Migration and compatibility
- Existing single account-wide X25519/Ed25519 identity and wrappers remain unchanged during rollout.
- The first already-unlocked browser becomes the initial trusted device after a locally generated device key is registered.
- Existing users must complete a one-time local unlock on a browser that can still access their current private bundle before they can link another device. Do not silently generate a replacement identity for an account that already has transfers.
- Historical transfers continue to use their existing account identity and envelope format. Key rotation and legacy wrapper retirement are out of scope until migration coverage is proven.
- New accounts may provision their first identity locally after onboarding, but must not rely on Google OAuth as an encryption key.

## Required implementation before release
1. Authenticated API endpoints for request creation, polling, approval, rejection, consume, device listing and revocation.
2. Server-side Ed25519 signature verification over a canonical transcript; strict schema/length checks and transactionally enforced state transitions.
3. Browser QR display/scanning, explicit approval UI, device vault integration, and cancellation/expiry handling.
4. Tests for valid pairing, expired/replayed tokens, wrong-account approval, signature tampering, envelope tampering, device revocation, duplicate requests, race conditions and interrupted pairing.
5. End-to-end browser test proving the API and database never receive plaintext private keys.
6. Independent review of the complete cryptographic transcript, KDF, AEAD and key-lifecycle implementation before production.

## Current limitation
This migration intentionally creates the persistence foundation only. It does not make QR pairing operational and must not be described as deploy-ready by itself.
