# Google OAuth setup for Raven Works

Raven uses Google's OpenID Connect sign-in for account authentication. Anyone can register; invitations and Raven account passwords are not required.

## 1. Create an OAuth client

1. Open Google Cloud Console and select or create a project.
2. Configure the OAuth consent screen with the app name "Raven Works" and the contact details required by Google.
3. Create an OAuth client ID of type **Web application**.
4. Add the exact JavaScript origin for the frontend, for example `http://localhost:5173`.
5. Add the exact redirect URI for the API, for example `http://localhost:4000/api/v1/auth/google/callback`.
6. Copy the client ID and client secret into the backend environment only.

For production, use HTTPS origins and an HTTPS callback. The callback URI in Google Cloud Console must exactly match `GOOGLE_REDIRECT_URI`.

## 2. Configure the API

Set these backend environment variables:
- `GOOGLE_CLIENT_ID`: OAuth client ID.
- `GOOGLE_CLIENT_SECRET`: OAuth client secret. Keep it server-side; never use a VITE_ variable.
- `GOOGLE_REDIRECT_URI`: API callback URL, e.g. `https://api.your-domain.example/api/v1/auth/google/callback`.
- `APP_ORIGIN`: exact frontend origin allowed to call the API.
- `WEB_APP_URL`: frontend base URL used for post-login redirects.
- `DATABASE_URL`: PostgreSQL connection string.
- `RAVEN_ADMIN_EMAIL`: optional Google-verified email that should receive the initial Super Administrator role.

Never commit OAuth secrets or put them in frontend environment variables.

## 3. Flow and security

- Raven redirects the browser to Google using OpenID Connect.
- The API uses Authorization Code flow with PKCE (S256), a one-time state value and nonce.
- The API verifies the Google ID token, audience, signature, issuer, expiry, nonce and verified-email claim.
- Raven stores the Google subject identifier and verified email; it does not store Google access or refresh tokens.
- A server-managed Raven session is created after successful authentication.
- The user chooses a unique Raven username after first sign-in.
- Existing Raven accounts can be linked only when the Google-verified email matches and no different Google identity is already linked.

Google login and Raven encryption are separate. Google does not receive file keys.

## 4. Local testing

1. Register the localhost frontend origin and API callback URI in Google Cloud Console.
2. Put the OAuth client ID and secret in the API's local .env file.
3. Apply migrations 001 and 002 to a disposable local PostgreSQL database.
4. Start the API and frontend.
5. Open the frontend and select **Continue with Google**.
6. Complete Google sign-in and choose an available Raven username.

Do not use production accounts or production databases for initial migration testing.
