# Raven Works — Implementation Roadmap

**Version:** 1.1  
**Status:** Approved sequence; stage gates required

## Stage 1 — Project foundation and authentication
1a. Google OIDC registration/sign-in, username onboarding, secure sessions, rate limits, admin bootstrap and plans. Email-based verification and email delivery are intentionally out of scope.
1b. Browser keypair, Argon2id password wrapper, recovery phrase, key versioning, fingerprints, public-key registration and crypto tests.

## Stage 2 — Database foundation
Create reviewed migrations for the 19-table schema, constraints, indexes, seed/configuration strategy and transaction tests. Use a disposable test database; no production migration.

## Stage 3 — Cryptographic protocol
Complete protocol specification, vetted library selection, test vectors, browser compatibility and independent review. Do not accept unreviewed cryptographic code as production-ready.

## Stage 4 — S3-compatible object-storage integration
Use Backblaze B2 as the first provider through the S3-compatible adapter. Private bucket, bucket-restricted credentials, CORS, short-lived presigned URLs, temporary attempt objects, server-side size/SHA-256 verification, accepted-object promotion and orphan cleanup. Keep the adapter provider-neutral so Cloudflare R2 can be configured later. Test actual B2 behavior before treating Stage 4 as complete.

## Stage 5 — Resumable upload engine
Implement logical chunks, upload attempts, client checkpoints, retries, idempotency, quota reservation and recovery after browser/network restart.

## Stage 6 — Download engine
Implement verified-chunk authorization, resumable downloads, integrity checks, browser decryption and file reconstruction.

## Stage 7 — Live transfer
Publish verified-chunk availability over WebSockets; keep REST authoritative; test sender/recipient reconnects and races.

## Stage 8 — Registered recipients
Recipient lookup, key fingerprint verification, envelopes, transfer acceptance and historical key-version support.

## Stage 9 — Guest delivery
Fragment-based access credential handling, short-lived transfer-scoped guest sessions, separate decryption secret, revocation and expiry.

## Stage 10 — In-app notifications and lifecycle
In-app notifications, expiry reminders within the app, durable cleanup jobs, deletion retries, storage release and six-hour storage reconciliation. No email delivery or email reminders.

## Stage 11 — Product interface and administration
Dashboard, transfer history, settings, usage display, plan management and role-limited admin tools.

## Stage 12 — Verification and release readiness
Security tests, abuse/rate-limit tests, crypto review, B2 integration tests, flaky-network/browser-restart tests, quota and cleanup tests, observability, deployment runbooks and staged release.

## Stage gates
Each stage has deliverables, automated tests, manual acceptance criteria and a review checkpoint. Do not deploy, alter production databases/storage, change Render settings, or merge to main without explicit approval.
