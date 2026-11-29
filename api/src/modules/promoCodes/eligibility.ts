/**
 * May this pupil spend this code, now, on this? One function, so the three places that spend a
 * code — /validate, the checkout, /activate-trial — cannot disagree about the answer.
 *
 * The caller has already found the row, and when it is about to spend it, has locked it
 * (`SELECT … FOR UPDATE` inside a READ COMMITTED transaction). That order matters: under READ
 * COMMITTED a statement that waited on a lock re-checks only its own row, not a subquery on
 * another table, so the per-pupil count below has to be *issued* after the lock is held, not
 * folded into the statement that takes it. Two taps from one pupil then queue on the code row,
 * and the second counts the first's redemption.
 *
 * The reasons are for the caller's branching and for tests. They never reach a client verbatim:
 * every failure is answered with one message, so a code cannot be probed for who it is for or
 * how many uses it has left. The one exception is `scope`, which is checked last on purpose —
 * a `scope` failure means everything else passed, so telling the pupil "this code is for the
 * other plan" gives away nothing they could not already see.
 *
 * A use is spent when the order is placed, not when it is paid, so a pupil who walked away from
 * the Payme page still holds one. Their next checkout on the code cancels that order and takes
 * the use back before it asks (see `reclaimableOrders`), so a code is never refused to a pupil
 * who has not actually paid with it. A read that only shows the answer — /validate, the
 * dashboard's offer card — passes `preview` to be told what that checkout will be told.
 */
import { and, count, eq, isNull, lt, or, sql } from "drizzle-orm";
import { TIER_PRICES, type PromoDiscountType, type PromoScope } from "@sat/contracts";
import { tierPricesCached } from "../../lib/tierPrices";
import { schema } from "../../db/client";
import type { Executor } from "../attempts/service";

export type { Executor };

const {
  promo_codes,
  promo_redemptions,
  payment_orders,
  teacher_groups,
  group_enrollments,
  counselor_classes,
  counselor_class_members,
} = schema;

export type PromoRow = typeof promo_codes.$inferSelect;
export type PaidTier = keyof typeof TIER_PRICES;

export type EligibilityFailure =
  | "inactive"
  | "kind"
  | "not_started"
  | "expired"
  | "not_owner"
  | "not_targeted"
  | "exhausted"
  | "per_user"
  | "needs_account"
  | "scope";

export type Eligibility = { ok: true } | { ok: false; reason: EligibilityFailure };

/** Payme will not accept a zero-amount transaction, so every discount bottoms out at 1 so'm. */
export const MIN_CHARGE_TIYIN = 100;

/** What a code gives. Derived from the row, never stored — see `PromoDiscountType`. */
export function discountTypeOf(row: Pick<PromoRow, "kind" | "discount_amount_tiyin">): PromoDiscountType {
  if (row.kind === "trial") return "trial";
  return row.discount_amount_tiyin !== null ? "fixed" : "percent";
}

/**
 * What a discount code takes off a list price, and what is left to charge.
 *
 * A percentage truncates, as the checkout always has, so the pupil is never charged a tiyin more
 * than the rounded-down discount promises. A fixed amount is capped at the price. Either way the
 * charge floors at 1 so'm. A trial code is not a discount and has no price; asking is a bug.
 */
export function priceWithPromo(
  row: Pick<PromoRow, "kind" | "discount_percent" | "discount_amount_tiyin">,
  listTiyin: number,
): { discountTiyin: number; chargedTiyin: number } {
  const type = discountTypeOf(row);
  if (type === "trial") throw new Error("priceWithPromo: a trial code has no price");
  const discountTiyin =
    type === "fixed"
      ? Math.min(row.discount_amount_tiyin ?? 0, listTiyin)
      : Math.trunc((listTiyin * row.discount_percent) / 100);
  return { discountTiyin, chargedTiyin: Math.max(listTiyin - discountTiyin, MIN_CHARGE_TIYIN) };
}

/**
 * The cheapest list price, in so'm, a code of this scope can be spent on. A fixed discount must
 * stay below it — otherwise it is a free plan with a 1 so'm charge, which is a trial code
 * pretending to be a discount.
 */
export function cheapestPriceSom(scope: PromoScope): number {
  const prices = tierPricesCached();
  if (scope === "all") return Math.min(prices.basic, prices.premium);
  return prices[scope];
}

/**
 * Is `userId` one of the pupils an admin code is for? A target whose id has been nulled by its
 * `ON DELETE SET NULL` matches nobody — a code for a deleted group must not fall open to all.
 */
export async function isTargeted(ex: Executor, row: PromoRow, userId: number): Promise<boolean> {
  switch (row.target_type) {
    case "public":
      return true;
    case "user":
      return row.target_user_id !== null && row.target_user_id === userId;
    case "group": {
      if (row.target_group_id === null) return false;
      const [hit] = await ex
        .select({ one: sql<number>`1` })
        .from(group_enrollments)
        .innerJoin(teacher_groups, eq(teacher_groups.id, group_enrollments.group_id))
        .where(
          and(
            eq(group_enrollments.group_id, row.target_group_id),
            eq(group_enrollments.student_id, userId),
            eq(group_enrollments.is_active, true),
            eq(teacher_groups.is_active, true),
            isNull(teacher_groups.archived_at),
          ),
        )
        .limit(1);
      return !!hit;
    }
    case "centre": {
      if (row.target_counselor_id === null) return false;
      const [hit] = await ex
        .select({ one: sql<number>`1` })
        .from(counselor_class_members)
        .innerJoin(counselor_classes, eq(counselor_classes.id, counselor_class_members.class_id))
        .where(
          and(
            eq(counselor_classes.counselor_id, row.target_counselor_id),
            eq(counselor_classes.is_active, true),
            eq(counselor_class_members.student_id, userId),
          ),
        )
        .limit(1);
      return !!hit;
    }
    default:
      // A value the CHECK does not allow. Refuse rather than guess.
      return false;
  }
}

/** Uses this pupil holds on this code that no cancelled payment has given back. */
export async function liveRedemptions(ex: Executor, promoId: number, userId: number): Promise<number> {
  const [row] = await ex
    .select({ n: count() })
    .from(promo_redemptions)
    .where(
      and(
        eq(promo_redemptions.promo_code_id, promoId),
        eq(promo_redemptions.user_id, userId),
        isNull(promo_redemptions.released_at),
      ),
    );
  return row?.n ?? 0;
}

/**
 * How long an order carrying a promo code may sit unpaid, with no Payme transaction behind it,
 * before somebody else's checkout on the same code takes its use back.
 *
 * The use is spent when the order is made, not when it is paid — it has to be, or two pupils
 * could both be sent to Payme holding the last use of a code. So a pupil who opens the Payme page
 * and walks away would hold that use for good: Payme only ever cancels a transaction it created,
 * and an abandoned order never got one. There is no scheduler in this codebase to tidy these up,
 * so the checkout does it, lazily, at the one moment it matters — when somebody tries that code
 * again.
 *
 * The pupil who placed the order does not wait for this: their own next checkout replaces it at
 * any age. Thirty minutes is only how long an unpaid order keeps the use from everybody else, so
 * it has to be far longer than a real payment takes. The cost is a pupil who sits on the Payme
 * page for longer than this, loses the last use to somebody else and then pays — CreateTransaction
 * answers -31008 and they start again.
 */
export const STALE_PROMO_ORDER_MINUTES = 30;

/**
 * The orders a checkout on this code by `userId` cancels, to take their uses back, before it
 * judges the code: pending, never bound to a Payme transaction, and either the caller's own — at
 * any age, so a pupil's new checkout replaces the one they walked away from — or anybody's that
 * has been abandoned for STALE_PROMO_ORDER_MINUTES. `userId` null, a landing-page guest, takes
 * back only the abandoned ones.
 *
 * An order Payme holds a transaction for is never one of them, however old: its pupil may be
 * typing their card number this second, and if they are not, Payme cancels it itself.
 */
export function reclaimableOrders(promoId: number, userId: number | null, now: string) {
  const cutoff = new Date(Date.parse(now) - STALE_PROMO_ORDER_MINUTES * 60_000).toISOString();
  const abandoned = lt(payment_orders.created_at, cutoff);
  return and(
    eq(payment_orders.promo_code_id, promoId),
    eq(payment_orders.status, "pending"),
    isNull(payment_orders.payme_transaction_id),
    userId === null ? abandoned : or(abandoned, eq(payment_orders.user_id, userId)),
  );
}

/**
 * The uses those orders hold — in all, and this pupil's own — which is what that checkout gives
 * back before it asks. Counted the way `releaseForOrder` gives them back: an order whose ledger row
 * is already released holds nothing, and one placed before the ledger existed has no row and holds
 * a use on the counter alone.
 */
export async function reclaimableUses(
  ex: Executor,
  promoId: number,
  userId: number,
  now: string,
): Promise<{ all: number; own: number }> {
  const [row] = await ex
    .select({
      all: count(),
      own: sql<number>`count(*) filter (where ${promo_redemptions.user_id} = ${userId})::int`,
    })
    .from(payment_orders)
    .leftJoin(promo_redemptions, eq(promo_redemptions.order_id, payment_orders.id))
    .where(and(reclaimableOrders(promoId, userId, now), isNull(promo_redemptions.released_at)));
  return { all: row?.all ?? 0, own: row?.own ?? 0 };
}

/**
 * The checks, in order: switched on, the right kind, inside its window, the caller's own (an
 * owned code) or one it is aimed at (an admin code), a use left, a use left *for this pupil*,
 * and finally the plan.
 *
 * `tier` is the plan being bought. Without one, scope is not checked — the caller has nothing to
 * check it against, and deciding what that means is the caller's business.
 *
 * `preview` is for a read that only shows the answer. It counts the uses held by
 * `reclaimableOrders` as already given back, because the pupil's checkout will give them back
 * before it asks. The checkout itself leaves it off: by the time it asks, it has cancelled those
 * orders, and the locked row is the truth.
 */
export async function checkEligibility(
  ex: Executor,
  row: PromoRow,
  userId: number,
  opts: { now: string; kind: "discount" | "trial"; tier?: PaidTier | null; preview?: boolean },
): Promise<Eligibility> {
  const nowMs = Date.parse(opts.now);
  if (!row.is_active) return { ok: false, reason: "inactive" };
  if (row.kind !== opts.kind) return { ok: false, reason: "kind" };
  if (row.starts_at !== null && Date.parse(row.starts_at) > nowMs) return { ok: false, reason: "not_started" };
  if (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs) return { ok: false, reason: "expired" };

  if (row.owner_user_id !== null) {
    // A pupil's own code — a minted free week or a post-trial offer. Its owner is its audience,
    // and the admin targeting columns are never set on one.
    if (row.owner_user_id !== userId) return { ok: false, reason: "not_owner" };
  } else if (!(await isTargeted(ex, row, userId))) {
    return { ok: false, reason: "not_targeted" };
  }

  const back = opts.preview ? await reclaimableUses(ex, row.id, userId, opts.now) : { all: 0, own: 0 };

  // An uncapped code is single-use, guarded by `used_by_user_id`; a capped one by its counter.
  // This is the rule; `hasUsesLeft()` in ./offer is its SQL spelling and decides nothing.
  const usesLeft =
    row.max_uses === null
      ? row.used_by_user_id === null || back.all > 0
      : Math.max(row.used_count - back.all, 0) < row.max_uses;
  // An uncapped code's one use, held by this very pupil, is their own limit rather than the code
  // running out on them — /validate tells them they have used it, not that it is invalid.
  if (!usesLeft)
    return { ok: false, reason: row.max_uses === null && row.used_by_user_id === userId ? "per_user" : "exhausted" };

  if ((await liveRedemptions(ex, row.id, userId)) - back.own >= row.per_user_limit)
    return { ok: false, reason: "per_user" };

  if (opts.tier && row.scope !== "all" && row.scope !== opts.tier) return { ok: false, reason: "scope" };
  return { ok: true };
}

/**
 * Uses of this code still held by orders a landing-page guest placed under this phone number -
 * claimed or not, since a claim keeps `guest_phone`. Digits only, so "+998 90 123" and
 * "99890123" are one person.
 */
async function liveGuestRedemptions(ex: Executor, promoId: number, phoneDigits: string): Promise<number> {
  const [row] = await ex
    .select({ n: count() })
    .from(promo_redemptions)
    .innerJoin(payment_orders, eq(payment_orders.id, promo_redemptions.order_id))
    .where(
      and(
        eq(promo_redemptions.promo_code_id, promoId),
        isNull(promo_redemptions.released_at),
        sql`regexp_replace(${payment_orders.guest_phone}, '[^0-9]', '', 'g') = ${phoneDigits}`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * checkEligibility for a landing-page guest, who has no account to match a code against. Only a
 * public admin discount code with a use cap qualifies: an owned code is somebody's, a targeted one
 * is for a group a guest is not in, and an uncapped code is single-use through `used_by_user_id`,
 * which a guest cannot fill. `per_user_limit` is counted per phone number instead of per pupil -
 * looser, but the code is public and capped either way. `phone` null skips that one check, for
 * the read-only validate route, which has not been told the number yet.
 */
export async function checkGuestEligibility(
  ex: Executor,
  row: PromoRow,
  phone: string | null,
  opts: { now: string; tier: PaidTier },
): Promise<Eligibility> {
  const nowMs = Date.parse(opts.now);
  if (!row.is_active) return { ok: false, reason: "inactive" };
  if (row.kind !== "discount") return { ok: false, reason: "kind" };
  if (row.starts_at !== null && Date.parse(row.starts_at) > nowMs) return { ok: false, reason: "not_started" };
  if (row.expires_at !== null && Date.parse(row.expires_at) <= nowMs) return { ok: false, reason: "expired" };
  if (row.owner_user_id !== null) return { ok: false, reason: "not_owner" };
  if (row.target_type !== "public") return { ok: false, reason: "not_targeted" };
  if (row.max_uses === null) return { ok: false, reason: "needs_account" };
  if (row.used_count >= row.max_uses) return { ok: false, reason: "exhausted" };
  if (phone !== null && (await liveGuestRedemptions(ex, row.id, phone.replace(/\D/g, ""))) >= row.per_user_limit)
    return { ok: false, reason: "per_user" };
  if (row.scope !== "all" && row.scope !== opts.tier) return { ok: false, reason: "scope" };
  return { ok: true };
}
