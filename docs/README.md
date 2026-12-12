# Raven Works Documentation

This directory contains the approved V1 architecture and implementation contracts.

## Architecture
- [System design](DESIGN.md) — canonical architecture and product invariants.
- [Database architecture](DATABASE.md) — 19-table schema and transaction rules.
- [Encryption and key management](ENCRYPTION.md) — approved primitives and protocol requirements.
- [Chunk protocol](CHUNK_PROTOCOL.md) — resumable uploads, verification and R2 promotion.
- [Expiration and cleanup](EXPIRATION_AND_CLEANUP.md) — retention, revocation and storage release.
- [API specification](API_SPECIFICATION.md) — API surface and cross-cutting requirements.
- [Implementation roadmap](IMPLEMENTATION_ROADMAP.md) — staged build sequence and approval gates.

## API contracts
- [Authentication](contracts/AUTH_API_CONTRACTS.md)
- [Key management](contracts/KEY_MANAGEMENT_API.md)
- [Transfers](contracts/TRANSFER_API_CONTRACTS.md)
- [Chunks](contracts/CHUNK_API_CONTRACTS.md)
- [Guest access](contracts/GUEST_API_CONTRACTS.md)
- [Notifications](contracts/NOTIFICATION_API_CONTRACTS.md)
- [Storage and quota](contracts/STORAGE_API_CONTRACTS.md)
- [Administration](contracts/ADMIN_API_CONTRACTS.md)

## Stage 1a implementation
- [Stage 1a implementation notes](STAGE_1A_IMPLEMENTATION.md)
- [Environment and deployment setup](ENVIRONMENT_AND_DEPLOYMENT.md)\n- [Resend email delivery setup](RESEND_SETUP.md)

The authentication foundation is implemented on the Stage 1a feature branch. Its automated build, dependency audit, PostgreSQL migration and authentication integration tests run in GitHub Actions. This does not constitute production security approval or a production deployment.
