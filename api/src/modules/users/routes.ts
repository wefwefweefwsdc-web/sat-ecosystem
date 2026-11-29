/**
 * Port of backend/app/api/v1/endpoints/users.py.
 * Route order matters: /me and /all are registered before /:user_id so they win.
 */
import { Hono } from "hono";
import { and, count, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import {
  AccountGenerateRequest,
  AccountDeleteRequest,
  BroadcastRequest,
  SubscriptionGrantRequest,
  UserAdminUpdate,
  UserCreate,
  UserListQuery,
  UserUpdate,
  type UserAllItem,
  type UserListResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { sendBroadcastEmail } from "../../lib/email";
import { apiPlanToDb, apiRoleToDb, dbRoleToApi } from "../../lib/enums";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { syncRoleSubscription } from "../../lib/offlineTeacher";
import { generateTemporaryPassword, hashPassword, verifyPassword } from "../../lib/password";
import { definedOnly, generatePersonalCode, iso } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, type AuthEnv } from "../../middleware/auth";
import { toUserResponse, toUserWithSubscription } from "./serialize";
import { deleteUserAccount } from "./deleteAccount";
import { parentContacts } from "./parentContacts";
import { generateAccounts, listGeneratedBatches } from "./service";
import { grantEntryTrial } from "../promoCodes/entryTrial";

const { users, subscriptions } = schema;
const nowIso = () => new Date().toISOString();

function isUniqueViolation(err: unknown, needle: string): boolean {
  const e = err as { code?: string; constraint_name?: string; message?: string };
  return e?.code === "23505" && `${e.constraint_name ?? ""} ${e.message ?? ""}`.includes(needle);
}

export const usersRoutes = new Hono<AuthEnv>()

  // === Current user ===

  .get("/me", activeUser, async (c) => {
    const user = c.get("user");
    // The website's "open the platform" (the app's is /auth/me): the 24-hour entry trial, granted
    // before the subscription is read so this answer already carries it. Never throws.
    const now = nowIso();
    // The row in hand predates the grant, so a fresh one is stamped here for the dashboard.
    const granted = await grantEntryTrial(c, user, now);
    const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, user.id) });
    return c.json(toUserWithSubscription(granted ? { ...user, entry_trial_at: now } : user, sub));
  })

  .patch("/me", activeUser, validate("json", UserUpdate), async (c) => {
    const user = c.get("user");
    const patch = definedOnly(c.req.valid("json"));
    if (Object.keys(patch).length === 0) return c.json(toUserResponse(user));

    const [updated] = await db
      .update(users)
      .set({ ...patch, updated_at: nowIso() })
      .where(eq(users.id, user.id))
      .returning();
    return c.json(toUserResponse(updated!));
  })

  /**
   * Close your own account, for good.
   *
   * Required of any app that lets you make an account in the first place — App Store guideline
   * 5.1.1(v) — and it has to be reachable from inside the app rather than by writing to support.
   * So this is the pupil-facing twin of `DELETE /:user_id` below, with the admin swapped for a
   * password, and the deletion itself shared with it.
   *
   * Pupils only, deliberately. A teacher's row is the parent of their groups, whose enrolments
   * cascade away with it, and an admin's may be the last one that can still reach the back
   * office. Neither is an account somebody made for themselves in the app; both are handed out by
   * the learning centre, so both stay the centre's to close. The refusal says where to go.
   *
   * The one thing it forgets less of than the admin route: sales written into the manual ledger.
   * Here only the ones linked to the account are, because the address and numbers a pupil signs
   * up with are unverified and would otherwise let anybody erase a stranger's (see
   * `deleteUserAccount`'s `origin`).
   */
  .delete("/me", activeUser, validate("json", AccountDeleteRequest), async (c) => {
    const user = c.get("user");
    if (user.role !== "STUDENT") {
      throw forbidden(
        "Staff accounts are closed by the learning centre. Ask your administrator to remove this account.",
      );
    }

    // Re-authenticate rather than trust the bearer token. The token is enough to *use* the
    // account; this is the one request it cannot be walked back from, so it asks again.
    const { password } = c.req.valid("json");
    if (!(await verifyPassword(password, user.password_hash))) throw badRequest("Incorrect password");

    await deleteUserAccount(user.id, { origin: "self" });
    return c.body(null, 204, { "content-type": "application/json" });
  })

  // === Admin ===

  .get("/all", adminUser, async (c) => {
    const rows = await db.select().from(users).orderBy(desc(users.created_at));
    const body: UserAllItem[] = rows.map((u) => ({
      id: u.id,
      full_name: u.full_name ?? "",
      email: u.email,
      phone: u.phone ?? "",
      role: u.role ? dbRoleToApi[u.role] : "student",
      is_active: u.is_active,
      created_at: iso(u.created_at),
    }));
    return c.json(body);
  })

  .get("/", adminUser, validate("query", UserListQuery), async (c) => {
    const { page, page_size, search, role, is_active, is_preview } = c.req.valid("query");

    const filters: SQL[] = [];
    if (search) {
      const pattern = `%${search}%`;
      filters.push(or(ilike(users.email, pattern), ilike(users.full_name, pattern))!);
    }
    if (role) filters.push(eq(users.role, apiRoleToDb[role]));
    if (is_active !== undefined) filters.push(eq(users.is_active, is_active));
    if (is_preview !== undefined) filters.push(eq(users.is_preview, is_preview));
    const where = filters.length ? and(...filters) : undefined;

    const [counted] = await db.select({ total: count() }).from(users).where(where);
    const total = counted?.total ?? 0;
    const rows = await db
      .select()
      .from(users)
      .where(where)
      .orderBy(desc(users.created_at))
      .offset((page - 1) * page_size)
      .limit(page_size);

    const body: UserListResponse = {
      items: rows.map(toUserResponse),
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
    };
    return c.json(body);
  })

  /**
   * Past generations, newest first. The batch row carries the shared password in clear, which is
   * the only reason an admin can re-open a list from last month and hand it out again.
   */
  .get("/generated-accounts", adminUser, async (c) => c.json(await listGeneratedBatches()))

  /**
   * Create `count` numbered accounts on one domain, all with the same password.
   *
   * Numbering continues from the highest ever issued on that domain — live accounts *and* the
   * ranges past batches consumed — so pressing the button twice never re-issues an address.
   * Everything lands in one transaction: a batch either exists whole or not at all.
   */
  .post("/generate-accounts", adminUser, validate("json", AccountGenerateRequest), async (c) => {
    const { count, domain, password, label } = c.req.valid("json");
    const batch = await generateAccounts({
      count,
      domain,
      // No password typed: the server picks one. There is no shared default to fall back on.
      password: password ?? generateTemporaryPassword(),
      label,
      adminId: c.get("user").id,
    });
    return c.json(batch, 201);
  })

  /**
   * The parent-contact list: one pupil per row, their guardian's number, and the link to their
   * latest mock sat under a sitting code. Registered above /:user_id, like /me and /all, or the
   * path parameter would swallow it.
   *
   * It reads phone numbers belonging to people who never signed up here, so the pull is logged
   * with the admin who made it. That is the only record of it anywhere.
   */
  .get("/parent-contacts", adminUser, async (c) => {
    const rows = await parentContacts();
    console.log(`[parent-contacts] admin ${c.get("user").id} read ${rows.length} rows`);
    return c.json(rows);
  })

  .get("/:user_id", adminUser, async (c) => {
    const id = pathInt(c, "user_id");
    const user = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!user) throw notFound("User not found");
    const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, id) });
    return c.json(toUserWithSubscription(user, sub));
  })

  .post("/", adminUser, validate("json", UserCreate), async (c) => {
    const data = c.req.valid("json");
    const existing = await db.query.users.findFirst({ where: eq(users.email, data.email) });
    if (existing) throw badRequest("Email already registered");

    const password_hash = await hashPassword(data.password);
    const now = nowIso();
    const user = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({
          email: data.email,
          password_hash,
          full_name: data.full_name ?? null,
          phone: data.phone ?? null,
          avatar_url: data.avatar_url ?? null,
          role: apiRoleToDb[data.role],
          is_active: data.is_active,
          is_verified: data.is_verified,
          total_points: 0,
          level: 1,
          personal_code: generatePersonalCode(),
          created_at: now,
          updated_at: now,
        })
        .returning();
      await tx.insert(subscriptions).values({
        user_id: row!.id,
        plan: "FREE",
        status: "ACTIVE",
        created_at: now,
        updated_at: now,
      });
      // An offline teacher starts on Pro (lib/offlineTeacher.ts); everybody else stays on Free.
      await syncRoleSubscription(tx, row!.id, null, row!.role, now);
      return row!;
    });
    return c.json(toUserResponse(user), 201);
  })

  .patch("/:user_id", adminUser, validate("json", UserAdminUpdate), async (c) => {
    const id = pathInt(c, "user_id");
    const user = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!user) throw notFound("User not found");

    const { role, ...rest } = definedOnly(c.req.valid("json"));
    const patch = { ...rest, ...(role ? { role: apiRoleToDb[role] } : {}) };
    if (Object.keys(patch).length === 0) return c.json(toUserResponse(user));

    try {
      const now = nowIso();
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(users)
          .set({ ...patch, updated_at: now })
          .where(eq(users.id, id))
          .returning();
        // Giving or taking away the offline-teacher role gives or takes away its Pro, in the
        // same transaction so the two can never disagree (lib/offlineTeacher.ts).
        if (row!.role !== user.role) await syncRoleSubscription(tx, id, user.role, row!.role, now);
        return row!;
      });
      return c.json(toUserResponse(updated));
    } catch (err) {
      if (isUniqueViolation(err, "email")) throw badRequest("Email already registered");
      throw err;
    }
  })

  .delete("/:user_id", adminUser, async (c) => {
    const id = pathInt(c, "user_id");
    const user = await db.query.users.findFirst({ where: eq(users.id, id) });
    if (!user) throw notFound("User not found");
    if (user.id === c.get("user").id) throw badRequest("Cannot delete your own account");

    await deleteUserAccount(id, { origin: "admin" }); // the cascades, plus the two references that do not cascade
    return c.body(null, 204, { "content-type": "application/json" }); // FastAPI sends the header on 204 too
  })

  /**
   * Grant (or revoke) a subscription by email, with no payment involved.
   *
   * Every other write to `subscriptions` is either a hardcoded `FREE` at signup or one of the
   * two Payme callbacks, so access sold at the desk had nowhere to land. This is the third
   * writer, and it is the only one a human drives: `payment_provider: "manual"` and
   * `payment_reference: "admin:<id>"` are what tell the two apart afterwards.
   *
   * The row is upserted on `subscriptions_user_id_key` — one subscription per user — so a
   * regrant edits the existing row rather than colliding with it.
   */
  .post("/grant-subscription", adminUser, validate("json", SubscriptionGrantRequest), async (c) => {
    const { email, plan, expires_at } = c.req.valid("json");

    // `Email` lowercases the domain but preserves the local part, and ix_users_email is a plain
    // btree over a varchar — so "Ivan@gmail.com" typed into the box would miss a row stored as
    // "ivan@gmail.com". Match case-insensitively, but prefer an exact hit when one exists, so
    // two accounts differing only in case still resolve to the one the admin actually typed.
    const candidates = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
    const exact = candidates.find((u) => u.email === email);
    if (!exact && candidates.length > 1) {
      throw conflict(`${candidates.length} accounts share that email in different letter cases`);
    }
    const user = exact ?? candidates[0];
    if (!user) throw notFound("User not found");

    const now = nowIso();
    const values = {
      plan: apiPlanToDb[plan],
      status: "ACTIVE" as const,
      starts_at: now,
      expires_at,
      payment_provider: "manual",
      payment_reference: `admin:${c.get("user").id}`,
      updated_at: now,
    };
    await db
      .insert(subscriptions)
      .values({ user_id: user.id, created_at: now, ...values })
      .onConflictDoUpdate({ target: subscriptions.user_id, set: values });

    const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, user.id) });
    return c.json(toUserWithSubscription(user, sub));
  })

  .post("/broadcast", adminUser, validate("json", BroadcastRequest), async (c) => {
    const { subject, body } = c.req.valid("json");
    // Whoever unsubscribed (lib/unsubscribe.ts) is left out; everyone else gets their own link.
    const recipients = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.is_active, true),
          sql`NOT EXISTS (SELECT 1 FROM email_unsubscribes x WHERE x.user_id = ${users.id})`,
        ),
      );
    const html = body.replaceAll("\n", "<br>");
    await Promise.allSettled(recipients.map((r) => sendBroadcastEmail(r, subject, html)));
    return c.json({ message: `Broadcast sent to ${recipients.length} user(s)` });
  });
