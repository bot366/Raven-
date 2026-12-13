import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { OAuth2Client, CodeChallengeMethod } from "google-auth-library";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "./db.js";
import { config, isProduction } from "./config.js";
import { createToken, hashToken } from "./security.js";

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
    bodyLimit: 65536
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
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
  });
  app.register(rateLimit, { global: true, max: 120, timeWindow: "1 minute" });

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
      request.log.warn({ error: error instanceof Error ? error.message : "Google OAuth failed" }, "Google sign-in failed");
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

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ error }, "Request failed");
    if (!reply.sent) reply.code(500).send({ error: "internal_error", message: "An unexpected error occurred." });
  });

  return app;
}

if (process.env.NODE_ENV !== "test") {
  const app = buildServer();
  app.listen({ port: config.PORT, host: "0.0.0.0" }).catch(error => {
    app.log.error(error);
    process.exit(1);
  });
}
