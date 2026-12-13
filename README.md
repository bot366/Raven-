# Raven Works

Raven Works is a web application for secure, resumable large-file transfers over unreliable networks.

**V1 architecture:** browser-side end-to-end encryption, S3-compatible object storage (Backblaze B2 first, Cloudflare R2 as a later provider), PostgreSQL metadata, resumable 8 MiB chunks, asynchronous delivery and optional live delivery from verified chunks.

## Current status

- Stage 0 architecture and API contracts are documented in [docs/](docs/README.md).
- Google account authentication and username onboarding are implemented on the feature branch.
- Stage 1b browser encryption identity, Stage 2 database foundation and an initial registered-recipient transfer workspace are on `raven-v1-test-ready`.
- Backblaze B2 is the current object-storage target through the S3-compatible adapter. Cloudflare R2 is supported as a future provider option.
- Render + Neon + Backblaze deployment instructions are in [docs/RENDER_NEON_DEPLOYMENT.md](docs/RENDER_NEON_DEPLOYMENT.md).
- Email delivery is intentionally disabled: no email verification, transfer emails, expiry reminders or Resend setup.
- Live receive is supported by polling and downloading verified chunks while the sender is still uploading.
- Guest links use a high-entropy access token plus a separate X25519 decryption secret; the sender can revoke guest access.
- In-app notifications include received-file and expiry reminders; users can mark them as read.
- A role-protected admin dashboard provides service summaries, account review, Super Administrator account suspension/reactivation and audit-log viewing.
- Six-hour storage reconciliation records missing objects and queues orphaned objects for cleanup without blindly rewriting the usage ledger.
- This is still a test branch, not a production-approved release; real B2 integration testing, security review, broader browser/network tests and further admin/recovery hardening remain.

## Core requirements

- Sender and recipient do not need to be online simultaneously.
- Uploads and downloads resume after network interruption.
- Recipients may download verified chunks while upload continues.
- Files are encrypted and decrypted in the browser; server and object storage receive ciphertext only.
- Registered and guest recipients are supported.
- Quota accounting, expiry, revocation and cleanup are reliable and auditable.

## Technology

- Frontend: React + TypeScript
- Backend: Node.js + Fastify
- Database: PostgreSQL / Neon
- Object storage: Backblaze B2 now; Cloudflare R2 later
- Sessions: secure server-managed cookies
- Live status: WebSockets, with REST/database state authoritative

## Local development

Requirements: Node.js 22+, npm 10+ and PostgreSQL 14+.

1. Copy `.env.example` to `.env` and configure the database, Google OAuth and B2 values.
2. Run `npm install`.
3. Run `npm run migrate --workspace @raven/api` to apply the versioned migrations.
4. Run `npm run dev` for the API.
5. Run `npm run dev:web` for the web application.
6. Configure `VITE_API_BASE_URL=http://localhost:4000` for local Vite development.

For the Render + Neon + Backblaze B2 test deployment, follow [docs/RENDER_NEON_DEPLOYMENT.md](docs/RENDER_NEON_DEPLOYMENT.md).

## Documentation

Start with [docs/DESIGN.md](docs/DESIGN.md), then review the [database](docs/DATABASE.md), [encryption](docs/ENCRYPTION.md), [chunk protocol](docs/CHUNK_PROTOCOL.md), [cleanup policy](docs/EXPIRATION_AND_CLEANUP.md), [API specification](docs/API_SPECIFICATION.md), and [implementation roadmap](docs/IMPLEMENTATION_ROADMAP.md).

## Development safety

- Never commit `.env` files, credentials, session cookies or user files.
- Do not change the default branch, production database, storage bucket or deployment without explicit approval.
- Use feature branches and pull requests.
- Stage migrations against a disposable test database first.
- The cryptographic protocol and object-storage promotion behavior require independent technical validation before production.
