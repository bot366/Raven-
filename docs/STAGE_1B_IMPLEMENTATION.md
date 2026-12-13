# Stage 1b — Browser encryption identity and recovery

**Branch:** `raven-v1-stage1b-encryption`  
**Status:** Implementation in progress; not production approved.

## Scope

Stage 1b adds the user's encryption identity after Google account onboarding. Google authentication remains the account login mechanism; it does not unlock encryption keys. The browser creates, wraps, unlocks and uses private key material. The API stores public keys and encrypted wrappers only.

## User experience

1. After account onboarding, Raven checks whether an encryption identity exists.
2. A first-time user chooses a separate encryption password.
3. The browser generates independent X25519 key-agreement and Ed25519 signing keypairs.
4. The browser creates a password-protected wrapper and an independent recovery wrapper.
5. Raven displays a 12-word recovery phrase once and requires the user to confirm it before setup completes.
6. The browser uploads public keys, fingerprint and ciphertext wrappers. It never uploads private key bytes, the encryption password, recovery phrase or derived wrapping keys.
7. Returning users enter their encryption password to unlock locally. If unavailable, they may use the recovery phrase to restore local access and create a new password wrapper.
8. Locking clears unlocked key material from application state. Browser restart requires another unlock. A 15-minute inactivity timer also locks the identity.
9. Recovery unlock immediately offers a new encryption password. The browser re-wraps the same private keys locally, verifies the new wrapper, then proves possession of the Ed25519 signing key against a one-time server challenge before the API replaces the password wrapper.

## Proposed wrapper format

- Password KDF: Argon2id, versioned parameters and a random 16-byte salt.
- Initial engineering profile: 64 MiB memory, 3 iterations, parallelism 1, 32-byte output. This is a starting profile only; benchmark on supported low-end devices and test denial-of-service limits before release.
- Recovery phrase: BIP-39 English mnemonic with 128-bit entropy (12 words) and checksum. The phrase is converted to seed material using the BIP-39 derivation, then domain-separated for the recovery wrapper.
- Wrapper cipher: AES-256-GCM, random 96-bit nonce, authenticated context including wrapper format version and wrapper type.
- Private-key bundle: canonical versioned serialization containing the separate X25519 and Ed25519 private keys.
- Public-key fingerprint: SHA-256 over a versioned, length-delimited encoding of both public keys.

These are implementation proposals that must be checked against test vectors and reviewed before production. Do not change the KDF profile or wrapper encoding without incrementing the format version.

## API contract

- `GET /api/v1/keys/me`: authenticated; returns whether a key identity exists, public key metadata and encrypted wrappers. Never returns private key material.
- `POST /api/v1/keys/setup`: authenticated; allowed only once for the initial identity; accepts versioned public key material and ciphertext wrappers.
- `GET /api/v1/keys/wrappers/password/challenge`: issues a short-lived, one-time challenge for password-wrapper replacement.
- `POST /api/v1/keys/wrappers/password`: accepts a locally created wrapper only with an Ed25519 signature proving possession of the active signing key.
- Future rotation must create a new key version and preserve historical public keys/envelopes. It must not overwrite the old identity.
- API validation checks encoding, lengths, version and uniqueness. The server cannot prove that a wrapper contains the matching private keys; the browser must verify by decrypting and comparing before submission.

## Security requirements

- Never store passwords, recovery phrases, private keys, decrypted key bundles or derived wrapping keys in the database, localStorage, sessionStorage or IndexedDB.
- No server-side escrow and no admin recovery.
- Use constant-time comparison for secret-derived checks where applicable.
- Use independent keys for signing and key agreement.
- A changed recipient fingerprint must be visible and require explicit trust confirmation before sending.
- Do not claim that a client-side encryption implementation is independently audited.
- Automated tests cover password/recovery unlock, password rewrapping, chunk round trips, ciphertext tampering and signed recipient envelopes. Broader wrong-recovery-phrase, malformed-encoding, nonce lifecycle, key-substitution and fuzz tests remain required.
- Production readiness requires low-end-device benchmarks, browser compatibility tests, test vectors and independent cryptographic review.

## Explicitly out of scope

File encryption, transfer-key envelopes, recipient trust UI, chunk encryption, R2 storage, uploads and downloads belong to later roadmap stages. Stage 1b creates and protects the user's long-term encryption identity only.
