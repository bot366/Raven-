# Deploy Raven Works to Render + Neon + Backblaze B2

This is the current test-deployment path. It uses Backblaze B2 as the object store through its S3-compatible API. The storage interface is provider-neutral, so Cloudflare R2 can be adopted later without changing the transfer protocol or browser encryption.

## Services

- Render web service: hosts the API and built React frontend on one origin.
- Neon PostgreSQL: stores accounts, sessions, transfer metadata, usage records and cleanup jobs.
- Backblaze B2: stores encrypted chunk objects. Raven uploads ciphertext directly to B2 using short-lived presigned URLs.
- Google OpenID Connect: account sign-in. Raven does not send account-verification, transfer, or expiry emails.

## Before deploying

1. Create a Neon PostgreSQL project and copy its pooled connection string.
2. Create a private Backblaze B2 bucket.
3. In Backblaze, create an application key restricted to that bucket with the minimum permissions needed for list, read, write and delete. Keep the key ID and application key private.
4. Note the bucket's S3 region (for example, a region such as `us-west-004`). Backblaze's S3 endpoint follows `https://s3.<region>.backblazeb2.com`. The `B2_ENDPOINT` field is optional if the standard endpoint is used.
5. Create a Render account and connect the `bot366/Raven-` GitHub repository.
6. Select the `raven-v1-test-ready` branch and use the included `render.yaml` Blueprint. The service uses object storage, so it does not need a Render persistent disk.
7. In Render, set:
   - `DATABASE_URL`: Neon pooled connection string.
   - `APP_ORIGIN`: full Render HTTPS origin, e.g. `https://raven-works.onrender.com`.
   - `WEB_APP_URL`: the same Render origin.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: Google OAuth web-client credentials.
   - `GOOGLE_REDIRECT_URI`: `https://YOUR-RENDER-HOST/api/v1/auth/google/callback`.
   - `RAVEN_ADMIN_EMAIL`: the Google-verified email that should receive the initial Super Administrator role.
   - `B2_REGION`, `B2_KEY_ID`, `B2_APPLICATION_KEY`, and `B2_BUCKET`.
   - `B2_ENDPOINT` only if you need to override the standard regional endpoint.
8. In the Backblaze bucket's S3-compatible CORS settings, allow the exact Render origin and the methods Raven uses:
   - Allowed origin: your Render HTTPS origin only.
   - Allowed methods: `PUT`, `GET`, and `HEAD`.
   - Allowed headers: `*` (the browser sends the signed request's content-type header).
   - Max age: `3600` seconds.
   Do not use a wildcard origin for the private production bucket. Backblaze documents S3-compatible CORS configuration in its [CORS guide](https://www.backblaze.com/docs/cloud-storage-enable-cors-with-the-s3-compatible-api).

Backblaze B2 keeps object versions by default. Raven's B2 cleanup adapter lists and permanently deletes every version and delete marker by version ID before releasing quota. As an additional safety net, configure a B2 lifecycle rule to keep only the latest version of each object (or delete non-current versions after one day). Lifecycle rules run periodically, so they are a safety net—not a replacement for Raven's deletion worker. See [Backblaze's versioning documentation](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api-bucket-versions) and [lifecycle rules](https://www.backblaze.com/docs/cloud-storage-lifecycle-rules).
9. In Google Cloud OAuth settings, add the exact Render callback URL as an authorized redirect URI. Add the Render origin as an authorized JavaScript origin if requested.
10. Keep `STORAGE_DRIVER=b2`. Render runs migrations 001–005 in its pre-deploy step. Use a new empty Neon database for the first deployment; do not point the migration runner at an existing database without reviewing its schema first.
11. Visit the Render URL. Sign in with Google, choose a Raven username, create an encryption identity, save and confirm the recovery phrase, then unlock it to open the transfer workspace.

## Current transfer test

- Register a second Google account and choose a Raven username.
- Set up its encryption identity.
- From the first account, look up the second username and verify the recipient fingerprint through a separate trusted channel.
- Send a file up to 500 MB.
- Sign in as the recipient, unlock encryption and download the file from the inbox.
- Raven verifies ciphertext hashes before accepting objects; the recipient browser verifies and decrypts chunks.
- Pause an upload, refresh or sign in again, reselect the exact original file and resume from its encrypted local checkpoint.

## Backblaze B2 and later Cloudflare R2

Backblaze's S3-compatible API uses HTTPS and Signature Version 4. Use an application key created for S3-compatible access (not the account master key), restrict it to the Raven bucket, and keep the bucket private. B2 supports the S3 operations Raven needs, including presigned PUT/GET, CopyObject, HeadObject, ListObjectsV2 and DeleteObject. See the [Backblaze S3-compatible API reference](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api).

The backend uses the same S3 command interface for B2 and R2. For B2, configure `STORAGE_DRIVER=b2` and the B2 variables above. When you later move to R2, configure `STORAGE_DRIVER=r2` and `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET`, then configure the R2 bucket's CORS rules for the Raven origin.

Changing providers does not copy existing objects. Before switching a live bucket, stop new transfers, run a verified object migration that checks object size and SHA-256, update the storage configuration, verify reads and deletes, and only then resume traffic. Do not simply point Raven at an empty R2 bucket and expect existing B2 objects to appear.

## Email delivery is intentionally disabled

There is no Resend integration, email verification, transfer email, expiry reminder, or email-delivery worker in this release. Users sign in through Google OIDC. In-app notification functionality can be added independently later; no email credentials or sending domain are required.

## Security and operational limits

- The browser encrypts file chunks before upload; B2 receives ciphertext only.
- Use a private bucket and bucket-restricted application key. Never place B2 or Neon secrets in Git or chat.
- Presigned object URLs are short-lived; only verified chunks become downloadable.
- This is a test deployment, not production security approval. Live download during upload, guest delivery/revocation, periodic storage reconciliation, full admin tooling, broader network/browser tests, independent cryptographic review and low-end-device KDF benchmarking remain release blockers.
