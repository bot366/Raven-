# Raven Works — Environment and local development

## Requirements
- Node.js 22 or newer
- npm 10 or newer
- PostgreSQL 14 or newer
- Google Cloud OAuth client for real sign-in tests

## Local setup
1. Copy .env.example to .env.
2. Set DATABASE_URL and configure the Google OAuth variables in [GOOGLE_OAUTH_SETUP.md](GOOGLE_OAUTH_SETUP.md).
3. Install dependencies with npm install.
4. Apply migrations 001_stage1a.sql and 002_google_registration.sql to a disposable local database, in that order.
5. Start the API with npm run dev.
6. Start the web app with npm run dev:web.
7. Configure VITE_API_BASE_URL=http://localhost:4000 for the web build.

## Initial administrator
Set RAVEN_ADMIN_EMAIL to the Google-verified email that should receive the initial Super Administrator role. When that person signs in with Google, Raven promotes the matching account to Super Administrator. Keep this setting in backend environment configuration only.

## Production checklist
- Use HTTPS for frontend and API.
- Configure exact APP_ORIGIN and WEB_APP_URL values; configure VITE_API_BASE_URL at frontend build time.
- Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in backend secret storage. The callback must exactly match the URI registered in Google Cloud Console.
- Set RAVEN_ADMIN_EMAIL only to the intended initial administrator's verified Google email.
- Store secrets in deployment secret storage, not repository files.
- Use managed PostgreSQL with TLS and backups.
- Apply migrations through a controlled release process after backup.
- Monitor authentication failures, session revocation and rate limits.
- Ensure the reverse proxy does not broaden trusted origins.

## Account recovery
Existing Raven sessions are independent of Google tokens and remain usable until their own expiry or revocation. A user who loses Google access after their Raven session expires needs a separate account-recovery/sign-in method; that method is not implemented yet. Do not claim permanent Google-account-loss recovery is available until it is built and tested.

## Email
Resend is not part of the new account-registration flow. Google supplies the verified email claim at sign-in. Transactional email for transfer notifications may be introduced separately in a later stage.
