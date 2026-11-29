/**
 * Port of backend/app/services/auth_service.py — same rules, same token shapes.
 */
import { and, eq, gt } from "drizzle-orm";
import type { TokenResponse, UserRegister } from "@sat/contracts";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import { sha256Hex } from "../../lib/hash";
import { createAccessToken, createRefreshToken, decodeToken } from "../../lib/jwt";
import { hashPassword, verifyPassword } from "../../lib/password";
import { dbRoleToApi } from "../../lib/enums";
import { generatePersonalCode } from "../../lib/serialize";
import { badRequest } from "../../lib/errors";
import { assertClaimable, guestOrderByCode, lockClaimable, markClaimed } from "../payments/guest";

export type DbUser = typeof schema.users.$inferSelect;

const { users, subscriptions, refresh_tokens } = schema;

const nowIso = () => new Date().toISOString();

/** register_user: duplicate email → ValueError("Email already registered") → 400 */
export async function registerUser(data: UserRegister): Promise<DbUser> {
  const existing = await db.query.users.findFirst({ where: eq(users.email, data.email) });
  if (existing) throw badRequest("Email already registered");

  // Checked before the password is hashed, so a mistyped code is answered at once. The real
  // check is the locked one inside the transaction; this only spares the wait.
  const claimCode = data.claim_code?.trim() || null;
  if (claimCode) assertClaimable(await guestOrderByCode(claimCode));

  const password_hash = await hashPassword(data.password);

  // personal_code is unique; retry on the (astronomically rare) collision
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const now = nowIso();
        const [user] = await tx
          .insert(users)
          .values({
            email: data.email,
            password_hash,
            full_name: data.full_name,
            phone: data.phone ?? null,
            // Absent from the mobile app's payload, which is why the contract has it optional.
            parent_phone: data.parent_phone ?? null,
            role: "STUDENT",
            is_active: true,
            is_verified: false,
            total_points: 0,
            level: 1,
            personal_code: generatePersonalCode(),
            created_at: now,
            updated_at: now,
          })
          .returning();
        // A paid guest order becomes the new account's first month. Locked, and re-judged under
        // the lock, so two registrations racing on one code cannot both get it: the loser's
        // throw rolls its whole account back, which is the honest answer - it was never paid for.
        const paid = claimCode ? await lockClaimable(tx, claimCode) : null;
        await tx.insert(subscriptions).values({
          user_id: user!.id,
          plan: paid?.plan ?? "FREE",
          status: "ACTIVE",
          ...(paid
            ? {
                starts_at: now,
                expires_at: new Date(Date.parse(now) + paid.days * 86_400_000).toISOString(),
                payment_reference: paid.payme_transaction_id,
                payment_provider: "payme",
              }
            : {}),
          created_at: now,
          updated_at: now,
        });
        if (paid) await markClaimed(tx, paid.id, user!.id, now);
        return user!;
      });
    } catch (err) {
      if (attempt === 4 || !isUniqueViolation(err, "personal_code")) throw err;
    }
  }
  throw new Error("unreachable");
}

function isUniqueViolation(err: unknown, column: string): boolean {
  const e = err as { code?: string; constraint_name?: string; message?: string };
  return e?.code === "23505" && (e.constraint_name?.includes(column) ?? e.message?.includes(column) ?? false);
}

/** authenticate_user: null on unknown email or wrong password; bumps last_login_at */
export async function authenticateUser(email: string, password: string): Promise<DbUser | null> {
  const user = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (!user) return null;
  if (!(await verifyPassword(password, user.password_hash))) return null;

  const [updated] = await db
    .update(users)
    .set({ last_login_at: nowIso(), updated_at: nowIso() })
    .where(eq(users.id, user.id))
    .returning();
  return updated ?? user;
}

export interface TokenPair {
  tokenResponse: TokenResponse;
  refreshToken: string;
}

/** create_tokens: access carries {"role": ...}; refresh is stored as sha256 hex */
export async function createTokens(
  user: DbUser,
  userAgent: string | null,
  ipAddress: string | null,
): Promise<TokenPair> {
  const accessToken = await createAccessToken(user.id, { role: dbRoleToApi[user.role] });
  const refreshToken = await createRefreshToken(user.id);

  const now = nowIso();
  const expiresAt = new Date(Date.now() + settings.refresh_token_expire_days * 86_400_000).toISOString();
  await db.insert(refresh_tokens).values({
    user_id: user.id,
    token_hash: sha256Hex(refreshToken),
    expires_at: expiresAt,
    revoked: false,
    user_agent: userAgent,
    ip_address: ipAddress,
    created_at: now,
    updated_at: now,
  });

  return {
    tokenResponse: {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: settings.access_token_expire_minutes * 60,
    },
    refreshToken,
  };
}

/** refresh_tokens: rotate. Returns null for any invalid/expired/revoked token or inactive user. */
export async function refreshTokens(
  refreshToken: string,
  userAgent: string | null,
  ipAddress: string | null,
): Promise<TokenPair | null> {
  const claims = await decodeToken(refreshToken);
  if (!claims || claims.type !== "refresh") return null;

  const stored = await db.query.refresh_tokens.findFirst({
    where: and(
      eq(refresh_tokens.token_hash, sha256Hex(refreshToken)),
      eq(refresh_tokens.revoked, false),
      gt(refresh_tokens.expires_at, nowIso()),
    ),
  });
  if (!stored) return null;

  const user = await db.query.users.findFirst({ where: eq(users.id, stored.user_id) });
  if (!user || !user.is_active) return null;

  await db
    .update(refresh_tokens)
    .set({ revoked: true, revoked_at: nowIso(), updated_at: nowIso() })
    .where(eq(refresh_tokens.id, stored.id));

  return createTokens(user, userAgent, ipAddress);
}

/** revoke_refresh_token: idempotent; true if a live token was revoked */
export async function revokeRefreshToken(refreshToken: string): Promise<boolean> {
  const rows = await db
    .update(refresh_tokens)
    .set({ revoked: true, revoked_at: nowIso(), updated_at: nowIso() })
    .where(and(eq(refresh_tokens.token_hash, sha256Hex(refreshToken)), eq(refresh_tokens.revoked, false)))
    .returning({ id: refresh_tokens.id });
  return rows.length > 0;
}

/** revoke_all_user_tokens: returns how many were revoked */
export async function revokeAllUserTokens(userId: number): Promise<number> {
  const rows = await db
    .update(refresh_tokens)
    .set({ revoked: true, revoked_at: nowIso(), updated_at: nowIso() })
    .where(and(eq(refresh_tokens.user_id, userId), eq(refresh_tokens.revoked, false)))
    .returning({ id: refresh_tokens.id });
  return rows.length;
}

/** change_password: wrong current → 400 "Current password is incorrect"; revokes every session */
export async function changePassword(user: DbUser, currentPassword: string, newPassword: string): Promise<void> {
  if (!(await verifyPassword(currentPassword, user.password_hash))) {
    throw badRequest("Current password is incorrect");
  }
  await db
    .update(users)
    .set({ password_hash: await hashPassword(newPassword), updated_at: nowIso() })
    .where(eq(users.id, user.id));
  await revokeAllUserTokens(user.id);
}
