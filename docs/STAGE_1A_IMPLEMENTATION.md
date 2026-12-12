# Stage 1a — Authentication implementation

## Implemented in this branch
- React + TypeScript web workspace and Fastify + TypeScript API workspace.
- PostgreSQL migration for plans, users, sessions, auth_tokens and administrator audit logs.
- Invite-only registration with invitation-email matching and single-use invite tokens.
- Email verification with single-use hashed tokens.
- Argon2id account password hashing and password policy.
- Login, logout, logout-all and opaque server-side sessions.
- Secure, HttpOnly, SameSite cookies; exact-origin checks for unsafe requests; credentialed CORS.
- Password reset for account authentication only; it does not recover or modify E2EE keys.
- First Super Administrator bootstrap, restricted to the configured email and environment secret, with password chosen through a one-time emailed setup link.
- Super Administrator invitation endpoint and audit record.
- Global and route-specific rate limits.
- Minimal account UI and CI workflow.

## Explicitly outside Stage 1a
No browser keypair generation, encryption unlock, recovery phrase, key wrapping, public-key registration, fingerprints or file encryption are implemented here. Those remain Stage 1b and require separate approval.

## Local setup
1. Install Node.js 22+ and PostgreSQL 14+.
2. Copy the root .env.example to .env and configure DATABASE_URL.
3. Run npm install.
4. Apply the migration to a disposable local database using psql and apps/api/migrations/001_stage1a.sql.
5. Start the API with npm run dev.
6. Start the frontend with npm run dev:web. Set VITE_API_BASE_URL=http://localhost:4000 in the web build environment.

## Email configuration
Real email delivery requires RESEND_API_KEY and a verified sender domain configured through MAIL_FROM. In development, if no key is set, the API logs a preview email containing the verification/setup link. Production fails closed when email delivery is not configured. Until a verified sending domain exists, test flows with the provider test inbox.

## Initial administrator
Set RAVEN_ADMIN_EMAIL to the intended administrator mailbox and RAVEN_ADMIN_BOOTSTRAP_SECRET to a high-entropy random secret in the API environment. Never commit either value. Call POST /api/v1/admin/bootstrap with the secret in the JSON body. The service emails a one-time setup link; the administrator chooses their own password in the browser. Bootstrap can issue a replacement link if delivery fails.

## Acceptance checks still required before Stage 1a can close
- Install dependencies and run the TypeScript build and unit tests in a real Node 22 environment.
- Apply migration to disposable PostgreSQL and inspect resulting schema.
- Exercise bootstrap, invitation, registration, email verification, login, session expiry, logout-all, password reset, origin rejection and rate limits.
- Verify email delivery using provider test inbox; later test real delivery after sender-domain verification.
- Run dependency/security audits and inspect behavior behind the selected reverse proxy.
- Review token-consumption races, concurrent bootstrap and invitation retries.
- Do not deploy, run production migrations or merge to main without explicit approval.
