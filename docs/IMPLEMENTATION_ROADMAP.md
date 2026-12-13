# Raven Works — Implementation Roadmap

**Version:** 1.2  
**Status:** Implementation progress; release gates remain

## Stage 1 — Project foundation and authentication
1a. Google OIDC registration/sign-in, username onboarding, secure sessions, rate limits, admin bootstrap and plans. Email-based verification and email delivery are intentionally out of scope.
1b. Browser keypair, Argon2id password wrapper, recovery phrase, key versioning, fingerprints, public-key registration and crypto tests. Implemented in the feature branch; independent review remains required.

## Stage 2 — Database foundation
Migrations 001–005 provide the initial schema, integrity constraints, transfer/chunk metadata, ledger and cleanup-job idempotency. CI migration validation is required for every branch head.

## Stage 3 — Cryptographic protocol
Browser-side chunk encryption, per-chunk HKDF key separation, AES-256-GCM, SHA-256 verification and signed X25519 recipient envelopes are implemented. Test vectors, low-end-device Argon2id benchmarking and independent cryptographic review remain release gates.

## Stage 4 — S3-compatible object-storage integration
Backblaze B2 is the current provider through the provider-neutral S3 adapter. The adapter implements private-bucket access, short-lived presigned URLs, temporary attempt objects, server-side size/SHA-256 verification, idempotent accepted-object promotion and deletion. Cloudflare R2 remains a later provider option. Actual integration tests against a configured B2 bucket, including CORS and lifecycle behavior, remain required before Stage 4 is production-accepted.

## Stage 5 — Resumable upload engine
Chunked 8 MiB upload, progress, pause/retry, idempotency and browser-restart resume with an encrypted IndexedDB checkpoint are implemented. Resume verifies existing chunks against the selected original file.

## Stage 6 — Download engine
Registered and guest download authorization, verified-chunk retrieval, SHA-256 integrity checks, browser decryption and file reconstruction are implemented. Larger-file memory behavior and interrupted-download testing remain required.

## Stage 7 — Live transfer
Recipients can start receiving verified chunks while upload is in progress. The current implementation polls the authoritative REST manifest; WebSocket notifications can be added later as an optimization, not as the source of truth.

## Stage 8 — Registered recipients
Recipient lookup, key fingerprint confirmation, signed key envelopes, inbox, sender identity display and registered downloads are implemented.

## Stage 9 — Guest delivery
Guest access uses a high-entropy access token stored only as a hash, plus a separate X25519 decryption secret that is shown to the sender and never sent to the server. Guest access can be revoked immediately and expires with the transfer. Guest-link abuse tests and manual browser testing remain required.

## Stage 10 — In-app notifications and lifecycle
Transfer-received and 12-hour/1-hour expiry reminders are in-app only. Cleanup jobs retry object deletion, release quota only after confirmed deletion, and run six-hour storage reconciliation. Reconciliation records discrepancies and queues orphan objects without silently rewriting ledger values. Operational alerting and deeper reconciliation tests remain.

## Stage 11 — Product interface and administration
The transfer dashboard, in-app notifications and initial admin dashboard are implemented. Support Administrators can inspect service/account summaries; Super Administrators can suspend/reactivate accounts and view append-only audit logs. Plan management, support workflows, role assignment and fuller audit tooling remain.

## Stage 12 — Verification and release readiness
Required before production: real B2 integration tests; guest token/revocation tests; sender/recipient concurrency tests; quota and cleanup fault injection; low-memory and flaky-network browser tests; rate-limit testing across multiple instances; Google-account recovery fallback; independent cryptographic review; operational monitoring and deployment runbooks.

## Stage gates
Each stage has automated tests, manual acceptance criteria and a review checkpoint. Do not deploy, alter production databases/storage, change Render settings, or merge to main without explicit approval.
