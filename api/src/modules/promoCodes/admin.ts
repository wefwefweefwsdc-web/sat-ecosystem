/**
 * The admin side of the codes table: the codes a person made, read back the way the admin
 * screens show them, and the handful of rules the two write routes share.
 *
 * "Admin code" means `owner_user_id IS NULL` and nothing else — there is no origin column. The
 * free-week codes a mock sitting mints and the half-price offers that follow one each carry the
 * pupil they belong to in `owner_user_id`, and every query here filters them out. `kind` is not
 * part of the definition: an admin can make a trial code too, and it belongs in this list.
 *
 * Everything an admin row needs is one query — the three target joins for its name and the
 * EXISTS subqueries for `in_use` — so the list is one round trip however long it grows, and the
 * single-row read the write routes answer with is the same query with one more WHERE, so a row
 * cannot look different in the list than it did in the response that created it.
 */
import { and, count, desc, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type {
  AdminPromoCode,
  PromoCodeDetail,
  PromoCodeCreate,
  PromoCodeRedemptionRow,
  PromoCodeStatus,
  PromoCodeUpdate,
  PromoDiscountType,
  PromoScope,
  PromoTargetType,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { cheapestPriceSom, discountTypeOf, type Executor, type PromoRow } from "./eligibility";

const { promo_codes, promo_redemptions, payment_orders, teacher_groups, users } = schema;

/**
 * How many spends the details dialog lists. The same number, and the same reasoning, as the
 * rosters in /stats and /trials: it is there to look somebody up in, and the true count rides
 * out beside it as `redemption_total`.
 */
const REDEMPTION_LIMIT = 200;

export const DUPLICATE_CODE = "A promo code with this name already exists";
export const TARGET_NOT_FOUND = "Target not found";
export const LOCKED_WHEN_USED =
  "This code has already been used; only its description, dates, limits and active switch can change";

/** Two joins onto `users`, so each needs a name of its own. */
const targetUser = alias(users, "target_user");
const targetCounselor = alias(users, "target_counselor");

/**
 * Someone has spent it, or an order carries it. Four ways, because each covers a history the
 * others can miss: a Payme cancellation gives the use back — `used_count` down, `used_by_user_id`
 * cleared — while leaving `payment_orders.promo_code_id` pointing at the row; the ledger keeps a
 * released spend on purpose; and an order that predates the ledger has no ledger row at all.
 * The last two are also exactly the references that would turn a DELETE into an FK violation.
 *
 * Spelled out as SQL rather than with column interpolations. Drizzle drops the table name from a
 * column in a query with no join, so `${promo_codes.id}` inside the subquery would render as a
 * bare "id" — which Postgres resolves to the subquery's own table, and every code whose id
 * happened to equal some order's id would read as in use.
 */
const IN_USE = sql<boolean>`(
  "promo_codes"."used_count" > 0
  OR "promo_codes"."used_by_user_id" IS NOT NULL
  OR EXISTS (SELECT 1 FROM payment_orders po WHERE po.promo_code_id = "promo_codes"."id")
  OR EXISTS (SELECT 1 FROM promo_redemptions pr WHERE pr.promo_code_id = "promo_codes"."id")
)`;

/** The id in whichever target column `target_type` names; null for public, or once deleted. */
export function targetIdOf(
  row: Pick<PromoRow, "target_type" | "target_user_id" | "target_group_id" | "target_counselor_id">,
): number | null {
  switch (row.target_type) {
    case "user":
      return row.target_user_id;
    case "group":
      return row.target_group_id;
    case "centre":
      return row.target_counselor_id;
    default:
      return null;
  }
}

/**
 * Most final first. A code that is expired and switched off is `expired`, because switching it
 * back on would not revive it; one that is used up and switched off is `exhausted` for the same
 * reason. `exhausted` is the uses-left test in `checkEligibility` (./eligibility), negated.
 */
export function statusOf(row: PromoRow, nowIso: string): PromoCodeStatus {
  const nowMs = Date.parse(nowIso);
  if (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs) return "expired";
  const exhausted = row.max_uses !== null ? row.used_count >= row.max_uses : row.used_by_user_id !== null;
  if (exhausted) return "exhausted";
  if (!row.is_active) return "inactive";
  if (row.starts_at !== null && Date.parse(row.starts_at) > nowMs) return "scheduled";
  return "active";
}

/**
 * PromoCodeResponse's fields in contract order — which is the key order on the wire, and the old
 * shape first so a client that reads it by position still finds what it always did — then the
 * appended ones, then the three only an admin screen needs.
 */
export function toAdminPromoCode(
  row: PromoRow,
  extras: { target_name: string | null; in_use: boolean },
  nowIso: string,
): AdminPromoCode {
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    discount_percent: row.discount_percent,
    expires_at: iso(row.expires_at),
    is_active: row.is_active,
    used_by_user_id: row.used_by_user_id,
    used_at: iso(row.used_at),
    max_uses: row.max_uses,
    used_count: row.used_count,
    created_at: iso(row.created_at)!,
    discount_type: discountTypeOf(row),
    discount_amount_som: row.discount_amount_tiyin === null ? null : row.discount_amount_tiyin / 100,
    duration_days: row.duration_days,
    starts_at: iso(row.starts_at),
    per_user_limit: row.per_user_limit,
    // Both are varchars held to their vocabularies by a CHECK, so the casts say what the table
    // already guarantees rather than hoping.
    scope: row.scope as PromoScope,
    target_type: row.target_type as PromoTargetType,
    target_id: targetIdOf(row),
    target_name: extras.target_name,
    status: statusOf(row, nowIso),
    in_use: extras.in_use,
  };
}

type AdminRow = {
  promo: PromoRow;
  user_name: string | null;
  user_email: string | null;
  group_name: string | null;
  counselor_name: string | null;
  counselor_email: string | null;
  in_use: boolean;
};

/**
 * Who the target is, for a person to read. A target whose row has gone has had its column
 * nulled by the ON DELETE SET NULL, so its join finds nothing and this answers null — which the
 * screen shows as deleted, because such a code now matches nobody.
 */
function targetNameOf(r: AdminRow): string | null {
  switch (r.promo.target_type) {
    case "user":
      return r.user_name || r.user_email;
    case "group":
      return r.group_name;
    case "centre":
      return r.counselor_name || r.counselor_email;
    default:
      return null;
  }
}

async function adminRows(where?: SQL): Promise<AdminRow[]> {
  return db
    .select({
      promo: promo_codes,
      user_name: targetUser.full_name,
      user_email: targetUser.email,
      group_name: teacher_groups.name,
      counselor_name: targetCounselor.full_name,
      counselor_email: targetCounselor.email,
      in_use: IN_USE,
    })
    .from(promo_codes)
    .leftJoin(targetUser, eq(targetUser.id, promo_codes.target_user_id))
    .leftJoin(teacher_groups, eq(teacher_groups.id, promo_codes.target_group_id))
    .leftJoin(targetCounselor, eq(targetCounselor.id, promo_codes.target_counselor_id))
    .where(and(isNull(promo_codes.owner_user_id), where))
    // `created_at` alone is not a total order: two codes written in the same microsecond could
    // swap places between two identical requests without the id pinned behind it.
    .orderBy(desc(promo_codes.created_at), desc(promo_codes.id));
}

const serialise = (r: AdminRow, nowIso: string): AdminPromoCode =>
  toAdminPromoCode(r.promo, { target_name: targetNameOf(r), in_use: r.in_use }, nowIso);

/**
 * Every admin code, any kind, newest first. No LIMIT and no pagination, as there never was:
 * the codes a person made number in the dozens, and the screen filters them itself.
 */
export async function listAdminCodes(nowIso: string = new Date().toISOString()): Promise<AdminPromoCode[]> {
  return (await adminRows()).map((r) => serialise(r, nowIso));
}

/** One admin code as the list shows it, or null — for a missing id and for a pupil's code alike. */
export async function adminCodeById(
  id: number,
  nowIso: string = new Date().toISOString(),
): Promise<AdminPromoCode | null> {
  const [r] = await adminRows(eq(promo_codes.id, id));
  return r ? serialise(r, nowIso) : null;
}

/** The details dialog: the code, and who spent it. Null when there is no such admin code. */
export async function adminCodeDetail(
  id: number,
  nowIso: string = new Date().toISOString(),
): Promise<PromoCodeDetail | null> {
  const code = await adminCodeById(id, nowIso);
  if (!code) return null;

  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: promo_redemptions.id,
        user_id: promo_redemptions.user_id,
        full_name: users.full_name,
        email: users.email,
        redeemed_at: promo_redemptions.redeemed_at,
        released_at: promo_redemptions.released_at,
        order_id: promo_redemptions.order_id,
        order_status: payment_orders.status,
        amount_tiyin: payment_orders.amount_tiyin,
        discount_tiyin: payment_orders.discount_tiyin,
        plan: payment_orders.plan,
      })
      .from(promo_redemptions)
      .leftJoin(users, eq(users.id, promo_redemptions.user_id))
      .leftJoin(payment_orders, eq(payment_orders.id, promo_redemptions.order_id))
      .where(eq(promo_redemptions.promo_code_id, id))
      .orderBy(desc(promo_redemptions.redeemed_at), desc(promo_redemptions.id))
      .limit(REDEMPTION_LIMIT),
    db.select({ n: count() }).from(promo_redemptions).where(eq(promo_redemptions.promo_code_id, id)),
  ]);

  const redemptions: PromoCodeRedemptionRow[] = rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    full_name: r.full_name,
    email: r.email,
    redeemed_at: iso(r.redeemed_at)!,
    released_at: iso(r.released_at),
    order_id: r.order_id,
    order_status: r.order_status,
    amount_tiyin: r.amount_tiyin,
    discount_tiyin: r.discount_tiyin,
    // Lower case, the spelling /stats' roster already puts on the wire for the same column.
    plan: r.plan ? r.plan.toLowerCase() : null,
  }));

  return { ...code, redemptions, redemption_total: total?.n ?? 0 };
}

/**
 * `in_use` for one row, on the caller's executor. The edit route asks it inside its transaction,
 * after the row lock, so an order that committed while it waited is seen.
 */
export async function codeInUse(ex: Executor, id: number): Promise<boolean> {
  const [r] = await ex.select({ in_use: IN_USE }).from(promo_codes).where(eq(promo_codes.id, id));
  return r?.in_use ?? false;
}

// ---------------------------------------------------------------------------------------------
// What a code is, as the two write routes see it
// ---------------------------------------------------------------------------------------------

/**
 * A code as its form holds it: one value field per type rather than the storage spelling, where
 * a fixed code's `discount_percent` is 0 and a trial's is 100. Create builds one from its body;
 * edit builds one from the row and lays the body over it; both write it with `columnsFor`.
 */
export interface CodeState {
  code: string;
  description: string | null;
  discount_type: PromoDiscountType;
  discount_percent: number | null;
  discount_amount_som: number | null;
  duration_days: number | null;
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  per_user_limit: number;
  scope: PromoScope;
  target_type: PromoTargetType;
  target_id: number | null;
}

/** The row read back into form values. Only the value field of its own type is non-null. */
export function stateOf(row: PromoRow): CodeState {
  const type = discountTypeOf(row);
  return {
    code: row.code,
    description: row.description,
    discount_type: type,
    discount_percent: type === "percent" ? row.discount_percent : null,
    discount_amount_som:
      type === "fixed" && row.discount_amount_tiyin !== null ? row.discount_amount_tiyin / 100 : null,
    duration_days: type === "trial" ? row.duration_days : null,
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    max_uses: row.max_uses,
    per_user_limit: row.per_user_limit,
    scope: row.scope as PromoScope,
    target_type: row.target_type as PromoTargetType,
    target_id: targetIdOf(row),
  };
}

/**
 * A create body as form values. A public code carries no target id, whatever was sent: the
 * schema documents `target_id` as ignored for `public`, and storing it would make the in-use
 * lock see a change the next time the form is saved without it.
 */
export function stateFromCreate(data: PromoCodeCreate, code: string): CodeState {
  return {
    code,
    description: data.description ?? null,
    discount_type: data.discount_type,
    discount_percent: data.discount_percent ?? null,
    discount_amount_som: data.discount_amount_som ?? null,
    duration_days: data.duration_days ?? null,
    starts_at: data.starts_at,
    expires_at: data.expires_at,
    max_uses: data.max_uses ?? null,
    per_user_limit: data.per_user_limit,
    scope: data.scope,
    target_type: data.target_type,
    target_id: data.target_type === "public" ? null : (data.target_id ?? null),
  };
}

/**
 * The row with an edit laid over it. An absent key keeps what the row has; an explicit null
 * clears it, which is how the two dates and the cap are removed.
 *
 * One exception, for the target: a new audience type with no id of its own starts with none,
 * rather than inheriting the old one's. A pupil's id reread as a group id would aim the code at
 * whichever group happened to have that number.
 */
export function mergeEdit(current: CodeState, body: PromoCodeUpdate): CodeState {
  const keep = <T>(next: T | undefined, now: T): T => (next === undefined ? now : next);
  const target_type = body.target_type ?? current.target_type;
  const target_id =
    target_type === "public"
      ? null
      : keep(body.target_id, target_type === current.target_type ? current.target_id : null);
  return {
    code: body.code ?? current.code,
    description: keep(body.description, current.description),
    discount_type: body.discount_type ?? current.discount_type,
    discount_percent: keep(body.discount_percent, current.discount_percent),
    discount_amount_som: keep(body.discount_amount_som, current.discount_amount_som),
    duration_days: keep(body.duration_days, current.duration_days),
    starts_at: keep(body.starts_at, current.starts_at),
    expires_at: keep(body.expires_at, current.expires_at),
    max_uses: keep(body.max_uses, current.max_uses),
    per_user_limit: body.per_user_limit ?? current.per_user_limit,
    scope: body.scope ?? current.scope,
    target_type,
    target_id,
  };
}

/** The number that means something for this type; the other two are ignored, not compared. */
function valueOf(s: CodeState): number | null {
  if (s.discount_type === "percent") return s.discount_percent;
  if (s.discount_type === "fixed") return s.discount_amount_som;
  return s.duration_days;
}

/**
 * Does this edit change what the code *is*? Compared by value, never by key presence: the web
 * sends its whole form, and resending a locked field unchanged is not a change.
 */
export function changesIdentity(current: CodeState, next: CodeState): boolean {
  return (
    next.code !== current.code ||
    next.discount_type !== current.discount_type ||
    valueOf(next) !== valueOf(current) ||
    next.scope !== current.scope ||
    next.target_type !== current.target_type ||
    next.target_id !== current.target_id
  );
}

/** Same target, by type and id. An unchanged target is not re-checked — see the edit route. */
export function sameTarget(a: CodeState, b: CodeState): boolean {
  return a.target_type === b.target_type && a.target_id === b.target_id;
}

/**
 * A fixed discount at or above the cheapest plan it can buy is a free plan with a 1 so'm charge
 * — a trial code pretending to be a discount — so it is refused before it is stored.
 */
export function assertFixedBelowPrice(s: CodeState): void {
  if (s.discount_type !== "fixed" || s.discount_amount_som === null) return;
  const cheapest = cheapestPriceSom(s.scope);
  if (s.discount_amount_som >= cheapest) {
    throw badRequest(
      `A fixed discount must be less than ${cheapest.toLocaleString("en-US")} UZS, the cheapest plan it applies to`,
    );
  }
}

export interface TargetColumns {
  target_user_id: number | null;
  target_group_id: number | null;
  target_counselor_id: number | null;
}

/** The columns an unchanged target already has, so a nulled one stays nulled. */
export function targetColumnsOf(row: PromoRow): TargetColumns {
  return {
    target_user_id: row.target_user_id,
    target_group_id: row.target_group_id,
    target_counselor_id: row.target_counselor_id,
  };
}

/** The largest value an `integer` column holds. */
const PG_INT_MAX = 2_147_483_647;

/**
 * Check the target exists and say which column it goes in; the other two are null. A group must
 * not be archived and a centre must be a head counselor — a code aimed at either would otherwise
 * be born matching nobody, and the admin would find out from a pupil.
 */
export async function resolveTarget(
  ex: Executor,
  type: PromoTargetType,
  id: number | null,
): Promise<TargetColumns> {
  const none: TargetColumns = { target_user_id: null, target_group_id: null, target_counselor_id: null };
  if (type === "public") return none;
  // promoCodeViolations has already refused a missing id; this is the same answer if it ever
  // gets here some other way.
  if (id === null) throw badRequest(TARGET_NOT_FOUND);
  // The id columns are int4 and the contract bounds nothing, so a 2^31 (or a -0 or a 1e300)
  // would reach Postgres and come back as an out-of-range error — a 500 for what is only an id
  // that names nothing. No row has one, so it is answered as any other missing target.
  if (!Number.isSafeInteger(id) || id < 1 || id > PG_INT_MAX) throw badRequest(TARGET_NOT_FOUND);

  if (type === "user") {
    const [hit] = await ex.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
    if (!hit) throw badRequest(TARGET_NOT_FOUND);
    return { ...none, target_user_id: id };
  }
  if (type === "group") {
    const [hit] = await ex
      .select({ id: teacher_groups.id })
      .from(teacher_groups)
      .where(and(eq(teacher_groups.id, id), isNull(teacher_groups.archived_at)))
      .limit(1);
    if (!hit) throw badRequest(TARGET_NOT_FOUND);
    return { ...none, target_group_id: id };
  }
  const [hit] = await ex
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, id), eq(users.role, "HEAD_COUNSELOR")))
    .limit(1);
  if (!hit) throw badRequest(TARGET_NOT_FOUND);
  return { ...none, target_counselor_id: id };
}

/** Is `code` taken by some other row? The pre-check; the unique index is the guarantee. */
export async function codeTaken(ex: Executor, code: string, exceptId?: number): Promise<boolean> {
  const [hit] = await ex
    .select({ id: promo_codes.id })
    .from(promo_codes)
    .where(exceptId === undefined ? eq(promo_codes.code, code) : and(eq(promo_codes.code, code), ne(promo_codes.id, exceptId)))
    .limit(1);
  return !!hit;
}

/**
 * The columns a code's state is stored as, identically for create and edit — so switching type
 * on an edit clears the other type's columns rather than leaving a fixed amount under a trial.
 * `discount_percent` is NOT NULL, hence 0 on a fixed code (a reader that only knows percentages
 * gives nothing off) and 100 on a trial code (as the minted ones always have).
 */
export function columnsFor(s: CodeState, target: TargetColumns) {
  const type = s.discount_type;
  return {
    code: s.code,
    description: s.description,
    kind: type === "trial" ? "trial" : "discount",
    discount_percent: type === "percent" ? (s.discount_percent ?? 0) : type === "fixed" ? 0 : 100,
    discount_amount_tiyin: type === "fixed" && s.discount_amount_som !== null ? s.discount_amount_som * 100 : null,
    duration_days: type === "trial" ? s.duration_days : null,
    starts_at: s.starts_at,
    expires_at: s.expires_at,
    max_uses: s.max_uses,
    per_user_limit: s.per_user_limit,
    scope: s.scope,
    target_type: s.target_type,
    ...target,
  };
}

/**
 * A unique violation, wherever the driver put it. Drizzle 0.45 wraps every driver error in a
 * DrizzleQueryError with the postgres.js error as its `cause`, so the SQLSTATE is one level down;
 * the top level is checked as well for a raw query or a future driver that does not wrap.
 */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/**
 * A foreign-key violation on one of the target columns — the target `resolveTarget` found was
 * deleted before the write landed. Read from the same two levels as a unique violation. Only the
 * target constraints count: any other foreign key failing is not something "Target not found"
 * describes, and is left to surface as the error it is.
 */
export function isForeignKeyViolation(err: unknown): boolean {
  type PgError = { code?: unknown; constraint_name?: unknown };
  const e = err as (PgError & { cause?: PgError }) | null;
  for (const pg of [e, e?.cause]) {
    if (
      pg?.code === "23503" &&
      typeof pg.constraint_name === "string" &&
      pg.constraint_name.startsWith("promo_codes_target_")
    )
      return true;
  }
  return false;
}
