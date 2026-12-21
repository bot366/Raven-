import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OAuth2Client, CodeChallengeMethod } from "google-auth-library";
import { createHash, randomBytes, timingSafeEqual, createPublicKey, verify as verifySignature } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "./db.js";
import { config, isProduction } from "./config.js";
import { createToken, hashToken } from "./security.js";
import { registerTransferRoutes } from "./transfer-routes.js";
import { startCleanupWorker } from "./cleanup.js";

const COOKIE = isProduction ? "__Host-raven_session" : "raven_session";
const OAUTH_STATE = isProduction ? "__Host-raven_oauth_state" : "raven_oauth_state";
const OAUTH_NONCE = isProduction ? "__Host-raven_oauth_nonce" : "raven_oauth_nonce";
const OAUTH_VERIFIER = isProduction ? "__Host-raven_oauth_verifier" : "raven_oauth_verifier";

type AuthUser = {
  id: string;
  email: string;
  username: string | null;
  role: string;
  plan_id: string;
  status: string;
  onboarding_completed_at: Date | null;
};
declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
    sessionId?: string;
  }
}

const usernameSchema = z.string().trim().min(3).max(24)
  .regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{1,22}[a-zA-Z0-9])$/, "Use 3–24 letters, numbers, underscores or hyphens; start and end with a letter or number.")
  .transform(value => value.toLowerCase());

function cookieOptions(maxAge: number) {
  return {
    path: "/", httpOnly: true, secure: isProduction,
    sameSite: "lax" as const, maxAge
  };
}
function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(COOKIE, token, {
    path: "/", httpOnly: true, secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: config.SESSION_TTL_DAYS * 86400
  });
}
function clearCookie(reply: FastifyReply, name: string, sameSite: "lax" | "none" = "lax") {
  reply.clearCookie(name, {
    path: "/", httpOnly: true, secure: isProduction,
    sameSite: name === COOKIE && isProduction ? "none" : sameSite
  });
}
function clearOAuthCookies(reply: FastifyReply) {
  clearCookie(reply, OAUTH_STATE);
  clearCookie(reply, OAUTH_NONCE);
  clearCookie(reply, OAUTH_VERIFIER);
}
function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function pkceChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}
function frontendPath(path: string) {
  return new URL(path, config.WEB_APP_URL.endsWith("/") ? config.WEB_APP_URL : config.WEB_APP_URL + "/").toString();
}

async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  const raw = request.cookies[COOKIE];
  if (!raw) {
    reply.code(401).send({ error: "unauthorized", message: "Sign in required." });
    return;
  }
  const result = await pool.query(
    "SELECT s.id AS session_id,u.id,u.email,u.username,u.role,u.plan_id,u.status,u.onboarding_completed_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.last_seen_at>now()-($2::text||' hours')::interval AND u.status='active'",
    [hashToken(raw), config.SESSION_IDLE_TTL_HOURS]
  );
  const user = result.rows[0] as (AuthUser & { session_id: string }) | undefined;
  if (!user) {
    clearCookie(reply, COOKIE);
    reply.code(401).send({ error: "unauthorized", message: "Your session has expired. Sign in again." });
    return;
  }
  request.authUser = user;
  request.sessionId = user.session_id;
  await pool.query("UPDATE sessions SET last_seen_at=now() WHERE id=$1", [user.session_id]);
}

export function buildServer() {
  const app = Fastify({
    logger: true,
    trustProxy: isProduction && config.TRUST_PROXY ? config.TRUST_PROXY : false,
    bodyLimit: 8 * 1024 * 1024 + 16
  });
  const google = new OAuth2Client(
    config.GOOGLE_CLIENT_ID || undefined,
    config.GOOGLE_CLIENT_SECRET || undefined,
    config.GOOGLE_REDIRECT_URI
  );

  app.register(helmet, { contentSecurityPolicy: false });
  app.register(cookie);
  app.register(cors, {
    origin: config.APP_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
  });
  app.register(rateLimit, { global: true, max: 120, timeWindow: "1 minute" });
  const frontendDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
  app.register(fastifyStatic, { root: frontendDist, prefix: "/", wildcard: false });
  app.get("/*", async (request, reply) => {
    if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "not_found", message: "API route not found." });
    return reply.sendFile("index.html");
  });
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 8 * 1024 * 1024 + 16 }, (_request, body, done) => done(null, body));

  app.addHook("onRequest", async (request, reply) => {
    if (["GET", "HEAD", "OPTIONS"].includes(request.method) || request.url.startsWith("/health")) return;
    if (!request.headers.origin || request.headers.origin !== config.APP_ORIGIN) {
      return reply.code(403).send({ error: "origin_rejected", message: "Request origin is not allowed." });
    }
  });

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/api/v1/auth/google", { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } }, async (_request, reply) => {
    if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
      return reply.code(503).send({ error: "google_not_configured", message: "Google sign-in has not been configured yet." });
    }
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const options = cookieOptions(600);
    reply.setCookie(OAUTH_STATE, state, options);
    reply.setCookie(OAUTH_NONCE, nonce, options);
    reply.setCookie(OAUTH_VERIFIER, verifier, options);
    const url = google.generateAuthUrl({
      access_type: "online",
      prompt: "select_account",
      scope: ["openid", "email", "profile"],
      state,
      nonce,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: CodeChallengeMethod.S256
    });
    return reply.redirect(url);
  });

  app.get("/api/v1/auth/google/callback", { config: { rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const query = z.object({
      code: z.string().min(1).optional(),
      state: z.string().min(1).optional(),
      error: z.string().optional()
    }).safeParse(request.query);
    const stateCookie = request.cookies[OAUTH_STATE];
    const nonceCookie = request.cookies[OAUTH_NONCE];
    const verifier = request.cookies[OAUTH_VERIFIER];
    clearOAuthCookies(reply);

    if (!query.success || query.data.error || !query.data.code || !query.data.state ||
        !stateCookie || !nonceCookie || !verifier || !safeEqual(query.data.state, stateCookie)) {
      return reply.redirect(frontendPath("/?auth_error=google_cancelled"));
    }

    try {
      const { tokens } = await google.getToken({
        code: query.data.code,
        codeVerifier: verifier,
        redirect_uri: config.GOOGLE_REDIRECT_URI
      });
      if (!tokens.id_token) throw new Error("Google did not return an ID token.");
      const ticket = await google.verifyIdToken({
        idToken: tokens.id_token,
        audience: config.GOOGLE_CLIENT_ID
      });
      const claims = ticket.getPayload();
      if (!claims?.sub || !claims.email || claims.email_verified !== true ||
          !claims.nonce || !safeEqual(claims.nonce, nonceCookie)) {
        throw new Error("Google identity claims failed validation.");
      }

      const email = claims.email.trim().toLowerCase();
      const googleSub = claims.sub;
      const configuredAdmin = config.RAVEN_ADMIN_EMAIL &&
        email === config.RAVEN_ADMIN_EMAIL.trim().toLowerCase();

      const user = await transaction(async client => {
        let found = await client.query(
          "SELECT id,email,username,role,plan_id,status,onboarding_completed_at,google_sub FROM users WHERE google_sub=$1 FOR UPDATE",
          [googleSub]
        );
        if (!found.rowCount) {
          found = await client.query(
            "SELECT id,email,username,role,plan_id,status,onboarding_completed_at,google_sub FROM users WHERE lower(email)=lower($1) FOR UPDATE",
            [email]
          );
          if (found.rowCount) {
            if (found.rows[0].google_sub && found.rows[0].google_sub !== googleSub) {
              throw new Error("GOOGLE_ACCOUNT_CONFLICT");
            }
            await client.query(
              "UPDATE users SET google_sub=$1,email_verified_at=now(),role=CASE WHEN $2 THEN 'super_admin' ELSE role END,updated_at=now() WHERE id=$3",
              [googleSub, configuredAdmin, found.rows[0].id]
            );
          } else {
            const plan = await client.query("SELECT id FROM plans WHERE slug='free' AND is_active=true");
            if (!plan.rowCount) throw new Error("DEFAULT_PLAN_MISSING");
            found = await client.query(
              "INSERT INTO users(id,email,google_sub,password_hash,role,plan_id,status,email_verified_at) VALUES(gen_random_uuid(),$1,$2,NULL,$3,$4,'active',now()) RETURNING id,email,username,role,plan_id,status,onboarding_completed_at,google_sub",
              [email, googleSub, configuredAdmin ? "super_admin" : "user", plan.rows[0].id]
            );
          }
        }
        if (!found.rowCount) throw new Error("GOOGLE_USER_NOT_FOUND");
        const account = found.rows[0];
        if (account.status !== "active") throw new Error("ACCOUNT_UNAVAILABLE");
        if (configuredAdmin && account.role !== "super_admin") {
          await client.query("UPDATE users SET role='super_admin',updated_at=now() WHERE id=$1", [account.id]);
          account.role = "super_admin";
        }
        return account;
      });

      const sessionToken = createToken();
      const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 86400000);
      await pool.query(
        "INSERT INTO sessions(id,user_id,token_hash,expires_at,last_seen_at) VALUES(gen_random_uuid(),$1,$2,$3,now())",
        [user.id, hashToken(sessionToken), expiresAt]
      );
      setSessionCookie(reply, sessionToken);
      return reply.redirect(frontendPath(user.username ? "/dashboard" : "/onboarding"));
    } catch (error) {
      const oauthError = error as {
        message?: string;
        code?: string;
        response?: {
          status?: number;
          data?: { error?: string; error_description?: string };
        };
      };
      const googleErrorCode = oauthError.response?.data?.error;
      const safeGoogleErrorCodes = new Set([
        "invalid_client", "invalid_grant", "unauthorized_client",
        "invalid_request", "invalid_scope", "access_denied"
      ]);
      request.log.warn({
        error: oauthError.message || "Google OAuth failed",
        code: oauthError.code,
        httpStatus: oauthError.response?.status,
        googleError: googleErrorCode && safeGoogleErrorCodes.has(googleErrorCode)
          ? googleErrorCode
          : undefined,
        googleErrorDescription: oauthError.response?.data?.error_description
          ?.replace(/[\\r\\n\\t]/g, " ")
          .slice(0, 240),
        clientIdPresent: !!config.GOOGLE_CLIENT_ID,
        clientSecretPresent: !!config.GOOGLE_CLIENT_SECRET,
        redirectUri: config.GOOGLE_REDIRECT_URI
      }, "Google sign-in failed");
      const reason = error instanceof Error && error.message === "GOOGLE_ACCOUNT_CONFLICT"
        ? "google_account_conflict"
        : error instanceof Error && error.message === "ACCOUNT_UNAVAILABLE"
          ? "account_unavailable"
          : "google_signin_failed";
      return reply.redirect(frontendPath("/?auth_error=" + reason));
    }
  });

  app.post("/api/v1/profile/username", { preHandler: authenticate, config: { rateLimit: { max: 8, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const parsed = z.object({ username: usernameSchema }).safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_username", message: parsed.error.issues[0]?.message || "Choose a valid username." });
    }
    if (request.authUser!.username) {
      return reply.code(409).send({ error: "username_already_set", message: "Your Raven username has already been chosen." });
    }
    try {
      const result = await pool.query(
        "UPDATE users SET username=$1,onboarding_completed_at=now(),updated_at=now() WHERE id=$2 AND username IS NULL RETURNING id,username",
        [parsed.data.username, request.authUser!.id]
      );
      if (!result.rowCount) {
        return reply.code(409).send({ error: "username_already_set", message: "Your Raven username has already been chosen." });
      }
      return { username: result.rows[0].username, onboardingCompleted: true };
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        return reply.code(409).send({ error: "username_taken", message: "That username is already taken. Try another." });
      }
      throw error;
    }
  });

  const encodedBytes = (value: string) => Buffer.from(value, "base64");
  const wrapperSchema = z.object({
    formatVersion: z.literal(1),
    kdfAlgorithm: z.enum(["Argon2id", "HKDF-SHA-256"]),
    kdfParameters: z.record(z.string(), z.union([z.string(), z.number()])),
    salt: z.string().min(20),
    nonce: z.string().min(16),
    ciphertext: z.string().min(24)
  });
  const keySetupSchema = z.object({
    keyVersion: z.number().int().min(1).max(1000000),
    keyAgreementAlgorithm: z.literal("X25519"),
    keyAgreementPublicKey: z.string().min(40),
    signingAlgorithm: z.literal("Ed25519"),
    signingPublicKey: z.string().min(40),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    passwordWrapper: wrapperSchema,
    recoveryWrapper: wrapperSchema
  });

  app.get("/api/v1/keys/me", { preHandler: authenticate }, async request => {
    const keyResult = await pool.query(
      "SELECT id,key_version,key_agreement_algorithm,key_agreement_public_key,signing_algorithm,signing_public_key,fingerprint,created_at FROM user_keys WHERE user_id=$1 AND retired_at IS NULL ORDER BY key_version DESC LIMIT 1",
      [request.authUser!.id]
    );
    if (!keyResult.rowCount) return { hasEncryptionKey: false, key: null, wrappers: null };
    const key = keyResult.rows[0];
    const wrapperResult = await pool.query(
      "SELECT wrapper_type,format_version,kdf_algorithm,kdf_parameters,salt,nonce,ciphertext FROM user_key_wrappers WHERE user_key_id=$1",
      [key.id]
    );
    const wrappers = Object.fromEntries(wrapperResult.rows.map((row: { wrapper_type: string; format_version: number; kdf_algorithm: string; kdf_parameters: Record<string, unknown>; salt: Buffer; nonce: Buffer; ciphertext: Buffer }) => [row.wrapper_type, {
      formatVersion: row.format_version,
      kdfAlgorithm: row.kdf_algorithm,
      kdfParameters: row.kdf_parameters,
      salt: Buffer.from(row.salt).toString("base64"),
      nonce: Buffer.from(row.nonce).toString("base64"),
      ciphertext: Buffer.from(row.ciphertext).toString("base64")
    }]));
    return {
      hasEncryptionKey: true,
      key: {
        keyVersion: key.key_version,
        keyAgreementAlgorithm: key.key_agreement_algorithm,
        keyAgreementPublicKey: Buffer.from(key.key_agreement_public_key).toString("base64"),
        signingAlgorithm: key.signing_algorithm,
        signingPublicKey: Buffer.from(key.signing_public_key).toString("base64"),
        fingerprint: key.fingerprint,
        createdAt: key.created_at
      },
      wrappers
    };
  });

  app.post("/api/v1/keys/setup", {
    preHandler: authenticate,
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } }
  }, async (request, reply) => {
    if (!request.authUser!.username) {
      return reply.code(409).send({ error: "onboarding_required", message: "Choose your Raven username before setting up encryption." });
    }
    const parsed = keySetupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_key_setup", message: "The encryption setup data is invalid." });
    }
    const data = parsed.data;
    const agreement = encodedBytes(data.keyAgreementPublicKey);
    const signing = encodedBytes(data.signingPublicKey);
    const passwordSalt = encodedBytes(data.passwordWrapper.salt);
    const passwordNonce = encodedBytes(data.passwordWrapper.nonce);
    const passwordCiphertext = encodedBytes(data.passwordWrapper.ciphertext);
    const recoverySalt = encodedBytes(data.recoveryWrapper.salt);
    const recoveryNonce = encodedBytes(data.recoveryWrapper.nonce);
    const recoveryCiphertext = encodedBytes(data.recoveryWrapper.ciphertext);
    const expectedFingerprint = createHash("sha256").update(Buffer.concat([
      Buffer.from("RAVEN-IDENTITY-FINGERPRINT-v1\0X25519\0"),
      agreement,
      Buffer.from("\0Ed25519\0"),
      signing
    ])).digest("hex");
    const passwordKdf = data.passwordWrapper.kdfParameters;
    const recoveryKdf = data.recoveryWrapper.kdfParameters;
    if (agreement.length !== 32 || signing.length !== 32 ||
        agreement.every(byte => byte === 0) || signing.every(byte => byte === 0) ||
        passwordSalt.length !== 16 || recoverySalt.length !== 16 ||
        passwordNonce.length !== 12 || recoveryNonce.length !== 12 ||
        passwordCiphertext.length < 32 || recoveryCiphertext.length < 32 ||
        data.passwordWrapper.kdfAlgorithm !== "Argon2id" ||
        passwordKdf.memorySize !== 65536 || passwordKdf.iterations !== 3 ||
        passwordKdf.parallelism !== 1 || passwordKdf.hashLength !== 32 ||
        data.recoveryWrapper.kdfAlgorithm !== "HKDF-SHA-256" ||
        recoveryKdf.hash !== "SHA-256" ||
        recoveryKdf.info !== "RAVEN-RECOVERY-WRAPPER-v1" ||
        expectedFingerprint !== data.fingerprint) {
      return reply.code(400).send({ error: "invalid_key_material", message: "The encryption key material has invalid lengths, algorithms or fingerprint." });
    }
    try {
      const createdKeyVersion = await transaction(async client => {
        const existing = await client.query(
          "SELECT id,key_version FROM user_keys WHERE user_id=$1 AND retired_at IS NULL ORDER BY key_version DESC LIMIT 1 FOR UPDATE",
          [request.authUser!.id]
        );
        const nextVersion = existing.rowCount ? Number(existing.rows[0].key_version) + 1 : 1;
        if (existing.rowCount) {
          // Replacing the identity intentionally makes previously encrypted transfers
          // addressed to the retired key unavailable. The old record remains for audit/history.
          await client.query(
            "UPDATE user_keys SET retired_at=now() WHERE id=$1",
            [existing.rows[0].id]
          );
        }
        const inserted = await client.query(
          "INSERT INTO user_keys(user_id,key_version,key_agreement_algorithm,key_agreement_public_key,signing_algorithm,signing_public_key,fingerprint) VALUES($1,$2,'X25519',$3,'Ed25519',$4,$5) RETURNING id",
          [request.authUser!.id, nextVersion, agreement, signing, data.fingerprint]
        );
        const keyId = inserted.rows[0].id;
        await client.query(
          "INSERT INTO user_key_wrappers(user_key_id,wrapper_type,format_version,kdf_algorithm,kdf_parameters,salt,nonce,ciphertext) VALUES($1,'password',1,$2,$3,$4,$5,$6),($1,'recovery',1,$7,$8,$9,$10,$11)",
          [
            keyId,
            data.passwordWrapper.kdfAlgorithm, JSON.stringify(data.passwordWrapper.kdfParameters),
            passwordSalt, passwordNonce, passwordCiphertext,
            data.recoveryWrapper.kdfAlgorithm, JSON.stringify(data.recoveryWrapper.kdfParameters),
            recoverySalt, recoveryNonce, recoveryCiphertext
          ]
        );
        return nextVersion;
      });
      return reply.code(201).send({ created: true, keyVersion: createdKeyVersion, fingerprint: data.fingerprint });
    } catch (error) {
      if (error instanceof Error && error.message === "KEY_ALREADY_EXISTS") {
        return reply.code(409).send({ error: "key_already_exists", message: "An encryption identity already exists for this account." });
      }
      if ((error as { code?: string }).code === "23505") {
        return reply.code(409).send({ error: "key_already_exists", message: "An encryption identity already exists for this account." });
      }
      throw error;
    }
  });



  app.get("/api/v1/keys/wrappers/password/challenge", {
    preHandler: authenticate,
    config: { rateLimit: { max: 10, timeWindow: "15 minutes" } }
  }, async request => {
    const token = createToken();
    await pool.query(
      "INSERT INTO auth_tokens(user_id,purpose,token_hash,expires_at) VALUES($1,'key_wrapper_update',$2,now()+interval '5 minutes')",
      [request.authUser!.id, hashToken(token)]
    );
    return { challenge: token, expiresInSeconds: 300 };
  });

  app.post("/api/v1/keys/wrappers/password", {
    preHandler: authenticate,
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } }
  }, async (request, reply) => {
    const parsed = z.object({
      passwordWrapper: wrapperSchema,
      challenge: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/),
      signature: z.string().min(80).max(100)
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_wrapper", message: "The new password wrapper or proof is invalid." });
    const wrapper = parsed.data.passwordWrapper;
    const salt = encodedBytes(wrapper.salt);
    const nonce = encodedBytes(wrapper.nonce);
    const ciphertext = encodedBytes(wrapper.ciphertext);
    const signature = encodedBytes(parsed.data.signature);
    const kdf = wrapper.kdfParameters;
    if (wrapper.formatVersion !== 1 || wrapper.kdfAlgorithm !== "Argon2id" ||
        salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 32 || signature.length !== 64 ||
        kdf.memorySize !== 65536 || kdf.iterations !== 3 ||
        kdf.parallelism !== 1 || kdf.hashLength !== 32) {
      return reply.code(400).send({ error: "invalid_wrapper_profile", message: "The password wrapper uses an unsupported format or KDF profile." });
    }
    const updated = await transaction(async client => {
      const proof = await client.query(
        "SELECT t.id AS token_id,k.id AS key_id,k.signing_public_key FROM auth_tokens t JOIN user_keys k ON k.user_id=t.user_id AND k.retired_at IS NULL WHERE t.user_id=$1 AND t.token_hash=$2 AND t.purpose='key_wrapper_update' AND t.consumed_at IS NULL AND t.expires_at>now() FOR UPDATE OF t,k",
        [request.authUser!.id, hashToken(parsed.data.challenge)]
      );
      if (!proof.rowCount) return "CHALLENGE_INVALID";
      const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
      const publicKey = createPublicKey({
        key: Buffer.concat([spkiPrefix, Buffer.from(proof.rows[0].signing_public_key)]),
        format: "der",
        type: "spki"
      });
      const message = Buffer.from("RAVEN-KEY-WRAPPER-UPDATE-v1\\n" + parsed.data.challenge, "utf8");
      if (!verifySignature(null, message, publicKey, signature)) return "PROOF_INVALID";
      const result = await client.query(
        "UPDATE user_key_wrappers SET format_version=1,kdf_algorithm='Argon2id',kdf_parameters=$2,salt=$3,nonce=$4,ciphertext=$5,created_at=now() WHERE user_key_id=$1 AND wrapper_type='password'",
        [proof.rows[0].key_id, JSON.stringify(kdf), salt, nonce, ciphertext]
      );
      if (!result.rowCount) return "WRAPPER_NOT_FOUND";
      await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1",[proof.rows[0].token_id]);
      return "UPDATED";
    });
    if (updated === "CHALLENGE_INVALID" || updated === "PROOF_INVALID") {
      return reply.code(401).send({ error: "key_proof_invalid", message: "Raven could not verify control of your unlocked encryption identity. Unlock again and retry." });
    }
    if (updated === "WRAPPER_NOT_FOUND") return reply.code(404).send({ error: "encryption_identity_not_found", message: "No active encryption identity was found." });
    return { updated: true };
  });

  app.post("/api/v1/auth/logout", { preHandler: authenticate }, async (request, reply) => {
    await pool.query("UPDATE sessions SET revoked_at=now() WHERE id=$1", [request.sessionId]);
    clearCookie(reply, COOKIE);
    return { message: "Signed out." };
  });

  app.post("/api/v1/auth/logout-all", { preHandler: authenticate }, async (request, reply) => {
    await pool.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [request.authUser!.id]);
    clearCookie(reply, COOKIE);
    return { message: "All sessions signed out." };
  });

  app.get("/api/v1/auth/me", { preHandler: authenticate }, async request => ({
    user: {
      id: request.authUser!.id,
      email: request.authUser!.email,
      username: request.authUser!.username,
      role: request.authUser!.role,
      planId: request.authUser!.plan_id,
      onboardingCompleted: !!request.authUser!.onboarding_completed_at
    }
  }));

  const requireAdmin = (request: FastifyRequest, reply: FastifyReply, minimum: "support_admin" | "super_admin" = "support_admin") => {
    const role = request.authUser?.role;
    const allowed = minimum === "super_admin" ? role === "super_admin" : role === "super_admin" || role === "support_admin";
    if (!allowed) {
      reply.code(403).send({ error: "admin_required", message: "You do not have permission to access this admin function." });
      return false;
    }
    return true;
  };

  app.get("/api/v1/admin/overview", { preHandler: authenticate }, async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const [users, transfers, storage, cleanup] = await Promise.all([
      pool.query("SELECT count(*)::int AS total,count(*) FILTER (WHERE status='active')::int AS active,count(*) FILTER (WHERE status='suspended')::int AS suspended FROM users"),
      pool.query("SELECT count(*)::int AS total,count(*) FILTER (WHERE state='uploading')::int AS uploading,count(*) FILTER (WHERE state='ready')::int AS ready FROM transfers"),
      pool.query("SELECT COALESCE(sum(committed_bytes),0)::bigint AS committed_bytes,COALESCE(sum(reserved_bytes),0)::bigint AS reserved_bytes FROM usage_accounts"),
      pool.query("SELECT count(*)::int AS failed FROM cleanup_jobs WHERE status='failed'")
    ]);
    return {
      users: users.rows[0],
      transfers: transfers.rows[0],
      storage: { committedBytes: Number(storage.rows[0].committed_bytes), reservedBytes: Number(storage.rows[0].reserved_bytes) },
      failedCleanupJobs: cleanup.rows[0].failed
    };
  });

  app.get("/api/v1/admin/users", { preHandler: authenticate }, async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid_limit", message: "The user-list limit is invalid." });
    const result = await pool.query(
      "SELECT u.id,u.email,u.username,u.role,u.status,u.created_at,p.name AS plan_name,COALESCE(a.committed_bytes,0)::bigint AS committed_bytes,COALESCE(a.reserved_bytes,0)::bigint AS reserved_bytes FROM users u JOIN plans p ON p.id=u.plan_id LEFT JOIN usage_accounts a ON a.user_id=u.id ORDER BY u.created_at DESC LIMIT $1",
      [query.data.limit]
    );
    return { users: result.rows };
  });

  app.get("/api/v1/admin/audit", { preHandler: authenticate }, async (request, reply) => {
    if (!requireAdmin(request, reply, "super_admin")) return;
    const result = await pool.query(
      "SELECT a.id,a.action,a.target_type,a.target_id,a.metadata,a.created_at,u.username AS actor_username FROM admin_audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT 100"
    );
    return { entries: result.rows };
  });

  app.post("/api/v1/admin/users/:userId/status", { preHandler: authenticate }, async (request, reply) => {
    if (!requireAdmin(request, reply, "super_admin")) return;
    const params = z.object({ userId: z.string().uuid() }).safeParse(request.params);
    const body = z.object({ status: z.enum(["active", "suspended"]) }).safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_admin_action", message: "The account status request is invalid." });
    if (params.data.userId === request.authUser!.id) return reply.code(409).send({ error: "self_change_blocked", message: "You cannot change your own account status." });
    const result = await transaction(async db => {
      const target = await db.query("SELECT id,role,status FROM users WHERE id=$1 FOR UPDATE", [params.data.userId]);
      if (!target.rowCount) return "NOT_FOUND";
      if (target.rows[0].role === "super_admin") return "PROTECTED_ADMIN";
      await db.query("UPDATE users SET status=$2,updated_at=now() WHERE id=$1", [params.data.userId, body.data.status]);
      if (body.data.status === "suspended") {
        await db.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [params.data.userId]);
      }
      await db.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_type,target_id,metadata) VALUES($1,$2,'user',$3,$4)",
        [request.authUser!.id, body.data.status === "suspended" ? "user.suspended" : "user.reactivated", params.data.userId, JSON.stringify({ previousStatus: target.rows[0].status })]
      );
      return "UPDATED";
    });
    if (result === "NOT_FOUND") return reply.code(404).send({ error: "user_not_found", message: "The account was not found." });
    if (result === "PROTECTED_ADMIN") return reply.code(403).send({ error: "protected_admin", message: "A Super Administrator account cannot be changed through this endpoint." });
    return { updated: true, status: body.data.status };
  });

  void registerTransferRoutes(app, { authenticate, getUserId: request => request.authUser!.id });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ error }, "Request failed");
    if (!reply.sent) reply.code(500).send({ error: "internal_error", message: "An unexpected error occurred." });
  });

  return app;
}

if (process.env.NODE_ENV !== "test") {
  const app = buildServer();
  app.listen({ port: config.PORT, host: "0.0.0.0" }).then(() => {
    startCleanupWorker(app.log);
  }).catch(error => {
    app.log.error(error);
    process.exit(1);
  });
}
