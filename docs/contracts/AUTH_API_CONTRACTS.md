# Authentication API Contracts

**Base:** /api/v1  
**Current Stage 1a direction:** Google OpenID Connect and open self-service registration.

## GET /auth/google
Start Google Authorization Code sign-in. Generate one-time state and nonce values, a PKCE verifier/challenge (S256), and short-lived HttpOnly cookies. Redirect to Google with openid, email and profile scopes. Do not request Drive or Gmail permissions.

## GET /auth/google/callback
Validate state, exchange the authorization code using the stored PKCE verifier, verify the ID token signature and audience, and require a verified email claim and matching nonce. Store Google's stable subject identifier. Do not store Google access or refresh tokens.

For a first-time identity, create a Raven account and assign the default plan. For an existing account, link only when the Google-verified email matches and no different Google subject is already linked. A configured RAVEN_ADMIN_EMAIL may be promoted to Super Administrator only after the same verified-email check.

## POST /profile/username
Authenticated onboarding endpoint. Accept one unique username (3–24 characters, letters/numbers/underscore/hyphen; alphanumeric first and last). Normalize to lowercase and enforce uniqueness in the database. Username is selected after Google authentication and cannot be changed through this onboarding endpoint once set.

## GET /auth/me
Return safe account and onboarding information: Raven user ID, verified email, username, role, plan and onboarding status. Never return Google tokens, session hashes or secrets.

## POST /auth/logout and /auth/logout-all
Revoke the current session or all user sessions server-side and clear the cookie. Must be idempotent.

## Session and CSRF rules
Store only a hash of the opaque Raven session token. Use Secure and HttpOnly cookies; SameSite=None+Secure for production cross-origin frontend/API deployments and SameSite=Lax locally. Apply strict Origin validation to unsafe requests. Never put session tokens in localStorage. Provide configurable idle and absolute expiry, current-device logout and all-device logout.

Raven sessions are independent of live Google tokens. If a user loses Google access, an already active Raven session continues until its normal expiry or revocation. If that session expires, the user must authenticate again. A separate recovery sign-in method for permanent Google-account loss is not implemented yet and must be designed before production.

## Account and encryption recovery
Google authenticates the Raven account; it does not unlock encrypted files. Encryption keys and the recovery phrase are a separate Stage 1b system. Neither Google nor Raven account recovery may silently recreate or escrow encryption keys.

## Administrator
The configured RAVEN_ADMIN_EMAIL receives the initial Super Administrator role only when Google returns a verified matching email. No password bootstrap or invitation flow is used for public registration.

## Stage 1a scope
Open Google registration, unique Raven username onboarding, secure Raven sessions, logout/logout-all, rate limits and plan linkage. Browser keypair and encryption unlock belong to Stage 1b and remain a separate approval checkpoint.
