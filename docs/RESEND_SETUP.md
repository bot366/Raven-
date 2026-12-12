# Resend email delivery setup

Raven uses Resend for transactional email. The application already implements the delivery client and the account workflows; this guide covers the external account and DNS configuration that must be completed by an operator.

## 1. Create an API key
1. Sign in to the Resend dashboard.
2. Open API Keys and create a key for Raven Works with permission to send email.
3. Copy it once into your deployment's secret manager as `RESEND_API_KEY`.
4. Never commit the key, place it in frontend variables, or send it in a support message.

## 2. Verify a sending domain
1. In Resend, open Domains and add a domain you own.
2. Add the DNS records Resend provides at the DNS host for that domain. This commonly includes DKIM and SPF-related records; use the exact values Resend displays.
3. Wait for DNS propagation and complete verification in Resend.
4. Choose a sender address on that verified domain, for example `Raven Works <noreply@mail.yourdomain.tld>`.

A domain is not verified merely because it has been added to the dashboard. Resend must show it as verified before production delivery is considered ready.

## 3. Configure Raven API environment
Set these values in the backend environment (not in GitHub):
- `RESEND_API_KEY`: secret API key from Resend.
- `MAIL_FROM`: sender display name and address on the verified domain, e.g. `Raven Works <noreply@mail.yourdomain.tld>`.
- `WEB_APP_URL`: public HTTPS origin of the Raven frontend; verification, invitation and password links are built from this origin.
- `APP_ORIGIN`: exact public HTTPS origin allowed to call the API.

Production startup fails if the Resend key is absent or the sender is missing/left at the example placeholder. The API key is only read by the backend.

## 4. Test before enabling real users
1. Deploy the backend with the secrets above and the frontend URL configured.
2. Use an inbox you control for an invitation.
3. Register using the invitation, then confirm the verification message arrives.
4. Click the verification link and confirm login succeeds.
5. Test resend verification, password reset and administrator bootstrap email.
6. Check Resend's email logs for accepted/delivered/bounced events and check backend logs for delivery failures. Do not log or share API keys or one-time tokens.

## Local development
Without `RESEND_API_KEY`, non-production mode logs a development email preview containing the action link. This is only a local testing aid; it does not deliver email. Do not use preview mode as evidence that Resend delivery works.

## Current safeguards
- One-time action tokens are stored as SHA-256 hashes, not plaintext.
- Resending verification or password reset invalidates earlier unconsumed tokens for the same purpose.
- Email HTML escapes action URLs before inserting them into links.
- Provider calls have a 10-second timeout and failures are logged without echoing provider response bodies or secrets.
- Production configuration requires an explicit sender and Resend API key.
