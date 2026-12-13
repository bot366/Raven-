# Stage 1a — Google account authentication and username onboarding

## Current implementation on raven-v1-google-registration
- React + TypeScript web workspace and Fastify + TypeScript API.
- Google OpenID Connect sign-in and open self-service registration.
- Authorization Code flow with PKCE (S256), state and nonce validation.
- Google ID tokens are verified server-side; Raven accepts only verified Google email claims.
- New users receive a Raven account and free plan automatically.
- Existing accounts with the same verified email can be linked to the Google identity; a conflicting already-linked Google identity is rejected.
- After Google authentication, users choose a unique Raven username (3–24 letters, numbers, underscores or hyphens).
- Server-managed opaque sessions with Secure/HttpOnly cookies, idle expiry, logout and logout-all.
- Google is used only at sign-in. Raven sessions are not tied to a continuing Google access token, so loss of Google access does not immediately terminate an already active Raven session.
- Configured first Super Administrator is promoted when the Google-verified email matches RAVEN_ADMIN_EMAIL.
- CI migration, build and integration checks updated for Google sign-in and username onboarding.

## Account recovery boundary
An existing Raven session continues independently of Google. When that session expires or is revoked, the user must authenticate again. A separate recovery/sign-in method for users who permanently lose their Google account is not implemented yet and must be designed before production. Encryption recovery is separate again: a Google account or Raven session cannot decrypt files without the user's encryption recovery material.

## Google OAuth setup
See [Google OAuth setup](GOOGLE_OAUTH_SETUP.md). Google client credentials are operator configuration; they are not committed. The redirect URI must exactly match the URI registered in Google Cloud Console.

## Database
Apply both migrations, in order, to a disposable local PostgreSQL database:
1. `apps/api/migrations/001_stage1a.sql`
2. `apps/api/migrations/002_google_registration.sql`

The second migration adds the Google subject, unique Raven username and onboarding completion timestamp, and permits a null password hash for Google-authenticated accounts. It does not delete legacy account rows.

## Explicitly outside Stage 1a
No browser keypair generation, encryption unlock, recovery phrase, key wrapping, public-key registration, fingerprints or file encryption are implemented. Those remain Stage 1b and require a separate approval checkpoint.

## Local setup
1. Install Node.js 22+ and PostgreSQL 14+.
2. Copy the root .env.example to .env.
3. Set DATABASE_URL and the Google OAuth values described in GOOGLE_OAUTH_SETUP.md.
4. Run npm install.
5. Apply both migrations in order to a disposable database.
6. Run npm run dev for the API and npm run dev:web for the frontend.

## Remaining acceptance checks
- Configure a real Google OAuth client and verify the callback on localhost.
- Manually test new registration, username selection, existing-account linking, username collision, logout, session expiry and logout-all.
- Test behind the selected reverse proxy and verify production cookie behavior.
- Add a separate non-Google account recovery method before claiming users can recover an account after permanently losing Google access.
- Rate limiting is currently in-memory per API process; multi-instance production requires a shared store or edge-level enforcement.
- Do not deploy, run production migrations or merge to main without explicit approval.
