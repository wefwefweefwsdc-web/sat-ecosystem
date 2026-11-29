/**
 * Promo codes: the codes an admin makes and the numbers behind them, the two automatic rules,
 * and the three routes a pupil uses to look at a code or spend one.
 *
 * Two families share the table, told apart by `owner_user_id` and nothing else:
 *
 *   - Admin codes (`owner_user_id IS NULL`), made by a person. A code can take a percentage
 *     off, take a fixed number of so'm off, or give some free days. It can be aimed at one
 *     pupil, a teacher's group or a head counselor's centre, and limited to one plan. It can be
 *     scheduled, and capped both in total and per pupil. `./admin` reads them back the way the
 *     screens show them, and holds the rules that create and edit share.
 *   - A pupil's own codes: the free week a finished mock earns, and the half-price offer that
 *     follows it. They are listed on /trials and never in the admin list. /rules decides whether
 *     they are handed to everybody or only to the `trial-promo` testers.
 *
 * Whether a pupil may spend a code is `checkEligibility()` in ./eligibility, and nothing here
 * works it out again. /validate asks it without spending anything. /activate-trial below and the
 * checkout in payments/routes.ts first lock the code row, then ask it, then spend the code
 * through `recordRedemption()`, which writes the ledger row and bumps the counter. /validate
 * reserves nothing, so all it can do is decline to promise.
 *
 * Once a code is in use (spent, or carried by an order), what it *is* is frozen: its name,
 * type, value, plan and audience. A pupil paid on the strength of those. Its description, dates,
 * limits and switch can still change. It can be switched off but not deleted, and refusing the
 * delete is also what keeps the ledger's and the orders' foreign keys from turning it into a 500.
 *
 * Python behaviours still reproduced on purpose:
 *   - `code = data.code or _generate_code()` on create. The schema turns `""` into null and
 *     `"   "` into `""`, both are falsy, so both quietly get a generated code rather than a
 *     complaint. A random clash then reports the duplicate message about a code nobody typed.
 *   - Create never compares `expires_at` with the present. An admin can make a code that is
 *     already expired; the list shows it as such.
 *   - /validate always answers 200 with `valid: false` and one message for every failure, so it
 *     cannot be used to discover which codes exist. The one exception is a code for the other
 *     plan: by then the pupil has shown they hold a good code, so saying so gives nothing away.
 */
import { Hono } from "hono";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  ActivateTrialRequest,
  EndTrialRequest,
  PromoCodeCreate,
  PromoCodeToggle,
  PromoCodeUpdate,
  PromoRulesUpdate,
  TrialReminderSendRequest,
  TrialReminderSendToRequest,
  ValidatePromoRequest,
  promoCodeViolations,
  type ActivateTrialResponse,
  type AdminPersonalOffer,
  type AdminTrialCode,
  type AdminTrialList,
  type EndTrialResponse,
  type PostTrialOffer,
  type PromoCodeStats,
  type PromoRedemption,
  type PromoScope,
  type PromoTopCode,
  type TrialReminderPreview,
  type TrialReminderSendToResponse,
  type TrialReminderTestResponse,
  type ValidatePromoResponse,
} from "@sat/contracts";
import { db, schema, sql as rawSql } from "../../db/client";
import { settings } from "../../config";
import { deliverEmail } from "../../lib/email";
import { listUnsubscribeHeaders } from "../../lib/unsubscribe";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { optionalJsonBody, pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { previewing } from "../../middleware/preview";
import { REPORT_TZ, reportDay } from "../../middleware/traffic";
import { TRIAL_DURATION_DAYS, TRIAL_PLAN } from "../attempts/service";
import {
  DUPLICATE_CODE,
  LOCKED_WHEN_USED,
  TARGET_NOT_FOUND,
  adminCodeById,
  adminCodeDetail,
  assertFixedBelowPrice,
  changesIdentity,
  codeInUse,
  codeTaken,
  columnsFor,
  isForeignKeyViolation,
  isUniqueViolation,
  listAdminCodes,
  mergeEdit,
  resolveTarget,
  sameTarget,
  stateFromCreate,
  stateOf,
  targetColumnsOf,
} from "./admin";
import { checkEligibility, discountTypeOf } from "./eligibility";
import { issuePostTrialOffer, personalOffer, postTrialOfferDue, sharedOffer } from "./offer";
import { recordRedemption } from "./redemptions";
import { offerEmailSummary, offerTerms, sampleOfferEmail, sendOfferChunk, sendOfferTo } from "./offerEmails";
import { reminderSummary, sampleReminder, sendReminderChunk, sendReminderTo } from "./reminders";
import { promoRules, writePromoRules } from "./rules";

const { promo_codes, subscriptions, users } = schema;

const DAY_MS = 86_400_000;

/**
 * How many redemptions /stats sends back. The table is a roster, not a ledger — it is there to
 * answer "who used one", and nobody scrolls past a couple of hundred rows. The true count goes
 * out beside it as `redemption_total`, so the screen can say it is showing part of the list
 * rather than quietly ending.
 */
const REDEMPTION_LIMIT = 200;

/**
 * How many rows each list in /trials sends back. Same reasoning as REDEMPTION_LIMIT above, and
 * deliberately the same number: those lists are rosters to look somebody up in, not ledgers, and
 * the true counts go out beside them.
 */
const TRIAL_LIST_LIMIT = 200;

/** The leaderboard on the analytics tab. Ten is what fits on it without scrolling. */
const TOP_CODES_LIMIT = 10;

/**
 * /validate's one answer for every failure but the plan and the pupil's own uses (below), so a
 * code cannot be probed.
 */
const INVALID_CODE = "Promo kod yaroqsiz yoki muddati tugagan";

/**
 * /validate's other exception: the pupil has already had as many uses of this code as it allows.
 * Paid, or being paid at Payme this minute — an order they walked away from does not count, since
 * their next checkout gives its use back (`preview` in checkEligibility). Specific for the reason
 * a scope mismatch is: it is only reached once every check about the code itself has passed, and
 * it is about the caller's own account, so it tells nobody anything they did not know. "Invalid
 * or expired" about a code that is neither would only send the pupil off to type it again.
 */
const CODE_ALREADY_USED = "Siz bu promo koddan allaqachon foydalangansiz";

/** One message for every rejection, the same choice /validate makes and for the same reason. */
const TRIAL_REJECTED = "Promo kod yaroqsiz, muddati tugagan yoki allaqachon ishlatilgan";

/**
 * One of the two rejections that are allowed to be specific.
 *
 * TRIAL_REJECTED is deliberately vague because it answers a question about a *code*, and a pupil
 * holding one valid code could otherwise use this route to test whether other pupils' codes exist.
 * This one answers a question about the caller's own account and names no code at all, so there is
 * nothing here to probe with — and a pupil who is told "invalid or already used" about a code they
 * have never touched would reasonably try again, and again.
 */
const TRIAL_ALREADY_REDEEMED =
  "Bepul hafta har bir o'quvchiga bir marta beriladi — siz undan allaqachon foydalangansiz";

/**
 * The other: a Pro code, valid for this pupil in every other respect, while they still have
 * Standard time running. Specific for the reason /validate names the plan on a scope mismatch —
 * it is only said once every check about the code has passed, so it tells a stranger nothing —
 * and because the pupil can act on it: the code is kept, and works once the Standard time ends.
 */
const TRIAL_PRO_OVER_STANDARD =
  "Bu Pro kodi: uni joriy Standard obunangiz tugagandan keyin faollashtiring — promo kod saqlanib qoldi";

const PROMO_NOT_FOUND = "Promo code not found";

/** The discount email promises what Rule 2 mints, so it waits for Rule 2. */
const OFFER_RULE_OFF = "Turn Rule 2 on first: the email promises the discount that Rule 2 gives";

const nowIso = () => new Date().toISOString();

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * `_generate_code()` — ten characters of `ascii_uppercase + digits`. Python draws them with
 * `secrets.choice`, which is unbiased; the modulo here leans very slightly towards the first
 * four letters, the same trade `generatePersonalCode` already makes. Only the alphabet and the
 * length are observable.
 */
function generateCode(): string {
  const buf = new Uint8Array(10);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += ALPHABET[b % ALPHABET.length];
  return out;
}

const formatSom = (som: number) => som.toLocaleString("en-US");

/** An admin code the route was about to answer with, gone again between the write and the read. */
async function answerWith(id: number, now: string) {
  const code = await adminCodeById(id, now);
  if (!code) throw notFound(PROMO_NOT_FOUND);
  return code;
}

export const promoCodesRoutes = new Hono<AuthEnv>()

  /**
   * Every admin code, of every type, newest first, with its status, its audience by name, and
   * whether it is in use. The pupils' own codes are not here: there is one per pupil, so a few
   * hundred of them would bury every hand-made one, and an admin cannot act on them anyway.
   * GET /trials below lists them with the pupil named.
   */
  .get("/", adminUser, async (c) => c.json(await listAdminCodes()))

  /**
   * The numbers behind the codes: how many exist, how many were spent, by whom, for how much
   * — and whether those pupils came back and paid once the discount ran out.
   *
   * Retention is computed from `payment_orders` and never from `subscriptions`, and that is not
   * a preference. `subscriptions` is UNIQUE on user_id: one row per pupil, rewritten in place on
   * every renewal, so it records the present and no history whatsoever. `payment_orders` is the
   * only append-only account of what anybody ever paid, so it is the only table that can answer
   * "did they pay again afterwards?" at all.
   *
   * `codes`, `top_codes` and the monthly `created` and `used` are about admin codes only, as the
   * list is. `money`, the monthly revenue and `retention` count every paid order that carried a
   * code, a pupil's own half-price offer included, because the question they answer is what
   * discounting earned. `trial` is the minted free weeks only; an admin's own trial code is in
   * the list and counted with the rest.
   *
   * `status` on an order is a plain varchar; 'paid' is the only value that means money arrived,
   * and a Payme cancellation moves an order out of it while leaving `promo_code_id` in place.
   *
   * Raw SQL rather than Drizzle throughout — FILTER aggregates, UNION ALL and LATERALs — as
   * analytics/subscriptionStats.ts is written, and for the same reason. Note every
   * `${nowParam}::timestamptz`: Drizzle swaps postgres.js's timestamptz serializer for a
   * pass-through, so a JS Date handed to a raw query is never encoded and the driver throws.
   * Parameters go in as ISO strings and are cast in SQL.
   */
  .get("/stats", adminUser, async (c) => {
    const now = new Date();
    const nowParam = now.toISOString();

    // ---- the stock of admin codes ------------------------------------------------------
    // "Active" is what a pupil could spend today: switched on, started, not expired, uses left.
    // "Used up" is a CASE rather than `used_by_user_id IS NOT NULL` because every spend writes
    // that column, capped or not; reading it alone would move a code with four of its five uses
    // left out of Active while the server still accepts it. The CASE is the SQL spelling of the
    // uses-left test in `checkEligibility` (./eligibility), which is what the server applies.
    const [codeCounts] = await rawSql<
      { total: string; used: string; active: string; expired: string }[]
    >`
      SELECT COUNT(*) AS total,
             COUNT(*) FILTER (
               WHERE CASE WHEN max_uses IS NULL THEN used_by_user_id IS NOT NULL
                          ELSE used_count >= max_uses END
             ) AS used,
             COUNT(*) FILTER (
               WHERE CASE WHEN max_uses IS NULL THEN used_by_user_id IS NULL
                          ELSE used_count < max_uses END
                 AND is_active
                 AND (starts_at IS NULL OR starts_at <= ${nowParam}::timestamptz)
                 AND (expires_at IS NULL OR expires_at > ${nowParam}::timestamptz)
             ) AS active,
             COUNT(*) FILTER (
               WHERE CASE WHEN max_uses IS NULL THEN used_by_user_id IS NULL
                          ELSE used_count < max_uses END
                 AND expires_at IS NOT NULL AND expires_at <= ${nowParam}::timestamptz
             ) AS expired
      FROM promo_codes
      WHERE owner_user_id IS NULL
    `;

    // ---- what the codes were worth, and how much of Payme they are ---------------------
    // `amount_tiyin` is what was charged after the discount; `discount_tiyin` is what was given
    // away. One pass over the paid orders gives both the promo slice and the whole it is a
    // share of, so the two cannot be counted at different instants.
    const [orders] = await rawSql<
      { paid_orders: string; promo_orders: string; revenue: string; discount: string }[]
    >`
      SELECT COUNT(*) AS paid_orders,
             COUNT(*) FILTER (WHERE promo_code_id IS NOT NULL) AS promo_orders,
             COALESCE(SUM(amount_tiyin) FILTER (WHERE promo_code_id IS NOT NULL), 0) AS revenue,
             COALESCE(SUM(discount_tiyin) FILTER (WHERE promo_code_id IS NOT NULL), 0) AS discount
      FROM payment_orders
      WHERE status = 'paid'
    `;
    const paidOrders = Number(orders?.paid_orders ?? 0);
    const promoOrders = Number(orders?.promo_orders ?? 0);

    // ---- twelve months of created / used / earned --------------------------------------
    // Tashkent months, not UTC ones: a UTC month turns over at 05:00 local time, so a code made
    // on the evening of the 31st would land in the next month's bar. The month list is built in
    // JS from the same clock and the rows are backfilled against it, so a quiet month is a zero
    // on the chart rather than a missing point the line silently interpolates across.
    //
    // `used` counts live ledger rows, not `used_at`: `used_at` holds only the latest spend, so
    // a capped code spent five times in five months would be one use in the last of them. A
    // spend a cancelled payment gave back is released, and not counted.
    const [yr0, mo0] = reportDay(now).split("-").map(Number) as [number, number];
    const months: string[] = [];
    for (let i = 11; i >= 0; i -= 1) {
      let yr = yr0;
      let mo = mo0 - i;
      while (mo <= 0) {
        mo += 12;
        yr -= 1;
      }
      months.push(`${String(yr).padStart(4, "0")}-${String(mo).padStart(2, "0")}`);
    }

    const monthlyRows = await rawSql<
      { month: string; created: string; used: string; revenue: string }[]
    >`
      WITH b AS (
        SELECT (DATE_TRUNC('month', ${nowParam}::timestamptz AT TIME ZONE ${REPORT_TZ})
                  - INTERVAL '11 months') AT TIME ZONE ${REPORT_TZ} AS since
      ), ev AS (
        SELECT pc.created_at AS at, 1 AS created, 0 AS used, 0 AS revenue
          FROM promo_codes pc CROSS JOIN b
         WHERE pc.owner_user_id IS NULL AND pc.created_at >= b.since
        UNION ALL
        SELECT r.redeemed_at, 0, 1, 0
          FROM promo_redemptions r
          JOIN promo_codes pc ON pc.id = r.promo_code_id
          CROSS JOIN b
         WHERE pc.owner_user_id IS NULL AND r.released_at IS NULL AND r.redeemed_at >= b.since
        UNION ALL
        SELECT o.created_at, 0, 0, o.amount_tiyin
          FROM payment_orders o CROSS JOIN b
         WHERE o.status = 'paid' AND o.promo_code_id IS NOT NULL AND o.created_at >= b.since
      )
      SELECT TO_CHAR(at AT TIME ZONE ${REPORT_TZ}, 'YYYY-MM') AS month,
             SUM(created) AS created,
             SUM(used) AS used,
             SUM(revenue) AS revenue
        FROM ev
       GROUP BY 1
    `;
    const monthlyMap = new Map(monthlyRows.map((r) => [r.month, r]));
    const monthly = months.map((m) => {
      const row = monthlyMap.get(m);
      return {
        month: m,
        created: Number(row?.created ?? 0),
        used: Number(row?.used ?? 0),
        revenue_tiyin: Number(row?.revenue ?? 0),
      };
    });

    // ---- who used what -----------------------------------------------------------------
    // One row per spent code, newest first, capped. The total is selected separately and
    // returned alongside so the table can say "200 of N" instead of quietly ending early.
    // `po` is the paid order the code rode in on, `nxt` the pupil's next payment after it, and
    // `aft` their first payment once the discounted days were over — which is what turns this
    // from a list of redemptions into a list of outcomes. A capped code appears once, under its
    // latest spender; the details dialog (GET /:promo_id) reads the ledger for every spend.
    //
    // `aft` is a second lateral rather than a comparison against `nxt`. Asking whether the NEXT
    // payment fell past the covered period answers a different question: a pupil who tops up
    // mid-period and then genuinely renews would read as never having renewed, because their
    // next payment was the top-up. Paying while still covered is normal here — PerformTransaction
    // extends from the current expiry precisely so that paying early stacks the month, and a
    // Standard→Pro upgrade is a second paid order by design. The question is whether ANY payment
    // landed after the discount ran out, so that is what the lateral asks.
    const redemptionRows = await rawSql<
      {
        id: number;
        code: string;
        discount_percent: number;
        used_at: string | null;
        user_id: number;
        full_name: string | null;
        email: string;
        amount_tiyin: number | null;
        discount_tiyin: number | null;
        days: number | null;
        plan: string | null;
        paid_again: boolean;
        renewed_after_expiry: boolean;
        next_paid_at: string | null;
      }[]
    >`
      SELECT pc.id, pc.code, pc.discount_percent, pc.used_at::text AS used_at,
             u.id AS user_id, u.full_name, u.email,
             po.amount_tiyin, po.discount_tiyin, po.days, LOWER(po.plan::text) AS plan,
             (nxt.next_at IS NOT NULL) AS paid_again,
             (aft.after_at IS NOT NULL) AS renewed_after_expiry,
             nxt.next_at::text AS next_paid_at
      FROM promo_codes pc
      JOIN users u ON u.id = pc.used_by_user_id
      LEFT JOIN LATERAL (
        SELECT p.amount_tiyin, p.discount_tiyin, p.days, p.plan, p.created_at
        FROM payment_orders p
        WHERE p.promo_code_id = pc.id AND p.status = 'paid'
        ORDER BY p.created_at DESC
        LIMIT 1
      ) po ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(p2.created_at) AS next_at
        FROM payment_orders p2
        WHERE p2.user_id = u.id AND p2.status = 'paid'
          AND p2.created_at > COALESCE(po.created_at, pc.used_at)
      ) nxt ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(p3.created_at) AS after_at
        FROM payment_orders p3
        WHERE p3.user_id = u.id AND p3.status = 'paid'
          AND p3.created_at > po.created_at
          AND p3.created_at >= po.created_at + make_interval(days => po.days)
      ) aft ON TRUE
      WHERE pc.kind = 'discount' AND pc.used_by_user_id IS NOT NULL
      ORDER BY pc.used_at DESC NULLS LAST, pc.id DESC
      LIMIT ${REDEMPTION_LIMIT}
    `;

    const redemptions: PromoRedemption[] = redemptionRows.map((r) => ({
      promo_code_id: r.id,
      code: r.code,
      discount_percent: r.discount_percent,
      used_at: iso(r.used_at),
      user_id: r.user_id,
      full_name: r.full_name,
      email: r.email,
      amount_tiyin: r.amount_tiyin,
      discount_tiyin: r.discount_tiyin,
      days: r.days,
      plan: r.plan,
      paid_again: r.paid_again,
      renewed_after_expiry: r.renewed_after_expiry,
      next_paid_at: iso(r.next_paid_at),
    }));

    const [redemptionTotal] = await rawSql<{ cnt: string }[]>`
      SELECT COUNT(*) AS cnt FROM promo_codes
      WHERE kind = 'discount' AND used_by_user_id IS NOT NULL
    `;

    // ---- did they come back? -----------------------------------------------------------
    // DISTINCT ON collapses a pupil who redeemed more than one code over time down to their
    // latest promo order, so nobody is counted twice and the "did they renew" verdict is about
    // the most recent discount rather than a two-year-old one.
    //
    // `paid_again` is any later payment; `paid_again_after_expiry` is the strict reading of the
    // question and the one worth watching, because a payment that lands while the discounted
    // days are still running is a top-up, not a renewal. make_interval(days => ...) rather than
    // string concatenation into an interval: typed, and PG 12+, while we are on 16.
    //
    // The two are separate laterals on purpose. `nxt` is the pupil's next payment and `aft` is
    // their first one after the covered period, and those are not the same row: somebody who
    // tops up on day 10 of a 30-day discounted month and renews on day 35 has a `nxt` of day 10.
    // Testing `nxt.next_at >= covered_until` would call that pupil a non-renewer. Since paying
    // early is supported and stacks the month, that is a common shape, not a corner case.
    //
    // avg_gap_days averages over `aft` for the same reason it counts over it: averaging the gap
    // for everybody who paid again would fold in top-ups as NEGATIVE days, and the card that
    // prints it says "after it ended". Now it is the average over exactly the pupils counted as
    // having renewed, and it cannot come back negative.
    const [retention] = await rawSql<
      {
        redeemed_users: string;
        paid_again: string;
        paid_again_after_expiry: string;
        still_paying: string;
        avg_gap_days: string | null;
      }[]
    >`
      WITH promo_order AS (
        SELECT DISTINCT ON (po.user_id)
               po.user_id,
               po.created_at,
               po.created_at + make_interval(days => po.days) AS covered_until
        FROM payment_orders po
        WHERE po.status = 'paid' AND po.promo_code_id IS NOT NULL
        ORDER BY po.user_id, po.created_at DESC
      )
      SELECT COUNT(*) AS redeemed_users,
             COUNT(*) FILTER (WHERE nxt.next_at IS NOT NULL) AS paid_again,
             COUNT(*) FILTER (WHERE aft.after_at IS NOT NULL) AS paid_again_after_expiry,
             COUNT(*) FILTER (
               WHERE s.plan <> 'FREE' AND s.status = 'ACTIVE'
                 AND (s.expires_at IS NULL OR s.expires_at > ${nowParam}::timestamptz)
             ) AS still_paying,
             AVG(EXTRACT(EPOCH FROM (aft.after_at - p.covered_until)) / 86400.0)
               FILTER (WHERE aft.after_at IS NOT NULL) AS avg_gap_days
      FROM promo_order p
      LEFT JOIN LATERAL (
        SELECT MIN(po2.created_at) AS next_at
        FROM payment_orders po2
        WHERE po2.user_id = p.user_id AND po2.status = 'paid' AND po2.created_at > p.created_at
      ) nxt ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(po3.created_at) AS after_at
        FROM payment_orders po3
        WHERE po3.user_id = p.user_id AND po3.status = 'paid'
          AND po3.created_at > p.created_at
          AND po3.created_at >= p.covered_until
      ) aft ON TRUE
      LEFT JOIN subscriptions s ON s.user_id = p.user_id
    `;

    // ---- the free week -----------------------------------------------------------------
    // The minted codes only. They never appear in the codes list, so without this block the
    // free week a mock sitting earns would be invisible on the screen that reports on codes. An
    // admin's own trial code is a different thing, handed out by hand, and is counted above.
    const [trialCounts] = await rawSql<
      { minted: string; activated: string; expired_unused: string }[]
    >`
      SELECT COUNT(*) AS minted,
             COUNT(*) FILTER (WHERE used_by_user_id IS NOT NULL) AS activated,
             COUNT(*) FILTER (
               WHERE used_by_user_id IS NULL
                 AND expires_at IS NOT NULL AND expires_at <= ${nowParam}::timestamptz
             ) AS expired_unused
      FROM promo_codes
      WHERE kind = 'trial' AND owner_user_id IS NOT NULL
    `;

    // A trial whose free days have not run out yet cannot have failed to convert, so it is
    // reported separately rather than counted as a pupil who did not come back.
    const [trialRetention] = await rawSql<
      {
        activated_users: string;
        paid_after: string;
        paid_after_it_ended: string;
        still_running: string;
      }[]
    >`
      WITH t AS (
        SELECT DISTINCT ON (pc.used_by_user_id)
               pc.used_by_user_id AS user_id,
               pc.used_at,
               pc.used_at + make_interval(days => COALESCE(pc.duration_days, ${TRIAL_DURATION_DAYS}))
                 AS covered_until
        FROM promo_codes pc
        WHERE pc.kind = 'trial' AND pc.owner_user_id IS NOT NULL
          AND pc.used_by_user_id IS NOT NULL AND pc.used_at IS NOT NULL
        ORDER BY pc.used_by_user_id, pc.used_at DESC
      )
      SELECT COUNT(*) AS activated_users,
             COUNT(*) FILTER (WHERE nxt.next_at IS NOT NULL) AS paid_after,
             COUNT(*) FILTER (WHERE aft.after_at IS NOT NULL) AS paid_after_it_ended,
             COUNT(*) FILTER (WHERE t.covered_until > ${nowParam}::timestamptz) AS still_running
      FROM t
      LEFT JOIN LATERAL (
        SELECT MIN(po.created_at) AS next_at
        FROM payment_orders po
        WHERE po.user_id = t.user_id AND po.status = 'paid' AND po.created_at > t.used_at
      ) nxt ON TRUE
      LEFT JOIN LATERAL (
        SELECT MIN(po2.created_at) AS after_at
        FROM payment_orders po2
        WHERE po2.user_id = t.user_id AND po2.status = 'paid'
          AND po2.created_at > t.used_at
          AND po2.created_at >= t.covered_until
      ) aft ON TRUE
    `;

    // ---- the leaderboard ---------------------------------------------------------------
    // Admin codes that did something: spent at least once, or carried by a paid order. The
    // second half matters for a code whose uses a cancellation gave back but whose other orders
    // stand. `uses` is the counter, which a cancellation decrements, so it is live spends.
    const topRows = await rawSql<
      {
        id: number;
        code: string;
        kind: string;
        discount_percent: number;
        discount_amount_tiyin: number | null;
        duration_days: number | null;
        used_count: number;
        paid_orders: string;
        revenue: string;
        discount: string;
      }[]
    >`
      SELECT pc.id, pc.code, pc.kind, pc.discount_percent, pc.discount_amount_tiyin,
             pc.duration_days, pc.used_count,
             COALESCE(o.paid_orders, 0) AS paid_orders,
             COALESCE(o.revenue, 0) AS revenue,
             COALESCE(o.discount, 0) AS discount
        FROM promo_codes pc
        LEFT JOIN (
          SELECT promo_code_id,
                 COUNT(*) AS paid_orders,
                 SUM(amount_tiyin) AS revenue,
                 SUM(discount_tiyin) AS discount
            FROM payment_orders
           WHERE status = 'paid' AND promo_code_id IS NOT NULL
           GROUP BY promo_code_id
        ) o ON o.promo_code_id = pc.id
       WHERE pc.owner_user_id IS NULL
         AND (pc.used_count > 0 OR o.paid_orders IS NOT NULL)
       ORDER BY pc.used_count DESC, COALESCE(o.paid_orders, 0) DESC, pc.id
       LIMIT ${TOP_CODES_LIMIT}
    `;
    const top_codes: PromoTopCode[] = topRows.map((r) => ({
      id: r.id,
      code: r.code,
      discount_type: discountTypeOf(r),
      discount_percent: r.discount_percent,
      discount_amount_som: r.discount_amount_tiyin === null ? null : r.discount_amount_tiyin / 100,
      duration_days: r.duration_days,
      uses: r.used_count,
      paid_orders: Number(r.paid_orders),
      revenue_tiyin: Number(r.revenue),
      discount_tiyin: Number(r.discount),
    }));

    const avgGap = retention?.avg_gap_days;
    const body: PromoCodeStats = {
      generated_at: nowParam,
      codes: {
        total: Number(codeCounts?.total ?? 0),
        used: Number(codeCounts?.used ?? 0),
        active: Number(codeCounts?.active ?? 0),
        expired: Number(codeCounts?.expired ?? 0),
      },
      money: {
        paid_orders: promoOrders,
        revenue_tiyin: Number(orders?.revenue ?? 0),
        discount_tiyin: Number(orders?.discount ?? 0),
      },
      monthly,
      redemptions,
      redemption_total: Number(redemptionTotal?.cnt ?? 0),
      retention: {
        redeemed_users: Number(retention?.redeemed_users ?? 0),
        paid_again: Number(retention?.paid_again ?? 0),
        paid_again_after_expiry: Number(retention?.paid_again_after_expiry ?? 0),
        still_paying: Number(retention?.still_paying ?? 0),
        avg_gap_days:
          avgGap == null ? null : Math.round(Number(avgGap) * 10) / 10,
      },
      trial: {
        minted: Number(trialCounts?.minted ?? 0),
        activated: Number(trialCounts?.activated ?? 0),
        expired_unused: Number(trialCounts?.expired_unused ?? 0),
        activated_users: Number(trialRetention?.activated_users ?? 0),
        paid_after: Number(trialRetention?.paid_after ?? 0),
        paid_after_it_ended: Number(trialRetention?.paid_after_it_ended ?? 0),
        still_running: Number(trialRetention?.still_running ?? 0),
      },
      top_codes,
      payme: {
        paid_orders: paidOrders,
        promo_orders: promoOrders,
        share_percent: paidOrders === 0 ? 0 : Math.round((promoOrders / paidOrders) * 1000) / 10,
      },
    };
    return c.json(body);
  })

  /**
   * Every free-week code and every half-price offer, with the pupil named. Admin only.
   *
   * The codes list leaves both out because they belong to one pupil and an admin cannot act on
   * them, so /stats' aggregate numbers would otherwise be the only view of them. Aggregates
   * cannot answer the question that actually gets asked, which is "did *this* account get its
   * code". An admin's own trial code is not here: it is in the codes list with the rest.
   *
   * Two caps and two true counts. These are rosters to look somebody up in, not ledgers to
   * reconcile: nobody scrolls past a couple of hundred rows, and the totals ride out beside them
   * so the screen can say it is showing part of a list rather than quietly ending.
   *
   * Raw SQL for the same reason /stats above is — a LEFT JOIN onto users and an EXISTS against
   * payment_orders read better as SQL than as a Drizzle expression tree. Note the `::text` casts:
   * postgres.js parses timestamptz into a Date, and iso() reproduces Pydantic's spelling from
   * Postgres's own text more faithfully than it can from a millisecond Date.
   */
  .get("/trials", adminUser, async (c) => {
    const [counts] = await rawSql<{ trials: string; offers: string }[]>`
      SELECT COUNT(*) FILTER (WHERE kind = 'trial') AS trials,
             COUNT(*) FILTER (WHERE kind = 'discount') AS offers
        FROM promo_codes
       WHERE owner_user_id IS NOT NULL
    `;

    const trialRows = await rawSql<
      {
        id: number;
        code: string;
        user_id: number | null;
        full_name: string | null;
        email: string | null;
        created_at: string;
        expires_at: string | null;
        used_at: string | null;
        duration_days: number | null;
        reminded_at: string | null;
      }[]
    >`
      SELECT p.id, p.code, p.owner_user_id AS user_id, u.full_name, u.email,
             p.created_at::text AS created_at,
             p.expires_at::text AS expires_at,
             p.used_at::text AS used_at,
             p.duration_days,
             r.sent_at::text AS reminded_at
        FROM promo_codes p
        LEFT JOIN users u ON u.id = p.owner_user_id
        LEFT JOIN trial_reminders r ON r.promo_code_id = p.id AND r.provider_message_id IS NOT NULL
       WHERE p.kind = 'trial' AND p.owner_user_id IS NOT NULL
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ${TRIAL_LIST_LIMIT}
    `;

    const offerRows = await rawSql<
      {
        id: number;
        code: string;
        user_id: number | null;
        full_name: string | null;
        email: string | null;
        discount_percent: number;
        created_at: string;
        expires_at: string | null;
        used_at: string | null;
        paid: boolean;
      }[]
    >`
      SELECT p.id, p.code, p.owner_user_id AS user_id, u.full_name, u.email,
             p.discount_percent,
             p.created_at::text AS created_at,
             p.expires_at::text AS expires_at,
             p.used_at::text AS used_at,
             EXISTS (
               SELECT 1 FROM payment_orders o
                WHERE o.promo_code_id = p.id AND o.status = 'paid'
             ) AS paid
        FROM promo_codes p
        LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.kind = 'discount' AND p.owner_user_id IS NOT NULL
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ${TRIAL_LIST_LIMIT}
    `;

    const nowMs = Date.now();

    const trials: AdminTrialCode[] = trialRows.map((r) => {
      const usedAt = iso(r.used_at);
      const expiresAt = iso(r.expires_at);
      const days = r.duration_days ?? TRIAL_DURATION_DAYS;
      // Derived here and on neither client, so the results page, this table and any future reader
      // cannot disagree about when somebody's week ended.
      const accessEndsAt = usedAt
        ? new Date(new Date(usedAt).getTime() + days * DAY_MS).toISOString()
        : null;
      const status: AdminTrialCode["status"] = !usedAt
        ? expiresAt && new Date(expiresAt).getTime() <= nowMs
          ? "lapsed"
          : "unclaimed"
        : accessEndsAt && new Date(accessEndsAt).getTime() <= nowMs
          ? "ended"
          : "running";
      return {
        id: r.id,
        code: r.code,
        user_id: r.user_id,
        full_name: r.full_name,
        email: r.email,
        created_at: iso(r.created_at)!,
        expires_at: expiresAt,
        used_at: usedAt,
        duration_days: r.duration_days,
        access_ends_at: accessEndsAt,
        status,
        reminded_at: iso(r.reminded_at),
      };
    });

    const offers: AdminPersonalOffer[] = offerRows.map((r) => {
      const usedAt = iso(r.used_at);
      const expiresAt = iso(r.expires_at);
      const status: AdminPersonalOffer["status"] = usedAt
        ? "used"
        : expiresAt && new Date(expiresAt).getTime() <= nowMs
          ? "expired"
          : "unused";
      return {
        id: r.id,
        code: r.code,
        user_id: r.user_id,
        full_name: r.full_name,
        email: r.email,
        discount_percent: r.discount_percent,
        created_at: iso(r.created_at)!,
        expires_at: expiresAt,
        used_at: usedAt,
        paid: r.paid,
        status,
      };
    });

    const body: AdminTrialList = {
      trials,
      trial_total: Number(counts?.trials ?? 0),
      offers,
      offer_total: Number(counts?.offers ?? 0),
    };
    return c.json(body);
  })

  /**
   * The free-week reminder email (./reminders): who the next Send would reach, who is left out
   * and why, and how the emails sent so far have done. Admin only, and read-only.
   */
  .get("/trial-reminders", adminUser, async (c) => c.json(await reminderSummary()))

  /**
   * The email as a pupil gets it, with the admin's own name and a made-up code, for the screen to
   * show before anybody presses Send. `?reopened=true` shows the wording a pupil whose code had
   * lapsed receives. Sends nothing.
   */
  .get("/trial-reminders/preview", adminUser, async (c) => {
    const me = getUser(c);
    const body: TrialReminderPreview = sampleReminder(me, c.req.query("reopened") === "true", new Date());
    return c.json(body);
  })

  /**
   * The same sample, actually sent - to the admin pressing the button and nobody else - so the
   * email can be seen in a real inbox before three hundred pupils see it. Marks nobody as emailed.
   */
  .post("/trial-reminders/test", adminUser, async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    const me = getUser(c);
    const email = sampleReminder(me, false, new Date());
    const outcome = await deliverEmail(me.email, `[TEST] ${email.subject}`, email.html, {
      text: email.text,
      headers: listUnsubscribeHeaders(me.id),
    });
    if (outcome.status === "skipped") throw badRequest("Your own address is not one email can be sent to");
    if (outcome.status === "failed") throw new ApiError(502, `The email provider refused it: ${outcome.message}`);
    const body: TrialReminderTestResponse = { to: me.email, message: `Test email sent to ${me.email}` };
    return c.json(body);
  })

  /**
   * Email the next few pupils who never activated their free week. Admin only.
   *
   * THIS MAILS REAL PUPILS. A call sends at most `limit` emails and answers with the cursor to
   * carry on from; the admin screen calls it again until nothing remains. Each pupil is emailed
   * once, ever, whoever presses Send and however many times. Refused with 503 before anything is
   * claimed when the server cannot send mail, so a development server never marks pupils as
   * emailed that were not.
   */
  .post("/trial-reminders/send", adminUser, validate("json", TrialReminderSendRequest), async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    const me = getUser(c);
    return c.json(await sendReminderChunk(me.id, c.req.valid("json")));
  })

  /**
   * The real email to up to twenty pupils named by address - their own code, their own link - so
   * an admin can check the whole path on a few before pressing the big Send. MAILS REAL PUPILS,
   * and uses up each one's single email exactly as the big send would. Admin only; 503 with no
   * mail key, before anything is claimed.
   */
  .post("/trial-reminders/send-to", adminUser, validate("json", TrialReminderSendToRequest), async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    const me = getUser(c);
    const body: TrialReminderSendToResponse = {
      results: await sendReminderTo(me.id, c.req.valid("json").emails),
    };
    return c.json(body);
  })

  /**
   * The discount email (./offerEmails): who the next Send would reach, who is left out and why,
   * the terms it would state, and how the emails sent so far have done. Admin only, read-only.
   */
  .get("/offer-emails", adminUser, async (c) => c.json(await offerEmailSummary()))

  /** The email as a pupil gets it, with the admin's own name and today's terms. Sends nothing. */
  .get("/offer-emails/preview", adminUser, async (c) => {
    const body: TrialReminderPreview = await sampleOfferEmail(getUser(c));
    return c.json(body);
  })

  /** The same sample, sent to the admin pressing the button and nobody else. Marks nobody. */
  .post("/offer-emails/test", adminUser, async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    const me = getUser(c);
    const email = await sampleOfferEmail(me);
    const outcome = await deliverEmail(me.email, `[TEST] ${email.subject}`, email.html, {
      text: email.text,
      headers: listUnsubscribeHeaders(me.id),
    });
    if (outcome.status === "skipped") throw badRequest("Your own address is not one email can be sent to");
    if (outcome.status === "failed") throw new ApiError(502, `The email provider refused it: ${outcome.message}`);
    const body: TrialReminderTestResponse = { to: me.email, message: `Test email sent to ${me.email}` };
    return c.json(body);
  })

  /**
   * Email the next few pupils the discount. Admin only.
   *
   * THIS MAILS REAL PUPILS - every active student, a few per call, the screen calling again with
   * the cursor until nothing remains. Each pupil is emailed once, ever. Refused with 503 before
   * anything is claimed when the server cannot send mail, and with 400 while Rule 2 is Off: the
   * email promises a discount, and Rule 2 is what mints it.
   */
  .post("/offer-emails/send", adminUser, validate("json", TrialReminderSendRequest), async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    if (!(await offerTerms()).offer_enabled) throw badRequest(OFFER_RULE_OFF);
    const me = getUser(c);
    return c.json(await sendOfferChunk(me.id, c.req.valid("json")));
  })

  /**
   * The real email to up to twenty pupils named by address. MAILS REAL PUPILS and spends each
   * one's single email exactly as the big send would. Same 503 and 400 as the big send.
   */
  .post("/offer-emails/send-to", adminUser, validate("json", TrialReminderSendToRequest), async (c) => {
    if (!settings.resend_api_key) throw new ApiError(503, "Email sending is not configured on this server");
    if (!(await offerTerms()).offer_enabled) throw badRequest(OFFER_RULE_OFF);
    const me = getUser(c);
    const body: TrialReminderSendToResponse = { results: await sendOfferTo(me.id, c.req.valid("json").emails) };
    return c.json(body);
  })

  /** The automatic rules as they stand. Admin only. */
  .get("/rules", adminUser, async (c) => c.json(await promoRules()))

  /** Save the switches and the percent. They apply from the next request; no deploy between. */
  .put("/rules", adminUser, validate("json", PromoRulesUpdate), async (c) => {
    const me = getUser(c);
    return c.json(await writePromoRules(c.req.valid("json"), me.id, nowIso()));
  })

  /**
   * The pupil's own half-price code, or null.
   *
   * Minted here rather than pushed, because there is nothing in this codebase to push from:
   * there is no scheduler, nothing fires when a subscription lapses, and expiry is a WHERE
   * predicate evaluated at read time in half a dozen places. So the first read after the free
   * week runs out is the event, exactly as opening a result page is the event that mints the
   * trial code in the first place.
   *
   * Null is the ordinary answer and not an error: the pupil never took a free week, or is still
   * inside one. A minting failure answers null too, for the same reason `issueTrialPromo` does —
   * a promotional code is never worth failing a page load over.
   *
   * Open to every pupil rather than gated as a preview route: with the rule off, a pupil who was
   * already offered a code still sees it until it runs out, and a tester is minted one anyway.
   */
  .get("/my-offer", activeUser, async (c) => {
    const me = getUser(c);
    const now = nowIso();

    // `me` is the row auth.ts already read, so the eligibility question costs no query at all,
    // and the overwhelmingly common answer — a pupil who has never taken the week — costs
    // nothing beyond it.
    if (!postTrialOfferDue(me, now)) return c.json(null as PostTrialOffer | null);

    // Seven days since the claim is when a minted week ends, but an admin's trial code can run
    // for up to ninety. A pupil still inside free time is not offered money off it yet.
    const [stillFree] = await db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.user_id, me.id),
          eq(subscriptions.payment_provider, "trial"),
          eq(subscriptions.status, "ACTIVE"),
          gt(subscriptions.expires_at, now),
        ),
      )
      .limit(1);
    if (stillFree) return c.json(null as PostTrialOffer | null);

    const rules = await promoRules();
    let offer: PostTrialOffer | null = null;
    if (previewing(c, "trial-promo") || rules.post_trial_enabled) {
      // Rule 2 has a shared code: every pupil is shown that one, at its own price, for as long
      // as they can still spend it. Nothing is minted.
      if (rules.post_trial_code_id !== null) {
        return c.json(await sharedOffer(rules.post_trial_code_id, me.id, now).catch(() => null));
      }
      try {
        offer = await issuePostTrialOffer(me.id, now, rules.post_trial_percent);
      } catch {
        // The mint failed. Fall back to whatever is already stored rather than 500ing a
        // dashboard over a discount; if that read fails too the pupil simply does not see the
        // card today.
        offer = await personalOffer(me.id, now).catch(() => null);
      }
    } else {
      // The rule is off: nothing new is minted, but an offer already made is honoured.
      offer = await personalOffer(me.id, now).catch(() => null);
    }
    return c.json(offer);
  })

  /**
   * Make an admin code, of any type, for anybody. Answers 201 with the code as the list shows it.
   *
   * The schema has already refused a body that contradicts itself, with a 422. What is left
   * needs the database or the price list: whether the name is free, whether the target exists,
   * and whether a fixed amount leaves anything to pay.
   */
  .post("/", adminUser, validate("json", PromoCodeCreate), async (c) => {
    const admin = getUser(c);
    const data = c.req.valid("json");
    const state = stateFromCreate(data, data.code || generateCode());

    if (await codeTaken(db, state.code)) throw badRequest(DUPLICATE_CODE);
    assertFixedBelowPrice(state);
    const target = await resolveTarget(db, state.target_type, state.target_id);

    // created_at/updated_at are Python-side column defaults, not server_default, so they are
    // written from the app clock here too rather than left to NOW().
    const now = nowIso();
    let id: number;
    try {
      const [row] = await db
        .insert(promo_codes)
        .values({
          ...columnsFor(state, target),
          is_active: true,
          created_by_user_id: admin.id,
          created_at: now,
          updated_at: now,
        })
        .returning({ id: promo_codes.id });
      id = row!.id;
    } catch (err) {
      // Two admins saving the same name at once: both pass the check above, and the unique
      // index decides. The loser gets the same 400 the check would have given it.
      if (isUniqueViolation(err)) throw badRequest(DUPLICATE_CODE);
      // The target was found above but deleted before the insert: the foreign key decides, and
      // the answer is the one the lookup would have given a moment later.
      if (isForeignKeyViolation(err)) throw badRequest(TARGET_NOT_FOUND);
      throw err;
    }

    return c.json(await answerWith(id, now), 201);
  })

  /**
   * Switch an admin code on or off. With no body, or no `is_active`, the switch flips; with one,
   * it is set, so a double-click on "switch off" cannot switch the code back on.
   *
   * Allowed whatever state the code is in. Switching off is the one thing that is always safe,
   * and it is what the delete route tells an admin to do instead.
   */
  .patch("/:promo_id/toggle", adminUser, async (c) => {
    const promoId = pathInt(c, "promo_id");
    const body = await optionalJsonBody(c, PromoCodeToggle);
    const now = nowIso();

    const [hit] = await db
      .update(promo_codes)
      .set({ is_active: body?.is_active ?? sql`NOT ${promo_codes.is_active}`, updated_at: now })
      .where(and(eq(promo_codes.id, promoId), isNull(promo_codes.owner_user_id)))
      .returning({ id: promo_codes.id });
    if (!hit) throw notFound(PROMO_NOT_FOUND);

    return c.json(await answerWith(promoId, now));
  })

  /**
   * Edit an admin code. An absent key keeps what the code has; an explicit null clears it.
   *
   * The edit is merged onto the row and the merged code is checked as a whole, because the body
   * is only the part that changes: a new type with no value, a cap below the per-pupil limit, a
   * start after the end can each only be seen against the row.
   *
   * The row is locked for the length of it. Without the lock a pupil could spend the code
   * between the in-use check and the write, and pay the old price for what the code had just
   * become. With it, the checkout's own lock on the same row makes one of the two wait.
   */
  .patch("/:promo_id", adminUser, validate("json", PromoCodeUpdate), async (c) => {
    const promoId = pathInt(c, "promo_id");
    const body = c.req.valid("json");
    const now = nowIso();

    try {
      await db.transaction(
        async (tx) => {
          const [row] = await tx
            .select()
            .from(promo_codes)
            .where(and(eq(promo_codes.id, promoId), isNull(promo_codes.owner_user_id)))
            .for("update");
          if (!row) throw notFound(PROMO_NOT_FOUND);

          const current = stateOf(row);
          const next = mergeEdit(current, body);
          const targetKept = sameTarget(current, next);

          // Compared by value: the web resends its whole form, and a locked field sent back
          // unchanged is not a change.
          if ((await codeInUse(tx, row.id)) && changesIdentity(current, next)) {
            throw badRequest(LOCKED_WHEN_USED);
          }

          // An uncapped code is single-use (see `checkEligibility`), so clearing the cap is
          // setting it to one, and a code already used more often than that cannot be cleared.
          // Judged only when the cap changes: an old uncapped row whose counter predates the cap
          // must stay editable for its dates and description.
          if (next.max_uses !== current.max_uses && (next.max_uses ?? 1) < row.used_count) {
            const times = row.used_count === 1 ? "once" : `${row.used_count} times`;
            throw badRequest(
              `This code has already been used ${times}, so its total number of uses cannot be set below ${row.used_count}`,
            );
          }

          // A target that is not being changed is not re-judged. If its group was archived or
          // its pupil deleted since, the code already matches nobody, and refusing every edit
          // until the admin picks a new audience would leave them unable even to fix its dates.
          const problem = promoCodeViolations(next).find((v) => !(targetKept && v.field === "target_id"));
          if (problem) throw badRequest(problem.message);

          // Only when the price question changed: a code saved when the plans cost more should
          // not become uneditable because a price later fell below its amount.
          if (
            next.discount_type !== current.discount_type ||
            next.discount_amount_som !== current.discount_amount_som ||
            next.scope !== current.scope
          ) {
            assertFixedBelowPrice(next);
          }

          const target = targetKept
            ? targetColumnsOf(row)
            : await resolveTarget(tx, next.target_type, next.target_id);

          if (next.code !== current.code && (await codeTaken(tx, next.code, row.id))) {
            throw badRequest(DUPLICATE_CODE);
          }

          await tx
            .update(promo_codes)
            .set({ ...columnsFor(next, target), updated_at: now })
            .where(eq(promo_codes.id, row.id));
        },
        { isolationLevel: "read committed" },
      );
    } catch (err) {
      // A rename racing another admin's create of the same name: the index decides.
      if (isUniqueViolation(err)) throw badRequest(DUPLICATE_CODE);
      // A new target deleted between its lookup and the write, as on create.
      if (isForeignKeyViolation(err)) throw badRequest(TARGET_NOT_FOUND);
      throw err;
    }

    return c.json(await answerWith(promoId, now));
  })

  /**
   * Delete an admin code nobody has used. A code in use is refused with a 400 — switching it
   * off is what an admin should do instead: the orders and ledger rows that point at it are the
   * record of what pupils paid, and a delete would either take that history with it or fail on
   * the foreign key.
   */
  .delete("/:promo_id", adminUser, async (c) => {
    const promoId = pathInt(c, "promo_id");

    await db.transaction(
      async (tx) => {
        // Locked, so an order that lands while this runs either commits first and is seen by
        // the in-use check, or waits for the delete and then fails its own foreign key.
        const [row] = await tx
          .select({ id: promo_codes.id })
          .from(promo_codes)
          .where(and(eq(promo_codes.id, promoId), isNull(promo_codes.owner_user_id)))
          .for("update");
        // Existence first, so a used code that does not exist is a 404, never the 400.
        if (!row) throw notFound(PROMO_NOT_FOUND);
        if (await codeInUse(tx, promoId)) {
          // The Python's words, kept: clients show `detail` as it arrives, and a changed sentence
          // is a changed contract for no gain.
          throw badRequest("Cannot delete a used promo code — it is linked to a payment");
        }
        await tx.delete(promo_codes).where(eq(promo_codes.id, promoId));
      },
      { isolationLevel: "read committed" },
    );

    return c.body(null, 204, { "content-type": "application/json" }); // FastAPI sends the header on 204 too
  })

  /**
   * May I use this code on this plan? A pure read that reserves nothing, answered with a 200
   * either way.
   *
   * `tier` is the plan the pupil is looking at. A client that does not send one is too old to
   * price a fixed amount or to activate free days, so for it only a percentage code is valid;
   * showing it anything else would promise a discount it cannot show.
   *
   * The model does not normalise `code`; the handler does, so the comparison is against the
   * trimmed, upper-cased value. A code inserted into the table in lower case by hand can
   * therefore never be validated.
   */
  .post("/validate", activeUser, validate("json", ValidatePromoRequest), async (c) => {
    const me = getUser(c);
    const { code: raw, tier } = c.req.valid("json");
    const code = raw.trim().toUpperCase();
    const now = nowIso();

    const invalid = (message: string = INVALID_CODE): ValidatePromoResponse => ({
      valid: false,
      discount_percent: 0,
      message,
      discount_type: null,
      discount_amount_som: null,
      duration_days: null,
      scope: null,
    });

    const [row] = await db.select().from(promo_codes).where(eq(promo_codes.code, code)).limit(1);
    if (!row) return c.json(invalid());

    const type = discountTypeOf(row);
    if (!tier && type !== "percent") return c.json(invalid());
    // The free week is once per pupil for life, whichever code pays for it; the activation
    // would refuse, so the dialog does not promise it.
    if (type === "trial" && me.trial_redeemed_at) return c.json(invalid());

    // Free days are not bought on a plan, so a trial code's scope is the plan it grants rather
    // than one it has to match. `preview`: an order the pupil walked away from does not spend
    // the code, because their checkout will cancel it first.
    const verdict = await checkEligibility(db, row, me.id, {
      now,
      kind: type === "trial" ? "trial" : "discount",
      tier: type === "trial" ? null : (tier ?? null),
      preview: true,
    });
    if (!verdict.ok) {
      if (verdict.reason === "per_user") return c.json(invalid(CODE_ALREADY_USED));
      if (verdict.reason !== "scope") return c.json(invalid());
      const plan = row.scope === "premium" ? "Pro" : "Standard";
      return c.json(invalid(`This code only applies to the ${plan} plan`));
    }

    const som = row.discount_amount_tiyin === null ? null : row.discount_amount_tiyin / 100;
    const days = type === "trial" ? (row.duration_days ?? TRIAL_DURATION_DAYS) : null;
    const body: ValidatePromoResponse = {
      valid: true,
      // What an old client multiplies by: the percent, nothing for a fixed amount it cannot
      // show, and the full price for free days, as the trial codes have always stored.
      discount_percent: type === "percent" ? row.discount_percent : type === "fixed" ? 0 : 100,
      message:
        type === "percent"
          ? `${row.discount_percent}% chegirma qo'llaniladi`
          : type === "fixed"
            ? `${formatSom(som ?? 0)} UZS chegirma qo'llaniladi`
            : `100% (${days} kun Trial)`,
      discount_type: type,
      discount_amount_som: type === "fixed" ? som : null,
      duration_days: days,
      scope: row.scope as PromoScope,
    };
    return c.json(body);
  })

  /**
   * Spend a trial code: the free week a mock sitting minted for this pupil, or an admin's trial
   * code. Unlike /validate this one answers with status codes, because it is authenticated and
   * checks the caller against the code: a 400 tells an attacker nothing they could not already
   * learn by trying their own code twice.
   *
   * Payme cannot express a free week — a 100% code still bills the 1 so'm floor — so a trial is
   * granted here, directly against `subscriptions`, and never travels through checkout.
   *
   * Once per pupil, for life, whichever code pays for it. A code is minted per mock sitting
   * (uq_promo_codes_attempt), and the grant below extends whatever expiry is already on the row
   * rather than replacing it, so before `users.trial_redeemed_at` existed a pupil with thirteen
   * sittings could stack thirteen weeks — one tester's badge read "Standard · 50 days left" on a
   * seven-day trial. The cap belongs on the pupil rather than on the code: there are supposed to
   * be thirteen codes and one week.
   *
   * Open to every pupil. Whether a pupil is minted a week at all is the mock-trial rule's
   * decision, made where the code is minted; an admin's trial code is for whoever it targets.
   */
  .post("/activate-trial", activeUser, validate("json", ActivateTrialRequest), async (c) => {
    const me = getUser(c);
    const code = c.req.valid("json").code.trim().toUpperCase();
    const now = nowIso();

    // The free week is once per pupil, for life.
    //
    // This check is courtesy, not enforcement — `me` is the row auth.ts already read, so it costs
    // no query, and two taps in the same instant would both read null here. The enforcement is the
    // conditional UPDATE inside the transaction below. What this buys is the right answer in the
    // ordinary case, and it buys it *before* the subscriptions read: a pupil who has already spent
    // their week must not fall into the unlimited-access branch below and be told their code was
    // "saved for later", because there is no later.
    if (me.trial_redeemed_at) throw badRequest(TRIAL_ALREADY_REDEEMED);

    const current = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.user_id, me.id),
    });
    // Through iso(), not raw. `expires_at` is mode:'string', so Postgres hands back its own
    // spelling ("2026-09-19 23:00:00+00") while `now` is an ISO string, and compared as strings
    // those two diverge at the separator — ' ' sorts before 'T'. A subscription expiring later
    // the same day would read as already lapsed, so a PREMIUM pupil on the last day of what they
    // paid for would lose the rest of it and be put on the trial's own plan. iso() is this
    // repo's converter for exactly this; past it both sides are UTC ISO and compare correctly.
    const liveUntil =
      current && current.status === "ACTIVE" && current.plan !== "FREE"
        ? iso(current.expires_at)
        : null;
    const liveForever = current?.status === "ACTIVE" && current.plan !== "FREE" && !current.expires_at;

    // Unlimited access already: adding seven days to "no end date" would end it. Answer before
    // the claim, so the code stays unspent for an account that can actually use it later.
    if (liveForever) {
      const body: ActivateTrialResponse = {
        activated: false,
        plan: current!.plan,
        expires_at: null,
        message: "Sizda allaqachon muddatsiz to'liq kirish bor — promo kod saqlanib qoldi",
      };
      return c.json(body);
    }

    // The slot, the code and the week, all or nothing.
    //
    // READ COMMITTED is stated rather than inherited: the claim below is a conditional UPDATE, and
    // under REPEATABLE READ an UPDATE whose row a concurrent transaction has already changed
    // raises 40001 instead of re-evaluating the predicate — this route would then answer a double
    // tap with a 500. Under READ COMMITTED the loser blocks on the row, re-reads the winner's
    // committed value, finds trial_redeemed_at no longer null, matches nothing and is told so.
    //
    // Everything inside uses `tx`. A `db.` in here would run on a different pooled connection,
    // escape the rollback, and be able to deadlock against the row lock this transaction holds.
    const granted = await db.transaction(
      async (tx) => {
        // The slot first, and a conditional single-row UPDATE rather than a read-then-write: the
        // WHERE is what makes two simultaneous activations produce one week between them. Not a
        // `NOT EXISTS` subquery either — a subquery is evaluated against each transaction's own
        // snapshot, so both would pass it; only the row lock this takes serialises them.
        const [slot] = await tx
          .update(users)
          .set({ trial_redeemed_at: now, updated_at: now })
          .where(and(eq(users.id, me.id), isNull(users.trial_redeemed_at)))
          .returning({ id: users.id });
        if (!slot) throw badRequest(TRIAL_ALREADY_REDEEMED);

        // The code second, so a typo rolls the slot back with it. A rejected code must not cost a
        // pupil the week they never got.
        //
        // Locked before it is judged. An admin trial code can be shared by many pupils, and its
        // per-pupil and total counts are separate reads; under READ COMMITTED those see what
        // committed before they ran, so they have to run after the lock is held for two
        // activations of the last use to queue rather than both succeed.
        const [row] = await tx
          .select()
          .from(promo_codes)
          .where(and(eq(promo_codes.code, code), eq(promo_codes.kind, "trial")))
          .for("update");

        // Wrong code, someone else's code, already spent, past its claim deadline — one message for
        // all of them, so a pupil holding a valid code cannot be used to test other pupils' codes.
        if (!row) throw badRequest(TRIAL_REJECTED);
        if (row.owner_user_id !== null) {
          // A minted week: this pupil's own, switched on, unspent, not past its claim deadline.
          const own =
            row.owner_user_id === me.id &&
            row.is_active &&
            row.used_by_user_id === null &&
            (row.expires_at === null || Date.parse(row.expires_at) > Date.parse(now));
          if (!own) throw badRequest(TRIAL_REJECTED);
        } else {
          const verdict = await checkEligibility(tx, row, me.id, { now, kind: "trial" });
          if (!verdict.ok) throw badRequest(TRIAL_REJECTED);
        }

        // A Pro week on top of live Standard time cannot be granted honestly. There is one
        // subscription row and one plan on it, so the week would relabel every day the pupil
        // already has as Pro — a month of Standard bought at Standard's price turned into five
        // weeks of Pro for the price of a free code. Granting Standard instead would hand them
        // something the code does not say. So it waits: refused here, after every other check, so
        // the answer gives away nothing a stranger could use, and thrown, so the slot above rolls
        // back and neither the week nor the code is spent.
        if (row.scope === "premium" && liveUntil !== null && liveUntil > now && current?.plan !== "PREMIUM")
          throw badRequest(TRIAL_PRO_OVER_STANDARD);

        await recordRedemption(tx, { promoId: row.id, userId: me.id, orderId: null, now });

        const days = row.duration_days ?? TRIAL_DURATION_DAYS;

        // Extend, never overwrite. `subscriptions` is unique on user_id, so the upsert below is the
        // only row this pupil will ever have: a pupil who paid last week and then sits a mock must
        // come out of this with their paid time plus the trial, not with the trial instead of it.
        const base = liveUntil !== null && liveUntil > now ? liveUntil : now;
        const expires_at = new Date(new Date(base).getTime() + days * DAY_MS).toISOString();
        // And never a demotion. A live PREMIUM pupil keeps PREMIUM for the extra days; otherwise a
        // code an admin scoped to Pro grants Pro, and anything else grants the trial's own plan.
        const plan: "BASIC" | "PREMIUM" =
          row.scope === "premium" ||
          (liveUntil !== null && liveUntil > now && current?.plan === "PREMIUM")
            ? "PREMIUM"
            : TRIAL_PLAN;

        // The week rides on top of whatever funds the row; it does not relabel it.
        //
        // `subscriptions` is unique on user_id, so this upsert writes the very row a Payme
        // purchase or an admin grant lives in. Stamping payment_provider='trial' over 'payme'
        // would not just mislabel who paid - the trim in db/migrations.ts matches
        // `payment_provider = 'trial' AND expires_at > now() + interval '7 days'` and runs on
        // every deploy, so the next push would cut a pupil's purchased months back to a week.
        // The comment on that statement reasons it cannot touch a payer; it is wrong precisely
        // because of this line, and the column is the only thing standing between the two.
        //
        // So preserve the funder whenever live non-trial time is underneath. Nothing is lost by
        // it: the week is recorded on `users.trial_redeemed_at` and in the redemption ledger,
        // which is where the rest of this route reads it back from anyway.
        const fundedByPurchase =
          current != null && liveUntil !== null && liveUntil > now && current.payment_provider !== "trial";

        const values = {
          plan,
          status: "ACTIVE" as const,
          starts_at: current?.starts_at ?? now,
          expires_at,
          payment_provider: fundedByPurchase ? current!.payment_provider : "trial",
          payment_reference: fundedByPurchase ? current!.payment_reference : `trial:${row.id}`,
          updated_at: now,
        };
        await tx
          .insert(subscriptions)
          .values({ user_id: me.id, created_at: now, ...values })
          .onConflictDoUpdate({ target: subscriptions.user_id, set: values });

        return { days, plan, expires_at };
      },
      { isolationLevel: "read committed" },
    );

    // Read back rather than echo, for the same reason the admin grant does: what the pupil is
    // shown is what the table holds, including whatever Postgres made of the timestamp.
    const saved = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.user_id, me.id),
    });

    const body: ActivateTrialResponse = {
      activated: true,
      plan: saved?.plan ?? granted.plan,
      expires_at: iso(saved?.expires_at ?? granted.expires_at) ?? null,
      message: `${granted.days} kunlik bepul kirish faollashtirildi`,
    };
    return c.json(body);
  })

  /**
   * End a pupil's free week now, and hand them the half-price offer that follows it. Admin only.
   *
   * It exists to make the follow-up testable. The offer falls due seven days after the week is
   * claimed and there is no scheduler to bring that forward, so without this the only ways to see
   * what a pupil gets next were to wait a week or to edit `users` by hand in a database console.
   *
   * Three separate things happen and each can independently be "no", which is why the answer is a
   * report rather than a 204:
   *
   *   1. **The stamp is backdated** to one trial length ago, so the offer reads as due. This only
   *      ever moves it EARLIER. It is never cleared and never moved forward: `trial_redeemed_at`
   *      is the cap on the free week itself, so a route that could unset it would be a button
   *      that hands out second free weeks — the very bug this whole feature was built to fix. A
   *      pupil whose week is already over keeps the date they actually claimed on.
   *   2. **The subscription is expired** — but only when a trial funded it. `subscriptions` is
   *      unique on user_id, so a pupil who bought a plan and then took their free week has one
   *      row carrying both, and cutting it short here would destroy time they paid for. Their
   *      week still ends; their purchase is simply not what ends it.
   *   3. **The offer is minted** at the percent the rules name now, or the one already there is
   *      returned. Minted whether or not the rule is on: this is how an admin sees the offer
   *      before switching it on for everybody.
   *
   * Expiring means writing `expires_at` into the past and leaving `status` alone, because that is
   * exactly what a lapsed trial looks like in this database: nothing here ever flips a
   * subscription to EXPIRED — there is no scheduler — so every trial that has ever run out is an
   * ACTIVE row with a past date. Inventing a state production never produces would test nothing.
   */
  .post("/end-trial", adminUser, validate("json", EndTrialRequest), async (c) => {
    const { user_id } = c.req.valid("json");
    const now = nowIso();
    const nowMs = new Date(now).getTime();

    const pupil = await db.query.users.findFirst({ where: eq(users.id, user_id) });
    if (!pupil) throw notFound("User not found");

    const redeemedAt = iso(pupil.trial_redeemed_at);
    if (!redeemedAt) {
      throw badRequest("This account has never taken the free week, so there is no trial to end");
    }

    // Exactly one trial length ago, and never later than what is already stored.
    const backdated = new Date(nowMs - TRIAL_DURATION_DAYS * DAY_MS).toISOString();
    const stamp = new Date(redeemedAt).getTime() <= new Date(backdated).getTime() ? redeemedAt : backdated;
    if (stamp !== redeemedAt) {
      await db
        .update(users)
        .set({ trial_redeemed_at: stamp, updated_at: now })
        .where(eq(users.id, user_id));
    }

    const current = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.user_id, user_id),
    });
    // A second in the past rather than this instant: hasPremium compares `expires_at >= new
    // Date()`, so a row stamped with the present still counts as live for the rest of the
    // millisecond, and an admin who presses this and refreshes has every right to expect it gone.
    const expiredAt = new Date(nowMs - 1000).toISOString();
    const endsATrial =
      current != null &&
      current.payment_provider === "trial" &&
      current.status === "ACTIVE" &&
      (current.expires_at === null || new Date(iso(current.expires_at)!).getTime() > nowMs);

    if (endsATrial) {
      await db
        .update(subscriptions)
        .set({ expires_at: expiredAt, updated_at: now })
        // payment_provider is repeated in the WHERE and not merely checked above: between that
        // read and this write a Payme perform could have landed and relabelled the row, and this
        // statement must never be the thing that shortens a subscription somebody just paid for.
        .where(and(eq(subscriptions.user_id, user_id), eq(subscriptions.payment_provider, "trial")))
        .returning({ id: subscriptions.id });
    }

    const { post_trial_percent } = await promoRules();
    let offer: PostTrialOffer | null = null;
    try {
      offer = await issuePostTrialOffer(user_id, now, post_trial_percent);
    } catch {
      offer = await personalOffer(user_id, now).catch(() => null);
    }

    const body: EndTrialResponse = {
      user_id: pupil.id,
      email: pupil.email,
      full_name: pupil.full_name,
      trial_redeemed_at: stamp,
      subscription_ended: endsATrial,
      offer,
    };
    return c.json(body);
  })

  /**
   * One admin code with the ledger of who spent it, for the details dialog. Admin only.
   *
   * Registered last on purpose. Hono tries handlers in the order they were added, and this
   * pattern matches /stats, /trials, /rules and /my-offer too; added earlier, it would answer
   * them — with a 422 for a path that is not a number, or a 403 for a pupil asking for their
   * offer.
   */
  .get("/:promo_id", adminUser, async (c) => {
    const detail = await adminCodeDetail(pathInt(c, "promo_id"));
    if (!detail) throw notFound(PROMO_NOT_FOUND);
    return c.json(detail);
  });
