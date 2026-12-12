# Raven Works — Environment and local development

## Requirements
- Node.js 22 or newer
- npm 10 or newer
- PostgreSQL 14 or newer

## Local setup
1. Copy .env.example to .env and set DATABASE_URL.
2. Install dependencies with npm install.
3. Apply apps/api/migrations/001_stage1a.sql to a disposable local database.
4. Start the API with npm run dev.
5. Start the web app with npm run dev:web.
6. Configure VITE_API_BASE_URL=http://localhost:4000 for the web build.

## Initial administrator
Set RAVEN_ADMIN_EMAIL and a strong random RAVEN_ADMIN_BOOTSTRAP_SECRET in the API environment. Send POST /api/v1/admin/bootstrap with JSON body containing the secret. The service sends a one-time setup link to the configured mailbox. Complete setup in the browser; there is no default password.

## Production checklist
- Use HTTPS for frontend and API.
- Configure exact APP_ORIGIN and WEB_APP_URL values; configure VITE_API_BASE_URL at frontend build time.
- Set RESEND_API_KEY and MAIL_FROM to an address on a verified Resend sender domain. Follow [Resend setup](RESEND_SETUP.md). Production startup rejects missing Resend credentials or the example sender placeholder.
- Store secrets in deployment secret storage, not repository files.
- Use managed PostgreSQL with TLS and backups.
- Apply migrations through a controlled release process after backup.
- Monitor rate limits, authentication failures and email delivery failures.
- Ensure the reverse proxy does not broaden trusted origins.
\n## Email delivery\nSee [Resend setup](RESEND_SETUP.md) for the full provider and DNS setup, safe secret configuration, and real-inbox acceptance test. Local development previews do not send external email.\n