/**
 * Port of backend/tests/test_auth.py, plus the branches that suite never covered
 * (rotation, body-vs-cookie refresh, disabled accounts, reset flow, header details).
 *
 * The register payloads carry a `phone` because the Python schema required one
 * (schemas/user.py:19) and its tests predate that field. This API takes it as optional — the
 * store builds leave it out when blank — so the missing-field case drops `full_name` instead.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { sha256Hex } from "../src/lib/hash";
import { createRefreshToken } from "../src/lib/jwt";
import {
  PASSWORD,
  authHeaders,
  cleanup,
  cookieValue,
  createUser,
  get,
  login,
  post,
  setCookieHeader,
  testStudent,
  tokenFor,
} from "./helpers";

beforeEach(cleanup);
afterEach(cleanup);

describe("registration", () => {
  test("register success", async () => {
    const res = await post("/auth/register", {
      json: { email: "newuser@test.com", password: "SecurePass123!", full_name: "New User", phone: "+998901234567" },
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.email).toBe("newuser@test.com");
    expect(data.full_name).toBe("New User");
    expect(data.role).toBe("student");
    expect(data.personal_code).toMatch(/^[A-Z0-9]{8}$/);
    expect(data).not.toHaveProperty("password");
    expect(data).not.toHaveProperty("password_hash");
    expect(typeof data.created_at).toBe("string");

    // a FREE/ACTIVE subscription is created alongside the user
    const sub = await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, data.id) });
    expect(sub?.plan).toBe("FREE");
    expect(sub?.status).toBe("ACTIVE");
  });

  test("duplicate email", async () => {
    await testStudent();
    const res = await post("/auth/register", {
      json: { email: "student@test.com", password: "SecurePass123!", full_name: "Another User", phone: "+998901234567" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail.toLowerCase()).toContain("already registered");
  });

  test("email domain is normalised like Pydantic's EmailStr", async () => {
    const res = await post("/auth/register", {
      json: { email: "Mixed.Case@TEST.com", password: "SecurePass123!", full_name: "User", phone: "+998901234567" },
    });
    expect(res.status).toBe(201);
    expect((await res.json()).email).toBe("Mixed.Case@test.com");
  });

  test("weak password → 422 with Pydantic-shaped issues", async () => {
    const res = await post("/auth/register", {
      json: { email: "user@test.com", password: "weak", full_name: "User", phone: "+998901234567" },
    });
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(Array.isArray(detail)).toBe(true);
    expect(detail[0].loc).toEqual(["body", "password"]);
    expect(detail[0].type).toBe("string_too_short");
    expect(detail[0].msg).toBe("String should have at least 8 characters");
    expect(detail[0].ctx).toEqual({ min_length: 8 });
    expect(detail).toHaveLength(1); // Pydantic stops at the length check
  });

  test("password without digit → value_error message verbatim", async () => {
    const res = await post("/auth/register", {
      json: { email: "user@test.com", password: "NoDigitsHere!", full_name: "User", phone: "+998901234567" },
    });
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(detail[0].type).toBe("value_error");
    expect(detail[0].msg).toBe("Value error, Password must contain at least one digit");
  });

  test("invalid email", async () => {
    const res = await post("/auth/register", {
      json: { email: "not-an-email", password: "SecurePass123!", full_name: "User", phone: "+998901234567" },
    });
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(detail[0]).toEqual({
      type: "value_error",
      loc: ["body", "email"],
      msg: "value is not a valid email address: An email address must have an @-sign.",
      input: "not-an-email",
      ctx: { reason: "An email address must have an @-sign." },
    });
  });

  test("missing field → type missing, with the parent object as input", async () => {
    const body = { email: "user@test.com", password: "SecurePass123!", phone: "+998901234567" };
    const res = await post("/auth/register", { json: body });
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(detail).toEqual([{ type: "missing", loc: ["body", "full_name"], msg: "Field required", input: body }]);
  });

  test("phone is optional — the store builds leave it out when blank", async () => {
    const res = await post("/auth/register", {
      json: { email: "nophone@test.com", password: "SecurePass123!", full_name: "No Phone" },
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.phone).toBeNull();
    const row = await db.query.users.findFirst({ where: eq(schema.users.id, data.id) });
    expect(row?.phone).toBeNull();
  });

  test("a phone that is sent is still checked", async () => {
    const res = await post("/auth/register", {
      json: { email: "user@test.com", password: "SecurePass123!", full_name: "User", phone: "123" },
    });
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(detail[0].loc).toEqual(["body", "phone"]);
    expect(detail[0].type).toBe("string_too_short");
  });

  test("no body at all → 422 missing body; a JSON array → model_attributes_type", async () => {
    const empty = await post("/auth/register", { raw: "" });
    expect(empty.status).toBe(422);
    expect((await empty.json()).detail).toEqual([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);

    const list = await post("/auth/register", { json: [] });
    expect(list.status).toBe(422);
    expect((await list.json()).detail[0]).toMatchObject({ type: "model_attributes_type", loc: ["body"], input: [] });
  });
});

describe("login", () => {
  test("success sets the refresh cookie and returns the token in the body", async () => {
    await testStudent();
    const res = await login("student@test.com");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(typeof data.access_token).toBe("string");
    expect(data.token_type).toBe("bearer");
    expect(data.expires_in).toBe(3600);
    expect(typeof data.refresh_token).toBe("string");
    expect(data).not.toHaveProperty("user");

    const cookie = setCookieHeader(res, "refresh_token")!;
    expect(cookie).toContain(`refresh_token=${data.refresh_token}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/api/v1/auth");
    expect(cookie).toContain("Max-Age=1209600");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie).not.toContain("Secure"); // ENVIRONMENT=development in tests
  });

  test("login bumps last_login_at and stores a hashed refresh token", async () => {
    const user = await testStudent();
    expect(user.last_login_at).toBeNull();
    const data = await (await login("student@test.com")).json();
    const after = await db.query.users.findFirst({ where: eq(schema.users.id, user.id) });
    expect(after?.last_login_at).not.toBeNull();
    const stored = await db.query.refresh_tokens.findFirst({
      where: eq(schema.refresh_tokens.token_hash, sha256Hex(data.refresh_token)),
    });
    expect(stored?.user_id).toBe(user.id);
    expect(stored?.revoked).toBe(false);
  });

  test("wrong password", async () => {
    await testStudent();
    const res = await login("student@test.com", "WrongPassword123!");
    expect(res.status).toBe(401);
    expect((await res.json()).detail.toLowerCase()).toContain("incorrect");
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  test("nonexistent user", async () => {
    const res = await login("nonexistent@test.com", "Password123!");
    expect(res.status).toBe(401);
  });

  test("disabled account", async () => {
    await createUser({ email: "disabled@test.com", is_active: false });
    const res = await login("disabled@test.com");
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Account is disabled");
  });
});

describe("token refresh", () => {
  test("refresh via cookie rotates the token", async () => {
    await testStudent();
    const loginRes = await login("student@test.com");
    const first = cookieValue(loginRes, "refresh_token")!;

    const res = await post("/auth/refresh", { cookie: `refresh_token=${first}` });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(typeof data.access_token).toBe("string");
    expect(data.refresh_token).not.toBe(first);
    expect(cookieValue(res, "refresh_token")).toBe(data.refresh_token);

    // the old one is revoked
    const again = await post("/auth/refresh", { cookie: `refresh_token=${first}` });
    expect(again.status).toBe(401);
    expect((await again.json()).detail).toBe("Invalid or expired refresh token");
    // FastAPI's delete_cookie() before raise never reaches the wire, so neither does ours.
    expect(setCookieHeader(again, "refresh_token")).toBeNull();
  });

  test("refresh via body (mobile) works and body wins over cookie", async () => {
    await testStudent();
    const { refresh_token } = await (await login("student@test.com")).json();
    const res = await post("/auth/refresh", { json: { refresh_token }, cookie: "refresh_token=garbage" });
    expect(res.status).toBe(200);
  });

  test("refresh with `{}` is a 422 (the field is required once a body is sent)", async () => {
    await testStudent();
    const first = cookieValue(await login("student@test.com"), "refresh_token")!;
    const res = await post("/auth/refresh", { json: {}, cookie: `refresh_token=${first}` });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toEqual({
      type: "missing",
      loc: ["body", "refresh_token"],
      msg: "Field required",
      input: {},
    });
  });

  test("refresh with a null token is a 422 string_type; an empty string falls back to the cookie", async () => {
    await testStudent();
    const first = cookieValue(await login("student@test.com"), "refresh_token")!;
    const bad = await post("/auth/refresh", { json: { refresh_token: null }, cookie: `refresh_token=${first}` });
    expect(bad.status).toBe(422);
    expect((await bad.json()).detail[0]).toMatchObject({ type: "string_type", loc: ["body", "refresh_token"], input: null });

    const empty = await post("/auth/refresh", { json: { refresh_token: "" }, cookie: `refresh_token=${first}` });
    expect(empty.status).toBe(200);
  });

  test("malformed JSON is a 422 json_invalid, not a 400", async () => {
    const res = await post("/auth/refresh", { raw: "{not json" });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue).toMatchObject({ type: "json_invalid", msg: "JSON decode error", input: {} });
    expect(issue.loc[0]).toBe("body");
    expect(typeof issue.ctx.error).toBe("string");
  });

  test("refresh without token", async () => {
    const res = await post("/auth/refresh");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Refresh token not provided");
  });

  test("a well-formed refresh JWT that was never issued is rejected", async () => {
    const user = await testStudent();
    const forged = await createRefreshToken(user.id);
    const res = await post("/auth/refresh", { json: { refresh_token: forged } });
    expect(res.status).toBe(401);
  });

  test("refresh for a disabled account is rejected", async () => {
    const user = await testStudent();
    const { refresh_token } = await (await login("student@test.com")).json();
    await db.update(schema.users).set({ is_active: false }).where(eq(schema.users.id, user.id));
    const res = await post("/auth/refresh", { json: { refresh_token } });
    expect(res.status).toBe(401);
  });
});

describe("current user", () => {
  test("GET /auth/me authenticated", async () => {
    const user = await testStudent();
    const res = await get("/auth/me", { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.email).toBe("student@test.com");
    expect(data.full_name).toBe("Test Student");
    expect(data.role).toBe("student");
    expect(data.subscription_plan).toBe("free");
    expect(data.total_points).toBe(0);
    expect(data.level).toBe(1);
    expect(Object.keys(data).sort()).toEqual(
      ["avatar_url", "email", "full_name", "id", "is_active", "is_verified", "level", "phone", "role", "subscription_plan", "total_points"],
    );
  });

  test("expired paid subscription reports free; live one reports its plan", async () => {
    const user = await testStudent();
    const token = await tokenFor(user);
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", expires_at: new Date(Date.now() - 1000).toISOString() })
      .where(eq(schema.subscriptions.user_id, user.id));
    expect((await (await get("/auth/me", { headers: authHeaders(token) })).json()).subscription_plan).toBe("free");

    await db
      .update(schema.subscriptions)
      .set({ expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      .where(eq(schema.subscriptions.user_id, user.id));
    expect((await (await get("/auth/me", { headers: authHeaders(token) })).json()).subscription_plan).toBe("premium");
  });

  test("unauthenticated → 401 Not authenticated + WWW-Authenticate", async () => {
    const res = await get("/auth/me");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  test("garbage token → Could not validate credentials", async () => {
    const res = await get("/auth/me", { headers: authHeaders("not.a.jwt") });
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Could not validate credentials");
  });

  test("a refresh token cannot be used as an access token", async () => {
    const user = await testStudent();
    const res = await get("/auth/me", { headers: authHeaders(await createRefreshToken(user.id)) });
    expect(res.status).toBe(401);
  });

  test("disabled account with a valid token → 403", async () => {
    const user = await createUser({ email: "disabled@test.com", is_active: false });
    const res = await get("/auth/me", { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("User account is disabled");
  });
});

describe("logout", () => {
  test("logout revokes the cookie token and clears the cookie", async () => {
    await testStudent();
    const first = cookieValue(await login("student@test.com"), "refresh_token")!;
    const res = await post("/auth/logout", { cookie: `refresh_token=${first}` });
    expect(res.status).toBe(200);
    expect((await res.json()).message.toLowerCase()).toContain("logged out");
    expect(setCookieHeader(res, "refresh_token")).toContain("Max-Age=0");
    expect((await post("/auth/refresh", { cookie: `refresh_token=${first}` })).status).toBe(401);
  });

  test("logout with body token (mobile) and without any token", async () => {
    await testStudent();
    const { refresh_token } = await (await login("student@test.com")).json();
    expect((await post("/auth/logout", { json: { refresh_token } })).status).toBe(200);
    expect((await post("/auth/refresh", { json: { refresh_token } })).status).toBe(401);
    expect((await post("/auth/logout")).status).toBe(200);
  });

  test("logout-all reports the number of live sessions revoked", async () => {
    const user = await testStudent();
    await login("student@test.com");
    await login("student@test.com");
    const res = await post("/auth/logout-all", { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("Logged out from 2 device(s)");
  });
});

describe("password change", () => {
  test("success, and every refresh token is revoked", async () => {
    const user = await testStudent();
    const { refresh_token } = await (await login("student@test.com")).json();
    const res = await post("/auth/change-password", {
      headers: authHeaders(await tokenFor(user)),
      json: { current_password: PASSWORD, new_password: "NewSecure456!" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("Password changed successfully");
    expect((await login("student@test.com", "NewSecure456!")).status).toBe(200);
    expect((await login("student@test.com", PASSWORD)).status).toBe(401);
    expect((await post("/auth/refresh", { json: { refresh_token } })).status).toBe(401);
  });

  test("wrong current password", async () => {
    const user = await testStudent();
    const res = await post("/auth/change-password", {
      headers: authHeaders(await tokenFor(user)),
      json: { current_password: "WrongPassword!", new_password: "NewSecure456!" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Current password is incorrect");
  });
});

describe("password reset", () => {
  const GENERIC = "If that email exists, a reset link has been sent";

  test("forgot-password never reveals whether the address exists", async () => {
    await testStudent();
    const known = await post("/auth/forgot-password", { json: { email: "student@test.com" } });
    const unknown = await post("/auth/forgot-password", { json: { email: "nobody@test.com" } });
    expect(await known.json()).toEqual({ message: GENERIC, success: true });
    expect(await unknown.json()).toEqual({ message: GENERIC, success: true });
  });

  test("forgot-password stores a hashed 1-hour token and retires older ones", async () => {
    const user = await testStudent();
    await post("/auth/forgot-password", { json: { email: "student@test.com" } });
    await post("/auth/forgot-password", { json: { email: "student@test.com" } });
    const rows = await db.query.password_reset_tokens.findMany({
      where: eq(schema.password_reset_tokens.user_id, user.id),
    });
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.used_at === null)).toHaveLength(1);
    const live = rows.find((r) => r.used_at === null)!;
    expect(live.token).toMatch(/^[0-9a-f]{64}$/);
    const ttl = new Date(live.expires_at).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(55 * 60 * 1000);
    expect(ttl).toBeLessThan(65 * 60 * 1000);
  });

  async function plantResetToken(userId: number, expiresInMs = 3_600_000): Promise<string> {
    const raw = "known-reset-token-" + crypto.randomUUID();
    await db.insert(schema.password_reset_tokens).values({
      token: sha256Hex(raw),
      user_id: userId,
      expires_at: new Date(Date.now() + expiresInMs).toISOString(),
      created_at: new Date().toISOString(),
    });
    return raw;
  }

  test("reset-password with a valid token, then the token is spent", async () => {
    const user = await testStudent();
    const raw = await plantResetToken(user.id);
    const res = await post("/auth/reset-password", { json: { token: raw, new_password: "Reset789!" } });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("Password reset successfully");
    expect((await login("student@test.com", "Reset789!")).status).toBe(200);

    const reuse = await post("/auth/reset-password", { json: { token: raw, new_password: "Reset789!" } });
    expect(reuse.status).toBe(400);
    expect((await reuse.json()).detail).toBe("Invalid or already used reset token");
  });

  test("expired token, unknown token, disabled user", async () => {
    const user = await testStudent();
    const expired = await plantResetToken(user.id, -1000);
    let res = await post("/auth/reset-password", { json: { token: expired, new_password: "Reset789!" } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Reset token has expired");

    res = await post("/auth/reset-password", { json: { token: "nope", new_password: "Reset789!" } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Invalid or already used reset token");

    const disabled = await createUser({ email: "disabled@test.com", is_active: false });
    const raw = await plantResetToken(disabled.id);
    res = await post("/auth/reset-password", { json: { token: raw, new_password: "Reset789!" } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("User not found");
  });

  test("reset-password validates the new password like registration", async () => {
    const res = await post("/auth/reset-password", { json: { token: "x", new_password: "short" } });
    expect(res.status).toBe(422);
  });
});
