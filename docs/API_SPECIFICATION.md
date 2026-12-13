# Raven Works — API Specification

**Version:** 1.2  
**Base path:** /api/v1  
**Status:** Architecture contract; Google authentication and username onboarding are being implemented on a feature branch.

## 1. General rules
- JSON APIs over HTTPS.
- Server-side authorization for every protected operation.
- REST/database state is authoritative; WebSockets are advisory.
- Validate request schemas, ownership, transfer state, expiry and recipient scope.
- State-changing requests must be idempotent where retries can occur.
- Never log raw session tokens, Google OAuth codes/tokens, guest credentials, recovery phrases, private keys, file keys or presigned URLs.
- Pagination and bounded response sizes are required for list endpoints.

## 2. Authentication and users
- GET /auth/google
- GET /auth/google/callback
- POST /profile/username
- POST /auth/logout
- POST /auth/logout-all
- GET /auth/me
- GET/PATCH /users/me
- GET /users/lookup

Google OpenID Connect uses Authorization Code flow with PKCE S256, one-time state and nonce validation. The backend verifies Google ID tokens and requires a verified email. Raven stores the stable Google subject identifier but no Google access or refresh token. New users can register without an invitation and choose a unique Raven username after authentication.

Raven issues its own opaque server-managed session cookie. Existing Raven sessions are independent of Google tokens and continue until Raven expires or revokes them. Permanent loss of Google access after the session expires requires a separate account recovery method; that is not implemented yet.

## 3. Key management
- POST /keys/register
- GET /keys/me
- GET /keys/users/{userId}
- POST/GET /keys/wrappers
- GET /keys/wrappers/password/challenge — returns a short-lived, one-time challenge.
- POST /keys/wrappers/password — replaces the password wrapper only after an Ed25519 proof from the active unlocked identity.
- POST/GET /keys/trusted
- DELETE /keys/trusted/{userId}
- POST /keys/rotation
- GET /keys/history

Public-key retrieval must include key version and fingerprint. Wrapper payloads are opaque ciphertext with strict size/version validation.

## 4. Transfers
- POST /transfers — requires `Idempotency-Key`; body contains fileName, sizeBytes and contentType.
- GET /transfers
- GET /transfers
- GET /transfers/{id}
- GET /transfers/{id}/status
- GET /transfers/{id}/progress
- POST /transfers/{id}/complete
- POST /transfers/{id}/cancel
- POST /transfers/{id}/recipients/accept
- GET /transfers/{id}/recipients

V1 permits one recipient. Transfer creation validates recipient/trust policy and reserves quota atomically. Expiry begins only after all chunks are verified and transfer is finalized.

## 5. Chunk operations
- POST /transfers/{id}/chunks/{index}/attempts — requires `Idempotency-Key`; returns a five-minute signed PUT URL for the exact expected ciphertext size.
- POST /transfers/{id}/chunks/{index}/complete — body contains attemptId, ciphertext SHA-256 and the 96-bit AES-GCM nonce.
- GET /transfers/{id}/chunks
- GET /transfers/{id}/chunks/{index}/status
- POST /transfers/{id}/chunks/{index}/download — registered-recipient authorization only in this implementation pass.

Upload-attempt creation returns a short-lived URL for a unique temporary object. Completion triggers independent verification and server-controlled promotion. Download authorization is available only for verified accepted chunks.

## 6. Cloudflare R2 implementation boundary
The backend signs short-lived PUT requests for unique temporary attempt objects. Completion reads back and hashes the actual stored ciphertext, copies it to a server-controlled accepted object key, reads back and verifies the accepted copy, then marks the chunk verified in PostgreSQL. ETag is never treated as SHA-256. Production requires a private R2 bucket, backend-only credentials and strict application-origin CORS.

## 7. Guest operations
- POST /guest/access
- GET /guest/transfers/{transferId}
- POST /guest/transfers/{transferId}/chunks/{index}/download
- POST /transfers/{transferId}/guest/revoke

Guest access credential is supplied from the URL fragment by the client and exchanged for a short-lived transfer-scoped guest session. The decryption secret is separate and never sent to the server. Check revocation/expiry for each authorization.

## 8. Notifications
- GET /notifications
- GET /notifications/unread-count
- PATCH /notifications/{notificationId}/read
- POST /notifications/read-all
- GET/PATCH /notifications/preferences

## 9. Storage
- GET /storage/usage
- GET /storage/usage/history
- GET /storage/quota

Reservations are atomic; actual usage is based on encrypted bytes; release follows confirmed deletion.

## 10. Administration
Base path /api/v1/admin:
- GET /dashboard
- GET /users and GET /users/{userId}
- POST /users/{userId}/suspend
- POST /users/{userId}/reactivate
- GET /transfers and GET /transfers/{transferId}
- GET /storage
- GET /storage/reconciliation
- GET /cleanup/jobs and GET /cleanup/jobs/{jobId}
- POST /cleanup/jobs/{jobId}/retry
- GET /jobs and GET /jobs/{jobId}
- POST /jobs/{jobId}/retry
- GET/PATCH /plans
- GET /audit-logs

Super Administrator and Support Administrator permissions are enforced server-side. Administrative APIs never expose plaintext or bypass E2EE.

## 11. Cross-cutting requirements
Rate limit authentication, username selection, key operations, guest access and presign endpoints. Validate idempotency keys. Return no new authorization after expiry/revocation. Detailed request/response schemas live in the focused API contract documents.
