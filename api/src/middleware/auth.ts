/**
 * Port of backend/app/core/deps.py.
 *
 *   HTTPBearer (missing/malformed header) → 401 "Not authenticated"      + WWW-Authenticate: Bearer
 *   a scheme that is not Bearer           → 401 "Not authenticated"      + WWW-Authenticate: Bearer
 *   bad token / wrong type / unknown user → 401 "Could not validate credentials" + WWW-Authenticate: Bearer
 *   inactive user                         → 403 "User account is disabled"
 *   require_roles miss                    → 403 "Insufficient permissions"
 */
import type { Context, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { decodeToken } from "../lib/jwt";
import { forbidden, unauthorized } from "../lib/errors";
import { dbRoleToApi, type ApiRole } from "../lib/enums";

export type DbUser = typeof schema.users.$inferSelect;

export type AuthEnv = {
  Variables: {
    user: DbUser;
    role: ApiRole;
  };
};

export async function userFromBearer(header: string | undefined): Promise<DbUser> {
  // `get_authorization_scheme_param` partitions on the FIRST space and keeps the entire
  // remainder as the credentials — unlike `String.split(" ", 2)`, which throws the rest away.
  const space = header === undefined ? -1 : header.indexOf(" ");
  const scheme = header === undefined ? "" : space === -1 ? header : header.slice(0, space);
  const credentials = header === undefined || space === -1 ? "" : header.slice(space + 1);

  // FastAPI's HTTPBearer has two branches here — nothing to read, and a scheme that is not
  // Bearer — and since 0.106 both call the same `make_not_authenticated_error()`. So
  // `Authorization: Basic abc` is "Not authenticated", not a message about the credentials.
  if (!header || !scheme || !credentials) throw unauthorized("Not authenticated", true);
  if (scheme.toLowerCase() !== "bearer") throw unauthorized("Not authenticated", true);

  const claims = await decodeToken(credentials);
  if (!claims || claims.type !== "access") throw unauthorized("Could not validate credentials", true);

  // KNOWN DEVIATION. `deps.py:41` calls `int(user_id)` outside the try that catches JWTError,
  // so a token whose `sub` is present but not a number crashes with an uncaught ValueError and
  // FastAPI answers Starlette's plain-text 500. Nothing this API issues can produce such a
  // token — `sub` is always `str(user.id)` — so it is only reachable by forging one with the
  // signing key, and a 401 is answered here rather than reproducing the crash.
  const userId = Number(claims.sub);
  if (!Number.isInteger(userId)) throw unauthorized("Could not validate credentials", true);

  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!user) throw unauthorized("Could not validate credentials", true);
  return user;
}

/** CurrentUser: any valid access token (even for a disabled account). */
export const currentUser: MiddlewareHandler<AuthEnv> = createMiddleware<AuthEnv>(async (c, next) => {
  const user = await userFromBearer(c.req.header("Authorization"));
  c.set("user", user);
  c.set("role", dbRoleToApi[user.role]);
  await next();
});

/** ActiveUser: CurrentUser + is_active. Every real endpoint uses this. */
export const activeUser: MiddlewareHandler<AuthEnv> = createMiddleware<AuthEnv>(async (c, next) => {
  const user = await userFromBearer(c.req.header("Authorization"));
  if (!user.is_active) throw forbidden("User account is disabled");
  c.set("user", user);
  c.set("role", dbRoleToApi[user.role]);
  await next();
});

/** require_roles("admin", …) — always layered on top of ActiveUser semantics. */
export function requireRoles(...roles: ApiRole[]): MiddlewareHandler<AuthEnv> {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const user = await userFromBearer(c.req.header("Authorization"));
    if (!user.is_active) throw forbidden("User account is disabled");
    const role = dbRoleToApi[user.role];
    if (!roles.includes(role)) throw forbidden("Insufficient permissions");
    c.set("user", user);
    c.set("role", role);
    await next();
  });
}

export const adminUser = requireRoles("admin");
/** Content corrections only: never use this guard for account, finance or publishing routes. */
export const contentEditor = requireRoles("checker", "admin");
export const teacherOrAdmin = requireRoles("teacher", "admin");
export const headCounselorUser = requireRoles("head_counselor", "admin");
/** The Kassa (/kassa): a cashier records payments; an admin can do everything a cashier can. */
export const cashierUser = requireRoles("cashier", "admin");
/** The CRM (/crm): every manager, plus the cashier and the admin. What each sees is the service's job. */
export const crmUser = requireRoles("manager", "head_manager", "cashier", "admin");
/** The CRM routes that act on everyone's pupils at once (bulk reassignment). */
export const crmAllUser = requireRoles("head_manager", "cashier", "admin");
/** Prices, bonuses' products, managers' accounts: the head manager and the admin. */
export const crmBoss = requireRoles("head_manager", "admin");

/**
 * Teaching staff: a teacher, a head counselor, or an admin.
 *
 * Head counselors were given the whole teacher feature rather than a second copy of it, so
 * every `/teacher/groups*` route that scopes itself to `teacher_groups.teacher_id = me.id`
 * takes this guard instead of `teacherOrAdmin`. Ownership is unchanged — `getGroupOr403`
 * still answers "is this row mine?", and a head counselor owns the groups they created
 * exactly as a teacher does. The `/teacher/admin/*` routes stay `adminUser`.
 */
export const staffUser = requireRoles("teacher", "head_counselor", "admin");

export function getUser(c: Context<AuthEnv>): DbUser {
  return c.get("user");
}
