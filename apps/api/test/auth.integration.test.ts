import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV ||= "test";
process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:5432/raven_test";
process.env.APP_ORIGIN ||= "http://localhost:5173";
process.env.WEB_APP_URL ||= "http://localhost:5173";
process.env.GOOGLE_CLIENT_ID ||= "raven-ci-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET ||= "raven-ci-client-secret";

test("Google OAuth begins with state, nonce and PKCE; username onboarding is independent of Google availability", { skip: process.env.RUN_DB_TESTS !== "true" }, async () => {
  const { buildServer } = await import("../src/server.js");
  const { pool } = await import("../src/db.js");
  const { config } = await import("../src/config.js");
  const { createToken, hashToken } = await import("../src/security.js");
  const app = buildServer();

  try {
    await app.ready();
    await pool.query("TRUNCATE admin_audit_logs,auth_tokens,sessions,users RESTART IDENTITY CASCADE");

    const oauthStart = await app.inject({ method: "GET", url: "/api/v1/auth/google" });
    assert.equal(oauthStart.statusCode, 302);
    assert.match(String(oauthStart.headers.location), /^https:\/\/accounts\.google\.com\//);
    assert.match(String(oauthStart.headers.location), /code_challenge_method=S256/);
    const oauthCookies = String(oauthStart.headers["set-cookie"]);
    assert.match(oauthCookies, /raven_oauth_state=/);
    assert.match(oauthCookies, /raven_oauth_nonce=/);
    assert.match(oauthCookies, /raven_oauth_verifier=/);

    const plan = await pool.query("SELECT id FROM plans WHERE slug='free' AND is_active=true");
    assert.equal(plan.rowCount, 1);
    const inserted = await pool.query(
      "INSERT INTO users(id,email,google_sub,password_hash,role,plan_id,status,email_verified_at) VALUES(gen_random_uuid(),'session-test@example.com','google-sub-session-test',NULL,'user',$1,'active',now()) RETURNING id",
      [plan.rows[0].id]
    );
    const userId = inserted.rows[0].id;
    const rawSession = createToken();
    await pool.query(
      "INSERT INTO sessions(id,user_id,token_hash,expires_at,last_seen_at) VALUES(gen_random_uuid(),$1,$2,now()+interval '7 days',now())",
      [userId, hashToken(rawSession)]
    );
    const cookie = "raven_session=" + rawSession;
    const headers = { origin: config.APP_ORIGIN, cookie };

    const meBeforeUsername = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers });
    assert.equal(meBeforeUsername.statusCode, 200);
    assert.equal(meBeforeUsername.json().user.onboardingCompleted, false);

    const chosen = await app.inject({
      method: "POST",
      url: "/api/v1/profile/username",
      headers,
      payload: { username: "Raven_User1" }
    });
    assert.equal(chosen.statusCode, 200);
    assert.equal(chosen.json().username, "raven_user1");

    const duplicateChange = await app.inject({
      method: "POST",
      url: "/api/v1/profile/username",
      headers,
      payload: { username: "another_name" }
    });
    assert.equal(duplicateChange.statusCode, 409);

    // The active Raven session is not coupled to a live Google session/token.
    await pool.query("UPDATE users SET google_sub=NULL WHERE id=$1", [userId]);
    const meAfterGoogleAccessLoss = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers });
    assert.equal(meAfterGoogleAccessLoss.statusCode, 200);
    assert.equal(meAfterGoogleAccessLoss.json().user.username, "raven_user1");

    const logoutAll = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout-all",
      headers,
      payload: {}
    });
    assert.equal(logoutAll.statusCode, 200);
    const afterLogout = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers });
    assert.equal(afterLogout.statusCode, 401);

    const badOrigin = await app.inject({
      method: "POST",
      url: "/api/v1/profile/username",
      headers: { origin: "https://attacker.example" },
      payload: { username: "bad_origin_user" }
    });
    assert.equal(badOrigin.statusCode, 403);
  } finally {
    await app.close();
    await pool.end();
  }
});
