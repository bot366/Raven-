# Deploy Raven Works to Render + Neon (without Cloudflare)

This is the temporary test deployment path. It lets you test Google sign-in, encryption setup, registered-recipient sending, encrypted chunk uploads and downloads without creating a Cloudflare account.

## What this deployment uses

- Render web service: hosts the API and built React frontend on one origin.
- Neon PostgreSQL: stores accounts, sessions, transfer metadata and usage records.
- Render persistent disk: stores encrypted chunk objects while `STORAGE_DRIVER=local`.
- Cloudflare R2 is optional and can be configured later by changing `STORAGE_DRIVER=r2` and adding the four R2 secrets.

**Important:** Render's ordinary filesystem is ephemeral. The included Render blueprint attaches a persistent disk and uses the paid Starter service plan. Do not remove the disk, scale this service to multiple instances, or use the local adapter for a production multi-region service. The local adapter is a single-instance test path.

## Before deploying

1. Create a Neon PostgreSQL project and copy its pooled connection string.
2. Create a Render account and connect the `bot366/Raven-` GitHub repository.
3. Select the `raven-v1-test-ready` branch and use the included `render.yaml` Blueprint.
4. In Render, set the following environment variables:
   - `DATABASE_URL`: Neon pooled connection string.
   - `APP_ORIGIN`: the full Render service origin, e.g. `https://raven-works.onrender.com`.
   - `WEB_APP_URL`: the same full Render service origin.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: your Google OAuth web-client credentials.
   - `GOOGLE_REDIRECT_URI`: `https://YOUR-RENDER-HOST/api/v1/auth/google/callback`.
   - `RAVEN_ADMIN_EMAIL`: the Google-verified email that should receive the initial Super Administrator role.
5. Keep `STORAGE_DRIVER=local` and `LOCAL_STORAGE_DIR=/var/data/raven/objects`. Do not add R2 credentials yet.
6. In Google Cloud OAuth settings, add the Render callback URL above as an authorized redirect URI. Add the Render origin as an authorized JavaScript origin if requested by the Google client configuration.
7. Deploy. Render runs the included versioned migration command as its pre-deploy step. It applies migrations 001–005 in order and records each successful migration. Use a new empty Neon database for the first test deployment; do not point this initial migration runner at an existing database without reviewing its schema first.
8. Visit the Render URL. Sign in with Google, choose a Raven username, create an encryption identity, save and confirm the recovery phrase, then unlock it to open the transfer workspace.

## Test the transfer flow

- Register a second Google account on Raven and choose a username.
- Set up an encryption identity on that account.
- From the first account, look up the second username and compare the displayed recipient fingerprint through a separate trusted channel before sending.
- Select a file (up to 500 MB) and send it.
- Sign into the recipient account, unlock encryption, and open the received file from the inbox.
- Raven verifies ciphertext hashes before making chunks downloadable; the recipient's browser verifies and decrypts each chunk.

The upload engine supports pause/retry and browser-restart resume: select the same original file after signing back in and unlocking the same encryption identity. The file key is stored only as a locally encrypted IndexedDB checkpoint. Expiry, cancellation and retryable object deletion are handled by a background cleanup worker. Live download during upload, guest links, email notifications, expiry reminders, full admin dashboard and periodic storage reconciliation are not included yet.

## Moving to Cloudflare R2 later

When you are ready, create a private R2 bucket and restricted credentials, configure bucket CORS for the Raven origin, then set:

- `STORAGE_DRIVER=r2`
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET`

The code supports the R2 adapter, but switching drivers does **not** move existing objects from the Render disk to R2. For this test deployment, treat local-storage test transfers as disposable or perform a separate verified object migration before switching.

## Security and operational limits

- Only encrypted ciphertext is written to the Render disk.
- The local adapter is not a substitute for R2's object durability, global availability or scalable delivery.
- A Render persistent disk is tied to one service instance; do not horizontally scale the local-storage deployment.
- Google OAuth credentials and the Neon connection string belong in Render's environment secret settings, never in Git or chat.
- This is a test deployment guide, not a production security approval. Independent cryptographic review and broader browser, network interruption, quota, cleanup and storage integration tests remain required.
