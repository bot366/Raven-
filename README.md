# Raven Works

Raven Works is a web application for secure, resumable large-file transfers over unreliable networks.

**V1 architecture:** browser-side end-to-end encryption, Cloudflare R2 Standard object storage, PostgreSQL metadata, resumable 8 MiB chunks, asynchronous delivery and optional live delivery from verified chunks.

## Current status

- Stage 0 architecture and API contracts are documented in [docs/](docs/README.md).
- Google account authentication and username onboarding are being implemented on `raven-v1-google-registration`.
- Anyone can register with Google; after authentication they choose a unique Raven username.
- Raven creates its own server-managed session. Existing Raven sessions do not depend on a live Google token.
- Stage 1b browser encryption identity, Stage 2–4 transfer/storage foundations and an initial registered-recipient transfer workspace are on `raven-v1-test-ready`.
- A local persistent-disk storage adapter is included so you can test without Cloudflare. R2 remains an optional storage driver.
- Render + Neon deployment instructions are in [docs/RENDER_NEON_DEPLOYMENT.md](docs/RENDER_NEON_DEPLOYMENT.md).
- This is a test-ready feature branch, not a production-approved release; restart-resume, live transfer, guest delivery and durable cleanup still need completion.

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
- Database: PostgreSQL
- Object storage: Cloudflare R2 Standard
- Sessions: secure server-managed cookies
- Live status: WebSockets, with REST/database state authoritative

## Local development

Requirements: Node.js 22+, npm 10+ and PostgreSQL 14+.

1. Copy `.env.example` to `.env` and configure the database and Google OAuth values.
2. Run `npm install`.
3. Apply `apps/api/migrations/001_stage1a.sql` and then `apps/api/migrations/002_google_registration.sql` to a disposable local database.
4. Apply migrations 001–004 to a disposable local database.\n5. Run `npm run dev` for the API.
5. Run `npm run dev:web` for the web application.
6. Configure `VITE_API_BASE_URL` to point to the API origin.

See [Stage 2–4 implementation notes](docs/STAGE_2_4_IMPLEMENTATION.md), [transfer crypto protocol](docs/TRANSFER_CRYPTO_PROTOCOL_V1.md), and [Google OAuth setup](docs/GOOGLE_OAUTH_SETUP.md) and [Stage 1a implementation notes](docs/STAGE_1A_IMPLEMENTATION.md).

## Documentation

Start with [docs/DESIGN.md](docs/DESIGN.md), then review the [database](docs/DATABASE.md), [encryption](docs/ENCRYPTION.md), [chunk protocol](docs/CHUNK_PROTOCOL.md), [cleanup policy](docs/EXPIRATION_AND_CLEANUP.md), [API specification](docs/API_SPECIFICATION.md), and [implementation roadmap](docs/IMPLEMENTATION_ROADMAP.md).

## Development safety

- Never commit .env files, credentials, session cookies or user files.
- Do not change the default branch, production database, storage bucket or deployment configuration without explicit approval.
- Use feature branches and pull requests.
- Stage migrations against a disposable test database first.
- The cryptographic protocol and R2 promotion behavior require independent technical validation before production.
