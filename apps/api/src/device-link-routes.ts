import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import { pool, transaction } from "./db.js";
import { hashToken, createToken } from "./security.js";
import { z } from "zod";

type DeviceAuth = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
type UserRequest = FastifyRequest & { authUser?: { id: string } };
const b64 = (value: Buffer) => value.toString("base64");
const fromB64 = (value: string) => Buffer.from(value, "base64");
const fingerprintFor = (agreement: Buffer, signing: Buffer) =>
  createHash("sha256").update(Buffer.concat([
    Buffer.from("RAVEN-DEVICE-FINGERPRINT-v1\0X25519\0"), agreement,
    Buffer.from("\0Ed25519\0"), signing
  ])).digest("hex");
const ed25519Key = (raw: Buffer) => createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]),
  format: "der", type: "spki"
});
const signedMessage = (userId: string, requestId: string, challenge: Buffer, fingerprint: string, expiresAt: Date) =>
  Buffer.from([
    "RAVEN-DEVICE-LINK-APPROVAL-v1",
    userId, requestId, b64(challenge), fingerprint, expiresAt.toISOString()
  ].join("\n"), "utf8");

export function registerDeviceRoutes(app: FastifyInstance, authenticate: DeviceAuth) {
  app.get("/api/v1/devices/enrollment-challenge", { preHandler: authenticate }, async request => {
    const userId = (request as UserRequest).authUser!.id;
    const active = await pool.query(
      "SELECT id FROM user_keys WHERE user_id=$1 AND retired_at IS NULL",
      [userId]
    );
    if (!active.rowCount) return { required: false, challenge: null };
    const challenge = createToken();
    await pool.query(
      "INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at) VALUES($1,'device_enroll',$2,now()+interval '5 minutes')",
      [userId, hashToken(challenge)]
    );
    return { required: true, challenge, expiresInSeconds: 300 };
  });

  app.post("/api/v1/devices", { preHandler: authenticate, config: { rateLimit: { max: 8, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const parsed = z.object({
      label: z.string().trim().min(1).max(80),
      keyAgreementPublicKey: z.string().min(40).max(48),
      signingPublicKey: z.string().min(40).max(48),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      accountKeyVersion: z.number().int().positive(),
      challenge: z.string().min(40).max(64),
      signature: z.string().min(80).max(100)
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_device", message: "Device registration data is invalid." });
    const d = parsed.data;
    const agreement = fromB64(d.keyAgreementPublicKey), signing = fromB64(d.signingPublicKey), signature = fromB64(d.signature);
    if (agreement.length !== 32 || signing.length !== 32 || signature.length !== 64 ||
        agreement.every(x => x === 0) || signing.every(x => x === 0) ||
        fingerprintFor(agreement, signing) !== d.fingerprint) {
      return reply.code(400).send({ error: "invalid_device_keys", message: "The device public keys or fingerprint are invalid." });
    }
    const result = await transaction(async client => {
      const proof = await client.query(
        "SELECT t.id,k.signing_public_key FROM auth_tokens t JOIN user_keys k ON k.user_id=t.user_id AND k.retired_at IS NULL WHERE t.user_id=$1 AND t.token_hash=$2 AND t.purpose='device_enroll' AND t.consumed_at IS NULL AND t.expires_at>now() FOR UPDATE OF t,k",
        [userId, hashToken(d.challenge)]
      );
      if (!proof.rowCount) return "CHALLENGE_INVALID";
      const message = Buffer.from("RAVEN-DEVICE-ENROLL-v1\n" + d.challenge + "\n" + d.fingerprint, "utf8");
      if (!verifySignature(null, message, ed25519Key(Buffer.from(proof.rows[0].signing_public_key)), signature)) return "PROOF_INVALID";
      const key = await client.query(
        "SELECT key_version FROM user_keys WHERE user_id=$1 AND retired_at IS NULL",
        [userId]
      );
      if (!key.rowCount || key.rows[0].key_version !== d.accountKeyVersion) return "KEY_VERSION_INVALID";
      const inserted = await client.query(
        "INSERT INTO raven_devices(user_id,device_label,key_agreement_algorithm,key_agreement_public_key,signing_algorithm,signing_public_key,fingerprint,account_key_version) VALUES($1,$2,'X25519',$3,'Ed25519',$4,$5,$6) ON CONFLICT(user_id,fingerprint) DO UPDATE SET device_label=EXCLUDED.device_label,last_seen_at=now(),revoked_at=NULL RETURNING id",
        [userId, d.label, agreement, signing, d.fingerprint, d.accountKeyVersion]
      );
      await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1", [proof.rows[0].id]);
      return inserted.rows[0].id as string;
    });
    if (result === "CHALLENGE_INVALID" || result === "PROOF_INVALID") return reply.code(401).send({ error: "device_proof_invalid", message: "Raven could not verify this device registration." });
    if (result === "KEY_VERSION_INVALID") return reply.code(409).send({ error: "key_version_changed", message: "The account encryption identity changed. Refresh and retry." });
    return reply.code(201).send({ deviceId: result });
  });

  app.get("/api/v1/devices", { preHandler: authenticate }, async request => {
    const userId = (request as UserRequest).authUser!.id;
    const rows = await pool.query(
      "SELECT id,device_label,fingerprint,created_at,last_seen_at,revoked_at FROM raven_devices WHERE user_id=$1 ORDER BY created_at",
      [userId]
    );
    return { devices: rows.rows };
  });

  app.post("/api/v1/devices/:deviceId/revoke", { preHandler: authenticate }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const params = z.object({ deviceId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_device", message: "Device identifier is invalid." });
    const changed = await pool.query(
      "UPDATE raven_devices SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id",
      [params.data.deviceId, userId]
    );
    if (!changed.rowCount) return reply.code(404).send({ error: "device_not_found", message: "Active device not found." });
    return { revoked: true };
  });

  app.post("/api/v1/device-links", { preHandler: authenticate, config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const parsed = z.object({
      label: z.string().trim().min(1).max(80),
      keyAgreementPublicKey: z.string().min(40).max(48),
      signingPublicKey: z.string().min(40).max(48),
      fingerprint: z.string().regex(/^[a-f0-9]{64}$/)
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_link_request", message: "Device-link request is invalid." });
    const d = parsed.data, agreement = fromB64(d.keyAgreementPublicKey), signing = fromB64(d.signingPublicKey);
    if (agreement.length !== 32 || signing.length !== 32 || agreement.every(x => x === 0) ||
        signing.every(x => x === 0) || fingerprintFor(agreement, signing) !== d.fingerprint) {
      return reply.code(400).send({ error: "invalid_device_keys", message: "New device public keys are invalid." });
    }
    const trusted = await pool.query("SELECT id FROM raven_devices WHERE user_id=$1 AND revoked_at IS NULL LIMIT 1", [userId]);
    if (!trusted.rowCount) return reply.code(409).send({ error: "trusted_device_required", message: "An existing trusted device must be registered before linking another device." });
    const id = (await pool.query(
      "INSERT INTO raven_device_link_requests(user_id,request_token_hash,challenge,device_label,key_agreement_algorithm,key_agreement_public_key,signing_algorithm,signing_public_key,device_fingerprint,expires_at) VALUES($1,$2,$3,$4,'X25519',$5,'Ed25519',$6,$7,now()+interval '5 minutes') RETURNING id,challenge,expires_at",
      [userId, hashToken(createToken()), randomBytes(32), d.label, agreement, signing, d.fingerprint]
    )).rows[0];
    const secret = createToken();
    await pool.query("UPDATE raven_device_link_requests SET request_token_hash=$2 WHERE id=$1", [id.id, hashToken(secret)]);
    return reply.code(201).send({ requestId: id.id, secret, challenge: b64(id.challenge), expiresAt: id.expires_at, deviceFingerprint: d.fingerprint });
  });

  app.get("/api/v1/device-links/:requestId", { preHandler: authenticate }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const params = z.object({ requestId: z.string().uuid() }).safeParse(request.params);
    const query = z.object({ secret: z.string().min(40).max(64) }).safeParse(request.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: "invalid_link_request", message: "Link request credentials are invalid." });
    const row = await pool.query(
      "SELECT status,expires_at,challenge,device_label,key_agreement_public_key,signing_public_key,device_fingerprint FROM raven_device_link_requests WHERE id=$1 AND user_id=$2 AND request_token_hash=$3",
      [params.data.requestId, userId, hashToken(query.data.secret)]
    );
    if (!row.rowCount) return reply.code(404).send({ error: "link_request_not_found", message: "Link request not found." });
    if (row.rows[0].expires_at <= new Date() && row.rows[0].status === "pending") {
      await pool.query("UPDATE raven_device_link_requests SET status='expired' WHERE id=$1 AND status='pending'", [params.data.requestId]);
      return { status: "expired" };
    }
    return { status: row.rows[0].status, expiresAt: row.rows[0].expires_at, challenge: b64(Buffer.from(row.rows[0].challenge)), deviceLabel: row.rows[0].device_label, keyAgreementPublicKey: b64(Buffer.from(row.rows[0].key_agreement_public_key)), signingPublicKey: b64(Buffer.from(row.rows[0].signing_public_key)), deviceFingerprint: row.rows[0].device_fingerprint };
  });

  app.post("/api/v1/device-links/:requestId/approve", { preHandler: authenticate, config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const parsed = z.object({
      secret: z.string().min(40).max(64),
      deviceId: z.string().uuid(),
      signature: z.string().min(80).max(100),
      envelopeEphemeralPublicKey: z.string().min(40).max(48),
      envelopeNonce: z.string().min(16).max(24),
      envelopeCiphertext: z.string().min(24).max(100000)
    }).safeParse({ ...(request.body as object), ...(request.params as object) });
    const requestId = (request.params as { requestId: string }).requestId;
    if (!parsed.success || !/^[0-9a-f-]{36}$/i.test(requestId)) return reply.code(400).send({ error: "invalid_approval", message: "Approval data is invalid." });
    const d = parsed.data;
    const outcome = await transaction(async client => {
      const row = await client.query(
        "SELECT l.challenge,l.device_fingerprint,l.expires_at,l.status,k.signing_public_key,k.account_key_version,(SELECT key_version FROM user_keys WHERE user_id=l.user_id AND retired_at IS NULL) AS current_key_version FROM raven_device_link_requests l JOIN raven_devices k ON k.id=$2 AND k.user_id=l.user_id AND k.revoked_at IS NULL WHERE l.id=$1 AND l.user_id=$3 AND l.request_token_hash=$4 FOR UPDATE OF l,k",
        [requestId, d.deviceId, userId, hashToken(d.secret)]
      );
      if (!row.rowCount) return "NOT_FOUND";
      const item = row.rows[0];
      if (item.status !== "pending" || item.expires_at <= new Date()) return "EXPIRED";
      if (item.account_key_version !== item.current_key_version) return "KEY_VERSION_CHANGED";
      const ephemeral = fromB64(d.envelopeEphemeralPublicKey), nonce = fromB64(d.envelopeNonce);
      const signature = fromB64(d.signature), ciphertext = fromB64(d.envelopeCiphertext);
      if (ephemeral.length !== 32 || nonce.length !== 12 || signature.length !== 64 || ciphertext.length < 16) return "INVALID_ENVELOPE";
      const message = signedMessage(userId, requestId, Buffer.from(item.challenge), item.device_fingerprint, new Date(item.expires_at));
      if (!verifySignature(null, message, ed25519Key(Buffer.from(item.signing_public_key)), signature)) return "BAD_SIGNATURE";
      await client.query(
        "UPDATE raven_device_link_requests SET status='approved',approving_device_id=$2,approval_signature=$3,envelope_ephemeral_public_key=$4,envelope_nonce=$5,envelope_ciphertext=$6,approved_at=now() WHERE id=$1",
        [requestId, d.deviceId, signature, ephemeral, nonce, ciphertext]
      );
      return "APPROVED";
    });
    if (outcome === "NOT_FOUND") return reply.code(404).send({ error: "link_request_not_found", message: "The link request or trusted device was not found." });
    if (outcome === "EXPIRED") return reply.code(410).send({ error: "link_request_expired", message: "This link request has expired or was already used." });
    if (outcome === "KEY_VERSION_CHANGED") return reply.code(409).send({ error: "key_version_changed", message: "The account encryption identity changed. Refresh and retry." });
    if (outcome === "BAD_SIGNATURE") return reply.code(401).send({ error: "approval_invalid", message: "The approval signature could not be verified." });
    if (outcome === "INVALID_ENVELOPE") return reply.code(400).send({ error: "invalid_envelope", message: "The encrypted device envelope is malformed." });
    return { approved: true };
  });

  app.post("/api/v1/device-links/:requestId/consume", { preHandler: authenticate }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const params = z.object({ requestId: z.string().uuid() }).safeParse(request.params);
    const body = z.object({ secret: z.string().min(40).max(64) }).safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_link_request", message: "Link request credentials are invalid." });
    const result = await transaction(async client => {
      const row = await client.query(
        "SELECT l.*,d.signing_public_key AS approver_signing_public_key FROM raven_device_link_requests l LEFT JOIN raven_devices d ON d.id=l.approving_device_id AND d.user_id=l.user_id WHERE l.id=$1 AND l.user_id=$2 AND l.request_token_hash=$3 FOR UPDATE OF l",
        [params.data.requestId, userId, hashToken(body.data.secret)]
      );
      if (!row.rowCount) return null;
      const item = row.rows[0];
      if (item.status !== "approved" || item.expires_at <= new Date()) return null;
      return item;
    });
    if (!result) return reply.code(410).send({ error: "link_unavailable", message: "This approved link is unavailable or expired." });
    return {
      status: "approved",
      challenge: b64(Buffer.from(result.challenge)),
      expiresAt: result.expires_at,
      deviceFingerprint: result.device_fingerprint,
      approvingDeviceId: result.approving_device_id,
      approvalSignature: b64(Buffer.from(result.approval_signature)),
      approverSigningPublicKey: b64(Buffer.from(result.approver_signing_public_key)),
      envelope: {
        ephemeralPublicKey: b64(Buffer.from(result.envelope_ephemeral_public_key)),
        nonce: b64(Buffer.from(result.envelope_nonce)),
        ciphertext: b64(Buffer.from(result.envelope_ciphertext))
      }
    };
  });
  app.post("/api/v1/device-links/:requestId/complete", { preHandler: authenticate }, async (request, reply) => {
    const userId = (request as UserRequest).authUser!.id;
    const params = z.object({ requestId: z.string().uuid() }).safeParse(request.params);
    const body = z.object({ secret: z.string().min(40).max(64) }).safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_link_request", message: "Link request credentials are invalid." });
    const completed = await transaction(async client => {
      const row = await client.query(
        "SELECT id,device_fingerprint,status,expires_at FROM raven_device_link_requests WHERE id=$1 AND user_id=$2 AND request_token_hash=$3 FOR UPDATE",
        [params.data.requestId, userId, hashToken(body.data.secret)]
      );
      if (!row.rowCount || row.rows[0].status !== "approved" || row.rows[0].expires_at <= new Date()) return "UNAVAILABLE";
      const device = await client.query(
        "SELECT id FROM raven_devices WHERE user_id=$1 AND fingerprint=$2 AND revoked_at IS NULL",
        [userId, row.rows[0].device_fingerprint]
      );
      if (!device.rowCount) return "DEVICE_NOT_REGISTERED";
      await client.query("UPDATE raven_device_link_requests SET status='consumed',consumed_at=now() WHERE id=$1", [row.rows[0].id]);
      return "COMPLETED";
    });
    if (completed === "UNAVAILABLE") return reply.code(410).send({ error: "link_unavailable", message: "This approved link is unavailable or expired." });
    if (completed === "DEVICE_NOT_REGISTERED") return reply.code(409).send({ error: "device_not_registered", message: "The new device must finish local key verification before completing the link." });
    return { completed: true };
  });

}
