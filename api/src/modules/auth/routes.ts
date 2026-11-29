/**
 * Port of backend/app/api/v1/endpoints/auth.py — same paths, status codes, messages,
 * cookie attributes and response bodies.
 */
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, isNull } from "drizzle-orm";
import {
  ForgotPasswordRequest,
  PasswordChangeRequest,
  ResetPasswordRequest,
  UserLogin,
  TokenRefreshRequest,
  UserRegister,
  type MeResponse,
} from "@sat/contracts";
import { cookieSecure, settings } from "../../config";
import { db, schema } from "../../db/client";
import { badRequest, forbidden, unauthorized } from "../../lib/errors";
import { sendPasswordResetEmail } from "../../lib/email";
import { sha256Hex, tokenUrlsafe } from "../../lib/hash";
import { hashPassword } from "../../lib/password";
import { dbPlanToApi, dbRoleToApi } from "../../lib/enums";
import { peerAddress, userAgent } from "../../lib/request";
import { optionalJsonBody, validate } from "../../lib/validation";
import { activeUser, type AuthEnv } from "../../middleware/auth";
import { toUserResponse } from "../users/serialize";
import { grantEntryTrial } from "../promoCodes/entryTrial";
import * as auth from "./service";

const { users, subscriptions, password_reset_tokens } = schema;
const COOKIE = "refresh_token";
const COOKIE_PATH = "/api/v1/auth";

function setRefreshCookie(c: Parameters<typeof setCookie>[0], value: string) {
  setCookie(c, COOKIE, value, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: "Lax",
    maxAge: settings.refresh_token_expire_days * 24 * 60 * 60,
    path: COOKIE_PATH,
  });
}

/** Starlette's delete_cookie: empty value, Max-Age=0, same path, SameSite=lax. */
function clearRefreshCookie(c: Parameters<typeof deleteCookie>[0]) {
  deleteCookie(c, COOKIE, { path: COOKIE_PATH, sameSite: "Lax" });
}

/**
 * FastAPI declares `body: TokenRefreshRequest | None = None`: no body at all means "use the
 * cookie" (web), but a body that is present must validate — `{}` is a 422, not a fallback.
 * A present-but-empty token string falls through to the cookie, as in the Python.
 */
async function refreshTokenFrom(c: Parameters<typeof getCookie>[0]): Promise<string | null> {
  const body = await optionalJsonBody(c, TokenRefreshRequest);
  if (body?.refresh_token) return body.refresh_token;
  return getCookie(c, COOKIE) ?? null;
}

export const authRoutes = new Hono<AuthEnv>()

  .post("/register", validate("json", UserRegister), async (c) => {
    const user = await auth.registerUser(c.req.valid("json"));
    return c.json(toUserResponse(user), 201);
  })

  .post("/login", validate("json", UserLogin), async (c) => {
    const { email, password } = c.req.valid("json");
    const user = await auth.authenticateUser(email, password);
    if (!user) throw unauthorized("Incorrect email or password", true);
    if (!user.is_active) throw forbidden("Account is disabled");

    const { tokenResponse, refreshToken } = await auth.createTokens(user, userAgent(c), peerAddress(c));
    setRefreshCookie(c, refreshToken);
    return c.json({ ...tokenResponse, refresh_token: refreshToken });
  })

  .post("/refresh", async (c) => {
    const token = await refreshTokenFrom(c);
    if (!token) throw unauthorized("Refresh token not provided");

    const result = await auth.refreshTokens(token, userAgent(c), peerAddress(c));
    // The Python calls response.delete_cookie() here and then raises — and Starlette builds
    // the error response from scratch, so the header never leaves the server. Same here.
    if (!result) throw unauthorized("Invalid or expired refresh token");
    setRefreshCookie(c, result.refreshToken);
    return c.json({ ...result.tokenResponse, refresh_token: result.refreshToken });
  })

  .post("/logout", async (c) => {
    const token = await refreshTokenFrom(c);
    if (token) await auth.revokeRefreshToken(token);
    clearRefreshCookie(c);
    return c.json({ message: "Successfully logged out", success: true });
  })

  .get("/me", activeUser, async (c) => {
    const user = c.get("user");
    // The 24-hour entry trial, granted before the plan is read so this very answer already says
    // "basic". A no-op without a query for everyone who has had it; never throws.
    await grantEntryTrial(c, user, new Date().toISOString());
    const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, user.id) });

    let plan = "free";
    if (sub && sub.status === "ACTIVE") {
      if (!sub.expires_at || new Date(sub.expires_at).getTime() > Date.now()) plan = dbPlanToApi[sub.plan];
    }

    const body: MeResponse = {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      phone: user.phone,
      role: dbRoleToApi[user.role],
      is_active: user.is_active,
      is_verified: user.is_verified,
      total_points: user.total_points,
      level: user.level,
      subscription_plan: plan,
      avatar_url: user.avatar_url,
    };
    return c.json(body);
  })

  .post("/change-password", activeUser, validate("json", PasswordChangeRequest), async (c) => {
    const { current_password, new_password } = c.req.valid("json");
    await auth.changePassword(c.get("user"), current_password, new_password);
    return c.json({ message: "Password changed successfully", success: true });
  })

  .post("/logout-all", activeUser, async (c) => {
    const count = await auth.revokeAllUserTokens(c.get("user").id);
    return c.json({ message: `Logged out from ${count} device(s)`, success: true });
  })

  .post("/forgot-password", validate("json", ForgotPasswordRequest), async (c) => {
    const { email } = c.req.valid("json");
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });

    if (user && user.is_active) {
      const now = new Date().toISOString();
      await db
        .update(password_reset_tokens)
        .set({ used_at: now })
        .where(and(eq(password_reset_tokens.user_id, user.id), isNull(password_reset_tokens.used_at)));

      const token = tokenUrlsafe(32);
      await db.insert(password_reset_tokens).values({
        token: sha256Hex(token),
        user_id: user.id,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        created_at: now,
      });
      try {
        await sendPasswordResetEmail(user.email, token);
      } catch (err) {
        console.error(`[EMAIL ERROR] Failed to send reset email: ${err}`);
      }
    }
    return c.json({ message: "If that email exists, a reset link has been sent", success: true });
  })

  .post("/reset-password", validate("json", ResetPasswordRequest), async (c) => {
    const { token, new_password } = c.req.valid("json");
    const reset = await db.query.password_reset_tokens.findFirst({
      where: eq(password_reset_tokens.token, sha256Hex(token)),
    });
    if (!reset || reset.used_at !== null) throw badRequest("Invalid or already used reset token");
    if (new Date(reset.expires_at).getTime() < Date.now()) throw badRequest("Reset token has expired");

    const user = await db.query.users.findFirst({ where: eq(users.id, reset.user_id) });
    if (!user || !user.is_active) throw badRequest("User not found");

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ password_hash: await hashPassword(new_password), updated_at: now })
        .where(eq(users.id, user.id));
      await tx.update(password_reset_tokens).set({ used_at: now }).where(eq(password_reset_tokens.id, reset.id));
    });
    return c.json({ message: "Password reset successfully", success: true });
  });
