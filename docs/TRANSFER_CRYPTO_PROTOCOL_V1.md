# Raven transfer cryptographic protocol v1

**Status:** Versioned engineering protocol draft. Independent review is required before production.

## 1. Key hierarchy
Each transfer uses a fresh 32-byte random file key. Each logical chunk derives a separate AES-256-GCM key using HKDF-SHA-256 from that file key, a fixed versioned salt label and context containing the transfer ID and chunk index. Distinct chunk contexts prevent cross-chunk key reuse.

## 2. Chunk encryption
- Cipher: AES-256-GCM, 256-bit key, 96-bit random nonce, 128-bit authentication tag.
- AAD: `RAVEN-CHUNK-AAD-v1\0 | protocolVersion | transferId | chunkIndex | plaintextSize`.
- Key context: `RAVEN-CHUNK-KEY-v1\0 | transferId | chunkIndex`.
- Ciphertext is plaintext plus the 16-byte GCM tag.
- SHA-256 is computed over the complete ciphertext bytes.
- Store nonce, plaintext length, ciphertext length, digest, protocol version and chunk index in the encrypted transfer manifest / metadata.

The client must checkpoint the encrypted chunk and its nonce together. If a chunk is encrypted again, generate a fresh nonce. Never reuse a nonce with the same derived AES-GCM key.

## 3. Recipient key envelope
1. Sender generates an ephemeral X25519 keypair.
2. Sender computes X25519 shared secret with the recipient's pinned X25519 public key.
3. HKDF-SHA-256 derives an AES-256-GCM envelope key using a fresh 32-byte salt and context binding transfer ID and recipient key version.
4. Encrypt the 32-byte file key with a fresh 96-bit nonce and AAD binding transfer ID and recipient key version.
5. Sign the canonical newline-delimited envelope fields with the sender's Ed25519 signing key.
6. Recipient verifies sender key identity and signature before deriving the shared secret and decrypting the envelope.

The ephemeral public key, salt, nonce, ciphertext, sender signing public key and signature are serialized as the versioned envelope. The recipient key version is mandatory. TOFU fingerprint acceptance remains a separate UI/security decision and must happen before a transfer is sent.

## 4. Server boundary
The server stores ciphertext, hashes, nonces, public keys, signed encrypted envelopes and object references. It must never receive plaintext file keys, private keys, recovery phrases or decrypted file content. R2 stores ciphertext only.

## 5. Validation and review
Automated tests cover chunk round-trip, ciphertext tampering, envelope round-trip and signature tampering. Before production, add cross-browser vectors, malformed serialization, replay, key substitution, invalid curve inputs, nonce lifecycle and fuzz tests. Have the construction reviewed by an independent cryptography specialist. This protocol draft is not a certification or security audit.
