# Stages 2–4 implementation notes

**Branch:** `raven-v1-stages2-4-build`  
**Status:** Engineering implementation in progress; not production approved.

## Stage 2 — database foundation
Migration 004 adds trusted-key pins, transfer metadata, one-recipient records, encrypted key envelopes, logical chunks, independent upload attempts, notification/delivery records, quota accounts and append-only usage records, cleanup jobs and reconciliation runs. It includes ownership/state indexes, uniqueness and check constraints, and prevents ordinary UPDATE/DELETE operations on the usage ledger. Existing users are provisioned with zeroed usage accounts.

The migration is additive and must be applied only to a disposable/test database until separately reviewed. The Stage 1a–1b migrations remain prerequisites.

## Stage 3 — cryptographic protocol v1
`apps/web/src/transfer-crypto.ts` implements:
- A fresh 256-bit file key per transfer.
- HKDF-SHA-256 context-separated AES-256-GCM keys per (transfer ID, chunk index).
- Random 96-bit nonce per encrypted chunk; persist the returned nonce with the chunk manifest and never reuse a nonce for the same derived chunk key.
- AAD binds protocol version, transfer ID, chunk index and plaintext length.
- SHA-256 over ciphertext, verified before decryption.
- X25519 ephemeral-recipient envelope, HKDF-SHA-256, AES-256-GCM and Ed25519 signature over canonical envelope fields.

The sender's signing key and recipient's key-agreement key are separate. The server receives only encrypted chunk bytes, hashes, nonce metadata and encrypted key envelopes; it does not receive file keys or plaintext.

## Stage 4 — Cloudflare R2 integration
The API uses the S3-compatible Cloudflare R2 endpoint with private credentials held only by the backend. Upload URLs are short-lived and target unique temporary attempt keys. Completion reads back the object, verifies exact ciphertext length and SHA-256, copies it to a server-controlled accepted key, reads back and verifies the accepted copy, then marks the logical chunk verified in PostgreSQL. R2 ETags are not treated as SHA-256.

The upload endpoints reserve quota transactionally, create logical chunk rows and unique attempts, and commit actual encrypted bytes only when every chunk has passed verification. The 8 MiB chunk size and 500 MiB initial maximum match the approved V1 defaults. R2 credentials are optional in development; upload attempts return a clear not-configured response until supplied.

## Remaining before production
- Run CI and resolve every failure.
- Add broader browser compatibility, fuzz, malformed-input, replay, nonce, signature and key-substitution tests.
- Benchmark Argon2id on supported low-end devices and review the Stage 1b wrapper implementation.
- Test R2 CORS, signed PUT behavior, CopyObject behavior, read-after-write and deletion in a non-production bucket.
- Implement the durable cleanup/reconciliation workers, recipient authorization and download engine in later stages.
- Obtain independent cryptographic review.

No production database, R2 bucket, deployment or default branch has been changed.
