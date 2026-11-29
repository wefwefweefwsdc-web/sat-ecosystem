/**
 * GET /analytics/investor/{overview,funnel,cohorts} - the numbers an investor is shown, each one
 * defined so that it survives being read literally.
 *
 *  - Students: accounts with the student role, less the team's preview and tester accounts, and
 *    less every generated school seat nobody has signed into. A seat was issued, not chosen, so
 *    the unused ones are counted apart (`seats_unused`). A deactivated pupil did sign up, and
 *    still counts.
 *  - Activity: a student is active on a Tashkent day when they finished a test, a drill, homework,
 *    a lesson or a vocabulary quiz, opened the app (a refresh token is issued at every sign-in and
 *    every refresh), or were counted on the site while signed in. DAU and MAU always describe the
 *    last 30 days, whatever the period; the growth series describes the period.
 *  - Subscribers are subscriptionStats' own count, so this page and the subscription page cannot
 *    disagree about who pays. That module counts money in tiyin; everything here is whole so'm.
 *  - MRR today prices those same payers, each by the sale behind their access spread over the
 *    months it bought. Earlier months are rebuilt from the payment records instead - Payme orders
 *    and ledger rows, the newest covering sale per person - because a subscription row remembers
 *    only its latest state.
 *  - Revenue is cash: money in the month it arrived. Sheet rows without a date are in all-time
 *    revenue and in no month, which is what keeps all-time equal to the subscription page's total.
 *
 * Known limits, accepted:
 *  - a ledger sale with no start date is assumed to have bought its amount's worth of the plan's
 *    list price in months, and `unwindowed_ledger` says how much of MRR rests on that;
 *  - the rebuilt MRR history knows nothing of refunds, nor of access granted without a sale;
 *  - a deleted account takes its activity, its scores and its Payme orders with it;
 *  - visitors are visitor-days (one per browser per day), counted only since the counter was
 *    deployed, which `visits_counting_since` states.
 *
 * The pool has five connections and subscriptionStats takes seven queries at once, so it runs
 * alone and everything else goes at most three at a time. Every raw parameter is an ISO string
 * or JSON text with an explicit cast: Drizzle hands a JS Date to a raw query unencoded, and
 * spreads an array into a parameter list, where an empty one does not parse.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  TIER_PRICES,
  type InvestorAcademicImpact,
  type InvestorCohort,
  type InvestorCohortsResponse,
  type InvestorDashboardResponse,
  type InvestorEngagement,
  type InvestorFunnel,
  type InvestorFunnelResponse,
  type InvestorGranularity,
  type InvestorGrowthPoint,
  type InvestorMrrPoint,
  type InvestorPeriod,
  type InvestorRevenuePoint,
  type InvestorScoreBin,
} from "@sat/contracts";
import { settings } from "../../config";
import { db } from "../../db/client";
import { round0, round1 } from "../../lib/numbers";
import { REPORT_TZ, reportDay } from "../../middleware/traffic";
import { ADMIN_PANEL_SOURCE } from "../manualSales/load";
import { METHOD_CODE, PLAN_CODE } from "../manualSales/service";
import { subscriptionStats } from "./subscriptionStats";

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db.execute(q)) as unknown as T[];
}

/** Inlined, not bound: the zone is a constant, and a bound one would differ per fragment. */
const TZ = sql.raw(`'${REPORT_TZ}'`);
/** basic | premium | other, from the ledger's free-text plan name. Needs the alias `ms`. */
const LEDGER_PLAN = sql.raw(PLAN_CODE);
/** payme | cash | card | bank | other, from the ledger's free-text payment method. Needs `ms`. */
const LEDGER_METHOD = sql.raw(METHOD_CODE);

const DAY_MS = 86_400_000;

// When Payme moved the money. Orders from before perform time was stored fall back to creation.
const PAID_AT = sql`(CASE WHEN po.payme_perform_time_ms > 0
                     THEN to_timestamp(po.payme_perform_time_ms / 1000.0)
                     ELSE po.created_at END)`;

/**
 * The months a ledger sale bought, in average calendar months of 30.436875 days: its own dates
 * when it has a start, otherwise its amount over the plan's monthly list price, and one month
 * when the plan's name says neither. Needs the alias `ms`.
 */
const LEDGER_MONTHS = sql`(CASE
  WHEN ms.starts_on IS NOT NULL THEN greatest(1, round((ms.ends_on - ms.starts_on + 1) / 30.436875))
  ELSE CASE ${LEDGER_PLAN}
         WHEN 'premium' THEN greatest(1, round(ms.amount_uzs / ${sql.raw(`${TIER_PRICES.premium}.0`)}))
         WHEN 'basic' THEN greatest(1, round(ms.amount_uzs / ${sql.raw(`${TIER_PRICES.basic}.0`)}))
         ELSE 1 END
  END)`;

/**
 * Whose money a ledger row is, for counting people rather than rows: the account (its own, or the
 * one its e-mail belongs to), else the e-mail, else the phone, else the row itself. Needs `ms` and
 * an `email_owner` joined as `eo`.
 */
const LEDGER_WHO = sql`(CASE
  WHEN coalesce(ms.user_id, eo.user_id) IS NOT NULL THEN 'u:' || coalesce(ms.user_id, eo.user_id)
  WHEN nullif(lower(ms.email), '') IS NOT NULL THEN 'e:' || lower(ms.email)
  WHEN nullif(ms.phone, '') IS NOT NULL
    THEN 'p:' || CASE WHEN ms.phone ~ '^998[0-9]{9}$' THEN right(ms.phone, 9) ELSE ms.phone END
  ELSE 'r:' || ms.id END)`;

/**
 * Every generated school seat's address, matched exactly, as login matches it. The NULL guard
 * matters: a single NULL makes NOT IN unknown for everybody, which would drop every student who
 * has never signed in.
 */
const ISSUED_SEATS = sql`(SELECT e.email
       FROM generated_account_batches b
       CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(b.emails) = 'array' THEN b.emails ELSE '[]'::jsonb END
       ) AS e(email)
      WHERE e.email IS NOT NULL)`;

/** A generated seat nobody has signed into: issued to a school, not chosen by a pupil. Needs `u`. */
const UNUSED_SEAT = sql`(u.last_login_at IS NULL AND u.email IN ${ISSUED_SEATS})`;

/**
 * A student, and not the team's: no preview account, no tester address. Read at call time, since
 * the tester list is configuration. Needs the alias `u`.
 */
function notTester(): SQL {
  const testers = JSON.stringify(settings.preview_emails);
  return sql`u.role = 'STUDENT'
         AND NOT coalesce(u.is_preview, false)
         AND lower(u.email) NOT IN (SELECT jsonb_array_elements_text(${testers}::jsonb))`;
}

/** `students`: every counted student, with the Tashkent day they registered. */
function studentsCte(): SQL {
  return sql`students AS (
      SELECT u.id, u.email, u.phone, u.trial_redeemed_at,
             (u.created_at AT TIME ZONE ${TZ})::date AS joined
        FROM users u
       WHERE ${notTester()}
         AND NOT ${UNUSED_SEAT}
    )`;
}

/** The instant a Tashkent day begins, so timestamps compare against whole days. */
function dayStart(ymd: string): SQL {
  return sql`(${ymd}::date::timestamp AT TIME ZONE ${TZ})`;
}

/**
 * Where a student doing something leaves a timestamp. A refresh token is issued at every sign-in
 * and every refresh, so it stands for the app being opened, whatever came next.
 */
const ACTIVITY_STAMPS: ReadonlyArray<readonly [table: string, column: string, only: string]> = [
  ["test_attempts", "completed_at", "AND x.status = 'COMPLETED'"],
  ["drill_attempts", "completed_at", ""],
  ["homework_attempts", "completed_at", ""],
  ["lesson_completions", "completed_at", ""],
  ["book_lesson_completions", "completed_at", ""],
  ["math_vocab_attempts", "completed_at", ""],
  ["refresh_tokens", "created_at", ""],
];

/**
 * Distinct (user_id, day) for every Tashkent day from `fromDay` to `toDay` on which a counted
 * student did something. The range goes into each branch, so every table is read by its own date
 * rather than unioned whole and filtered after. Needs the `students` CTE.
 */
function activity(fromDay: string, toDay: string): SQL {
  const lo = dayStart(fromDay);
  const hi = dayStart(addDays(toDay, 1));
  const stamped = ACTIVITY_STAMPS.map(([table, column, only]) => {
    const at = sql.raw(`x.${column}`);
    return sql`SELECT x.user_id, (${at} AT TIME ZONE ${TZ})::date AS day
                 FROM ${sql.raw(table)} x
                WHERE ${at} >= ${lo} AND ${at} < ${hi} ${sql.raw(only)}`;
  });
  // site_visits.day is a Tashkent day already: the traffic counter writes it that way.
  return sql`SELECT DISTINCT a.user_id, a.day
      FROM (${sql.join(stamped, sql` UNION ALL `)}
            UNION ALL
            SELECT sv.user_id, sv.day
              FROM site_visits sv
             WHERE sv.user_id IS NOT NULL
               AND NOT sv.is_bot
               AND sv.day >= ${fromDay}::date
               AND sv.day <= ${toDay}::date) a
     WHERE a.user_id IN (SELECT s.id FROM students s)`;
}

// --- calendar arithmetic ------------------------------------------------------------------------

type Span = { from: string; to: string; granularity: InvestorGranularity };

/** `ymd` moved by `days` calendar days. In UTC, because a date has no zone and UTC has no DST. */
function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** "YYYY-MM" as a count of months, so months compare and step with plain arithmetic. */
function monthIndex(ym: string): number {
  const [year, month] = ym.split("-").map(Number) as [number, number];
  return year * 12 + (month - 1);
}

function monthLabel(index: number): string {
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
}

/** Every month from the one holding `fromDay` to the one holding `toDay`, oldest first. */
function monthsOf(fromDay: string, toDay: string): string[] {
  const out: string[] = [];
  const last = monthIndex(toDay.slice(0, 7));
  for (let i = monthIndex(fromDay.slice(0, 7)); i <= last; i += 1) out.push(monthLabel(i));
  return out;
}

/** The first day of the month holding `fromDay`, and the first day after the month holding `toDay`. */
function monthBounds(fromDay: string, toDay: string): [string, string] {
  return [`${fromDay.slice(0, 7)}-01`, `${monthLabel(monthIndex(toDay.slice(0, 7)) + 1)}-01`];
}

export async function investorWindow(
  period: InvestorPeriod,
  now: Date,
): Promise<{ from: string; to: string; granularity: InvestorGranularity }> {
  const to = reportDay(now);
  if (period === "30d") return { from: addDays(to, -29), to, granularity: "day" };
  if (period === "90d") return { from: addDays(to, -89), to, granularity: "week" };
  if (period === "ytd") return { from: `${to.slice(0, 4)}-01-01`, to, granularity: "month" };
  if (period === "12m") {
    return { from: `${monthLabel(monthIndex(to.slice(0, 7)) - 11)}-01`, to, granularity: "month" };
  }
  // All time begins with whichever came first, a student or money; least() passes over the
  // NULL of whichever has none yet.
  const [first] = await rows<{ day: string | null }>(sql`
    WITH ${studentsCte()}
    SELECT least((SELECT min(s.joined) FROM students s),
                 (SELECT min((${PAID_AT} AT TIME ZONE ${TZ})::date)
                    FROM payment_orders po
                   WHERE po.status = 'paid'),
                 (SELECT min(ms.recorded_on) FROM manual_sales ms))::text AS day`);
  const day = first?.day ?? null;
  return { from: day !== null && day < to ? day : to, to, granularity: "month" };
}

// --- students and activity ----------------------------------------------------------------------

async function studentCounts(): Promise<{ students: number; unused: number }> {
  const [row] = await rows<{ students: number; unused: number }>(sql`
    SELECT (count(*) FILTER (WHERE NOT ${UNUSED_SEAT}))::int AS students,
           (count(*) FILTER (WHERE ${UNUSED_SEAT}))::int AS unused
      FROM users u
     WHERE ${notTester()}`);
  return row ?? { students: 0, unused: 0 };
}

/** The 30 days ending today: (student, day) pairs for DAU, and the students for MAU. */
async function lastThirtyDays(today: string): Promise<{ pairs: number; users: number }> {
  const [row] = await rows<{ pairs: number; users: number }>(sql`
    WITH ${studentsCte()},
    act AS (${activity(addDays(today, -29), today)})
    SELECT count(*)::int AS pairs, count(DISTINCT a.user_id)::int AS users FROM act a`);
  return row ?? { pairs: 0, users: 0 };
}

async function growthSeries(span: Span): Promise<InvestorGrowthPoint[]> {
  // day, week or month: a closed set, and exactly what Postgres calls each unit, so it is inlined.
  const unit = sql.raw(`'${span.granularity}'`);
  const step = sql.raw(`interval '1 ${span.granularity}'`);
  const points = await rows<{ date: string; new_users: number; pairs: number; days: number; mau: number }>(sql`
    WITH ${studentsCte()},
    act AS (${activity(addDays(span.from, -29), span.to)}),
    -- Each bucket cut to the window: date_trunc starts a week on its Monday, which can fall
    -- before the window does, and the current bucket ends today.
    buckets AS (
      SELECT g::date AS start,
             greatest(g::date, ${span.from}::date) AS lo,
             least((g + ${step})::date - 1, ${span.to}::date) AS hi
        FROM generate_series(date_trunc(${unit}, ${span.from}::date::timestamp),
                             ${span.to}::date::timestamp,
                             ${step}) AS g
    )
    SELECT b.start::text AS date,
           (SELECT count(*)::int FROM students s WHERE s.joined BETWEEN b.lo AND b.hi) AS new_users,
           (SELECT count(*)::int FROM act a WHERE a.day BETWEEN b.lo AND b.hi) AS pairs,
           (b.hi - b.lo + 1) AS days,
           (SELECT count(DISTINCT a.user_id)::int FROM act a WHERE a.day BETWEEN b.hi - 29 AND b.hi) AS mau
      FROM buckets b
     ORDER BY b.start`);
  return points.map((p) => ({ date: p.date, new_users: p.new_users, dau: round1(p.pairs / p.days), mau: p.mau }));
}

// --- revenue ------------------------------------------------------------------------------------

/**
 * Money received in the window. All time takes no date filter at all, so the undated sheet rows
 * are in it: exactly the totals subscriptionStats adds up, which is what lets the two pages agree.
 */
async function grossRevenue(period: InvestorPeriod, span: Span): Promise<number> {
  const all = period === "all";
  const lo = dayStart(span.from);
  const hi = dayStart(addDays(span.to, 1));
  const paid = all ? sql`` : sql`AND ${PAID_AT} >= ${lo} AND ${PAID_AT} < ${hi}`;
  const recorded = all ? sql`` : sql`WHERE ms.recorded_on BETWEEN ${span.from}::date AND ${span.to}::date`;
  const [row] = await rows<{ tiyin: string; uzs: string }>(sql`
    SELECT (SELECT coalesce(sum(po.amount_tiyin), 0)::text
              FROM payment_orders po
             WHERE po.status = 'paid' ${paid}) AS tiyin,
           (SELECT coalesce(sum(ms.amount_uzs), 0)::text FROM manual_sales ms ${recorded}) AS uzs`);
  // Rounded as the subscription page's tiyin total is read (Math.round), not half-to-even: the
  // two must agree to the so'm even on a half.
  return Math.round((Number(row?.tiyin ?? 0) + Number(row?.uzs ?? 0) * 100) / 100);
}

type Source = keyof InvestorRevenuePoint["by_source"];
type Method = keyof InvestorRevenuePoint["by_method"];
type RevenueSum = { month: string; source: Source; method: Method; som: string };

/** So'm received per month, source and method, over the whole months the window touches. */
async function revenueSums(span: Span): Promise<RevenueSum[]> {
  const [lo, hi] = monthBounds(span.from, span.to);
  const panel = ADMIN_PANEL_SOURCE;
  return rows<RevenueSum>(sql`
    SELECT to_char(${PAID_AT} AT TIME ZONE ${TZ}, 'YYYY-MM') AS month,
           'payme' AS source,
           'payme' AS method,
           (coalesce(sum(po.amount_tiyin), 0) / 100.0)::text AS som
      FROM payment_orders po
     WHERE po.status = 'paid'
       AND ${PAID_AT} >= ${dayStart(lo)}
       AND ${PAID_AT} < ${dayStart(hi)}
     GROUP BY 1
    UNION ALL
    -- recorded_on is already a Tashkent date: the panel writes today-in-Tashkent into it.
    SELECT to_char(ms.recorded_on::timestamp, 'YYYY-MM'),
           CASE WHEN ms.source = ${panel} THEN 'admin_panel' ELSE 'sheet' END,
           ${LEDGER_METHOD},
           coalesce(sum(ms.amount_uzs), 0)::text
      FROM manual_sales ms
     WHERE ms.recorded_on >= ${lo}::date
       AND ms.recorded_on < ${hi}::date
     GROUP BY 1, 2, 3`);
}

/** Distinct people who paid, per month: a Payme order is its account, a ledger row LEDGER_WHO. */
async function revenuePayers(span: Span): Promise<{ month: string; payers: number }[]> {
  const [lo, hi] = monthBounds(span.from, span.to);
  return rows<{ month: string; payers: number }>(sql`
    WITH email_owner AS (
      SELECT lower(u.email) AS email, min(u.id) AS user_id
        FROM users u
       GROUP BY 1
    )
    SELECT x.month, count(DISTINCT x.who)::int AS payers
      FROM (SELECT to_char(${PAID_AT} AT TIME ZONE ${TZ}, 'YYYY-MM') AS month, 'u:' || po.user_id AS who
              FROM payment_orders po
             WHERE po.status = 'paid'
               AND ${PAID_AT} >= ${dayStart(lo)}
               AND ${PAID_AT} < ${dayStart(hi)}
            UNION ALL
            SELECT to_char(ms.recorded_on::timestamp, 'YYYY-MM'), ${LEDGER_WHO}
              FROM manual_sales ms
              LEFT JOIN email_owner eo ON eo.email = lower(ms.email)
             WHERE ms.recorded_on >= ${lo}::date
               AND ms.recorded_on < ${hi}::date) x
     GROUP BY 1`);
}

function revenueSeries(
  months: readonly string[],
  sums: readonly RevenueSum[],
  payers: readonly { month: string; payers: number }[],
): InvestorRevenuePoint[] {
  const sumsOf = new Map<string, RevenueSum[]>();
  for (const sum of sums) sumsOf.set(sum.month, [...(sumsOf.get(sum.month) ?? []), sum]);
  const payersOf = new Map(payers.map((p) => [p.month, p.payers]));
  return months.map((month) => {
    const by_method = { payme: 0, cash: 0, card: 0, bank: 0, other: 0 };
    const by_source = { payme: 0, admin_panel: 0, sheet: 0 };
    for (const sum of sumsOf.get(month) ?? []) {
      // Payme's tiyin can leave part of a so'm; the ledger is in whole so'm already.
      const som = round0(Number(sum.som));
      by_method[sum.method] += som;
      by_source[sum.source] += som;
    }
    const revenue = by_source.payme + by_source.admin_panel + by_source.sheet;
    const paying_users = payersOf.get(month) ?? 0;
    return {
      month,
      revenue,
      paying_users,
      arpu: paying_users === 0 ? null : round0(revenue / paying_users),
      by_method,
      by_source,
    };
  });
}

// --- MRR ----------------------------------------------------------------------------------------

/**
 * MRR today: subscriptionStats' payers, each priced by the sale behind their access, spread over
 * the months it bought. A free grant is not a sale and prices nothing.
 */
async function mrrNow(now: Date): Promise<{ mrr: number; unwindowed: { count: number; sum: number } }> {
  const at = now.toISOString();
  const localNow = sql`(${at}::timestamptz AT TIME ZONE ${TZ})`;
  const today = sql`(${localNow})::date`;
  const panel = ADMIN_PANEL_SOURCE;

  // mirrors subscriptionStats.ts payers - keep in sync
  const [row] = await rows<{ monthly: string; unwindowed: number; unwindowed_uzs: string }>(sql`
        WITH email_owner AS (
          SELECT lower(u.email) AS email, min(u.id) AS user_id
            FROM users u
           GROUP BY 1
        ),
        phone_owner AS (
          SELECT k.phone_key, min(k.id) AS user_id
            FROM (SELECT d.id,
                         CASE WHEN length(d.digits) = 9
                                OR (length(d.digits) = 12 AND left(d.digits, 3) = '998')
                                OR (length(d.digits) = 10 AND left(d.digits, 1) IN ('0', '8'))
                              THEN right(d.digits, 9)
                              ELSE d.digits END AS phone_key
                    FROM (SELECT u.id, regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') AS digits
                            FROM users u) d
                   WHERE d.digits <> '') k
           GROUP BY 1
        ),
        live_paid AS (
          SELECT 'u:' || s.user_id AS key,
                 1 AS pri,
                 lower(s.plan::text) AS plan_code,
                 s.expires_at,
                 CASE WHEN s.payment_provider IN ('payme', 'multicard') THEN 'payme'
                      WHEN s.payment_reference LIKE 'manual_sale:%' THEN 'panel'
                      WHEN s.payment_reference LIKE 'admin:%' THEN 'grant'
                      ELSE 'other' END AS kind
            FROM subscriptions s
           WHERE s.status = 'ACTIVE'
             AND s.plan <> 'FREE'
             AND (s.expires_at IS NULL OR s.expires_at > ${at}::timestamptz)
             AND s.payment_provider IS DISTINCT FROM 'trial'
             -- An offline teacher's Pro comes with the role (lib/offlineTeacher.ts): nobody paid.
             AND s.payment_provider IS DISTINCT FROM 'staff'
        ),
        -- Every sheet row, expired ones too: a row whose time has run out is no longer anybody's
        -- access, but it still says whose e-mail goes with whose phone.
        sheet_rows AS (
          SELECT ms.id,
                 ms.ends_on,
                 ${LEDGER_PLAN} AS plan_code,
                 ((ms.ends_on + 1)::timestamp AT TIME ZONE ${TZ}) AS expires_at,
                 coalesce(ms.user_id, eo.user_id, po.user_id) AS owner,
                 nullif(lower(ms.email), '') AS email,
                 CASE WHEN ms.phone ~ '^998[0-9]{9}$' THEN right(ms.phone, 9)
                      ELSE nullif(ms.phone, '') END AS phone_key
            FROM manual_sales ms
            LEFT JOIN email_owner eo ON eo.email = lower(ms.email)
            LEFT JOIN phone_owner po
                   ON po.phone_key = CASE WHEN ms.phone ~ '^998[0-9]{9}$' THEN right(ms.phone, 9)
                                          ELSE ms.phone END
           WHERE ms.source <> ${panel}
             AND ms.personal_data_removed_at IS NULL
        ),
        -- A row that matched nobody borrows the account, or failing that the e-mail, of a row
        -- sharing its e-mail or phone. The guards keep rows without one from pooling as NULL;
        -- min() picks the same account the owner lookups above would.
        sheet_keyed AS (
          SELECT id, ends_on, plan_code, expires_at,
                 coalesce(owner,
                          CASE WHEN email IS NOT NULL THEN min(owner) OVER (PARTITION BY email) END,
                          CASE WHEN phone_key IS NOT NULL THEN min(owner) OVER (PARTITION BY phone_key) END
                 ) AS owner,
                 coalesce(email,
                          CASE WHEN phone_key IS NOT NULL THEN min(email) OVER (PARTITION BY phone_key) END
                 ) AS email,
                 phone_key
            FROM sheet_rows
        ),
        candidates AS (
          SELECT key, pri, plan_code, expires_at, kind FROM live_paid
          UNION ALL
          SELECT CASE WHEN owner IS NOT NULL THEN 'u:' || owner
                      WHEN email IS NOT NULL THEN 'e:' || email
                      WHEN phone_key IS NOT NULL THEN 'p:' || phone_key
                      ELSE 'r:' || id END,
                 2, plan_code, expires_at, 'sheet'
            FROM sheet_keyed
           WHERE ends_on >= ${today}
        ),
        -- Pupils with a panel sale still running. A later "Give Premium" overwrites the
        -- subscription's reference, and without this the sale would read as a grant.
        panel_live AS (
          SELECT DISTINCT 'u:' || ms.user_id AS key
            FROM manual_sales ms
           WHERE ms.source = ${panel}
             AND ms.user_id IS NOT NULL
             AND ms.ends_on >= ${today}
             AND ms.personal_data_removed_at IS NULL
        ),
        payers AS (
          SELECT DISTINCT ON (key) key, pri, plan_code, expires_at, kind,
                 bool_or(kind = 'sheet') OVER (PARTITION BY key) AS has_sheet
            FROM candidates
           ORDER BY key, pri, expires_at DESC NULLS FIRST
        ),
        -- Each payer under the kind subscriptionStats counts them as, beside the kind their own
        -- subscription says, and the account behind the key when there is one.
        counted AS (
          SELECT p.key,
                 CASE WHEN p.kind IN ('grant', 'other') AND p.has_sheet THEN 'sheet'
                      WHEN p.kind IN ('grant', 'other') AND pl.key IS NOT NULL THEN 'panel'
                      ELSE p.kind END AS kind,
                 p.kind AS own_kind,
                 CASE WHEN p.key LIKE 'u:%' THEN substring(p.key FROM 3)::int END AS user_id
            FROM payers p
            LEFT JOIN panel_live pl ON pl.key = p.key
        ),
        -- The sale behind a sheet payer: of the key's live sheet rows, the one that runs longest,
        -- then the newest. Keyed exactly as candidates keys them - keep the two in step.
        sheet_pick AS (
          SELECT DISTINCT ON (k.key) k.key, k.id
            FROM (SELECT CASE WHEN owner IS NOT NULL THEN 'u:' || owner
                              WHEN email IS NOT NULL THEN 'e:' || email
                              WHEN phone_key IS NOT NULL THEN 'p:' || phone_key
                              ELSE 'r:' || id END AS key,
                         id,
                         ends_on
                    FROM sheet_keyed
                   WHERE ends_on >= ${today}) k
           ORDER BY k.key, k.ends_on DESC, k.id DESC
        ),
        priced AS (
          SELECT pm.monthly AS payme_monthly,
                 CASE WHEN c.kind = 'sheet' THEN sp.id
                      WHEN c.kind = 'panel' AND c.own_kind = 'panel'
                        THEN substring(s.payment_reference FROM '^manual_sale:([0-9]{1,9})$')::int
                      WHEN c.kind = 'panel' THEN lp.id END AS sale_id
            FROM counted c
            LEFT JOIN subscriptions s ON s.user_id = c.user_id
            LEFT JOIN sheet_pick sp ON sp.key = c.key
            -- A Payme payer pays what their latest order cost, over the months it bought.
            LEFT JOIN LATERAL (
              SELECT po.amount_tiyin / 100.0 / greatest(1, round(po.days / 30.436875)) AS monthly
                FROM payment_orders po
               WHERE po.user_id = c.user_id
                 AND po.status = 'paid'
               ORDER BY ${PAID_AT} DESC, po.id DESC
               LIMIT 1
            ) pm ON c.kind = 'payme'
            -- A grant laid over a live panel sale has no sale of its own to point at: the panel
            -- sale that runs longest is the one being paid for.
            LEFT JOIN LATERAL (
              SELECT ms.id
                FROM manual_sales ms
               WHERE ms.source = ${panel}
                 AND ms.user_id = c.user_id
                 AND ms.ends_on >= ${today}
                 AND ms.personal_data_removed_at IS NULL
               ORDER BY ms.ends_on DESC, ms.id DESC
               LIMIT 1
            ) lp ON c.kind = 'panel' AND c.own_kind <> 'panel'
           WHERE c.kind IN ('payme', 'panel', 'sheet')
        )
        SELECT coalesce(sum(coalesce(p.payme_monthly, ms.amount_uzs / ${LEDGER_MONTHS})), 0)::text AS monthly,
               (count(*) FILTER (WHERE ms.id IS NOT NULL AND ms.starts_on IS NULL))::int AS unwindowed,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.id IS NOT NULL AND ms.starts_on IS NULL), 0)::text
                 AS unwindowed_uzs
          FROM priced p
          LEFT JOIN manual_sales ms ON ms.id = p.sale_id`);

  return {
    mrr: round0(Number(row?.monthly ?? 0)),
    unwindowed: { count: row?.unwindowed ?? 0, sum: round0(Number(row?.unwindowed_uzs ?? 0)) },
  };
}

/** One sale as the stretch of time it paid for, in epoch milliseconds, and its monthly price. */
type Coverage = { who: string; src: number; id: number; start_ms: number; end_ms: number; monthly: number };

/**
 * Every sale as the time it paid for, to rebuild MRR at any past instant. Ledger rows whose pupil
 * deleted their account are left out, as the payers leave them out; a row without an end or an
 * amount has no stretch or no price to give.
 */
async function paidCoverage(): Promise<Coverage[]> {
  const ledgerEnd = sql`(extract(epoch FROM ((ms.ends_on + 1)::timestamp AT TIME ZONE ${TZ})) * 1000)`;
  return rows<Coverage>(sql`
    WITH email_owner AS (
      SELECT lower(u.email) AS email, min(u.id) AS user_id
        FROM users u
       GROUP BY 1
    )
    SELECT 'u:' || po.user_id AS who,
           0 AS src,
           po.id,
           (extract(epoch FROM ${PAID_AT}) * 1000)::float8 AS start_ms,
           (extract(epoch FROM ${PAID_AT}) * 1000 + po.days::bigint * 86400000)::float8 AS end_ms,
           (po.amount_tiyin / 100.0 / greatest(1, round(po.days / 30.436875)))::float8 AS monthly
      FROM payment_orders po
     WHERE po.status = 'paid'
    UNION ALL
    -- A sale with no start is taken to have run its months back from its end; 2629746000 ms is
    -- the average calendar month those months are counted in.
    SELECT ${LEDGER_WHO},
           1,
           ms.id,
           coalesce(extract(epoch FROM (ms.starts_on::timestamp AT TIME ZONE ${TZ})) * 1000,
                    ${ledgerEnd} - ${LEDGER_MONTHS} * 2629746000)::float8,
           ${ledgerEnd}::float8,
           (ms.amount_uzs / ${LEDGER_MONTHS})::float8
      FROM manual_sales ms
      LEFT JOIN email_owner eo ON eo.email = lower(ms.email)
     WHERE ms.ends_on IS NOT NULL
       AND ms.amount_uzs IS NOT NULL
       AND ms.personal_data_removed_at IS NULL`);
}

/**
 * MRR at instant `t` from the payment records: per person, the newest sale whose time covers `t`,
 * at its monthly price. Newest, not all: a top-up bought before the last one ran out overlaps it,
 * and the person still pays one price a month, not two.
 */
function eventMrr(items: readonly Coverage[], t: number): number {
  const held = new Map<string, Coverage>();
  for (const item of items) {
    if (item.start_ms > t || item.end_ms <= t) continue;
    const kept = held.get(item.who);
    if (kept === undefined || newer(item, kept)) held.set(item.who, item);
  }
  let sum = 0;
  for (const item of held.values()) sum += item.monthly;
  return sum;
}

/** Later start wins. Ties go by source, then id, only so the answer does not depend on row order. */
function newer(a: Coverage, b: Coverage): boolean {
  if (a.start_ms !== b.start_ms) return a.start_ms > b.start_ms;
  if (a.src !== b.src) return a.src > b.src;
  return a.id > b.id;
}

/**
 * Where each month of the window ends (the first instant of the next Tashkent month), and the
 * moment one calendar month before `now`, with the day clamped as Postgres clamps it: 31 March
 * less a month is the end of February.
 */
async function monthEnds(span: Span, now: Date): Promise<{ ends: Map<string, number>; prev: number }> {
  const at = now.toISOString();
  const got = await rows<{ month: string; next_ms: number; prev_ms: number }>(sql`
    SELECT to_char(g, 'YYYY-MM') AS month,
           (extract(epoch FROM ((g + interval '1 month') AT TIME ZONE ${TZ})) * 1000)::float8 AS next_ms,
           (extract(epoch FROM (((${at}::timestamptz AT TIME ZONE ${TZ}) - interval '1 month') AT TIME ZONE ${TZ}))
             * 1000)::float8 AS prev_ms
      FROM generate_series(${`${span.from.slice(0, 7)}-01`}::date::timestamp,
                           ${`${span.to.slice(0, 7)}-01`}::date::timestamp,
                           interval '1 month') AS g`);
  return { ends: new Map(got.map((r) => [r.month, r.next_ms])), prev: got[0]?.prev_ms ?? 0 };
}

// --- funnel, scores, engagement -----------------------------------------------------------------

/** The window's sign-ups and how far each got, beside the visits counted in the same days. */
async function funnelOf(span: Span): Promise<{ funnel: InvestorFunnel; since: string | null }> {
  const [row] = await rows<{
    registered: number;
    mocked: number;
    trialed: number;
    paid: number;
    visitors: number;
    since: string | null;
  }>(sql`
    WITH ${studentsCte()},
    cohort AS (
      SELECT s.id, s.email, s.trial_redeemed_at,
             regexp_replace(coalesce(s.phone, ''), '[^0-9]', '', 'g') AS digits
        FROM students s
       WHERE s.joined BETWEEN ${span.from}::date AND ${span.to}::date
    ),
    -- Whoever the ledger shows paying, by each of the three things a sale row can be matched on.
    -- A phone is its last nine digits, so "+998 90 123-45-67" and "901234567" are one number.
    sale_users AS (
      SELECT DISTINCT ms.user_id FROM manual_sales ms WHERE ms.user_id IS NOT NULL
    ),
    sale_emails AS (
      SELECT DISTINCT lower(ms.email) AS email FROM manual_sales ms WHERE nullif(ms.email, '') IS NOT NULL
    ),
    sale_phones AS (
      SELECT DISTINCT right(d.digits, 9) AS phone
        FROM (SELECT regexp_replace(coalesce(ms.phone, ''), '[^0-9]', '', 'g') AS digits
                FROM manual_sales ms) d
       WHERE length(d.digits) >= 9
    ),
    stages AS (
      SELECT (EXISTS (SELECT 1
                        FROM test_attempts ta
                        JOIN tests t ON t.id = ta.test_id
                       WHERE ta.user_id = c.id
                         AND ta.status = 'COMPLETED'
                         AND t.test_type = 'FULL_TEST')
              OR EXISTS (SELECT 1
                           FROM mock_session_participants mp
                          WHERE mp.user_id = c.id
                            AND mp.status = 'submitted')) AS mocked,
             c.trial_redeemed_at IS NOT NULL AS trialed,
             (EXISTS (SELECT 1 FROM payment_orders po WHERE po.user_id = c.id AND po.status = 'paid')
              OR c.id IN (SELECT su.user_id FROM sale_users su)
              OR lower(c.email) IN (SELECT se.email FROM sale_emails se)
              OR (length(c.digits) >= 9 AND right(c.digits, 9) IN (SELECT sp.phone FROM sale_phones sp))) AS paid
        FROM cohort c
    )
    SELECT count(*)::int AS registered,
           (count(*) FILTER (WHERE mocked))::int AS mocked,
           (count(*) FILTER (WHERE trialed))::int AS trialed,
           (count(*) FILTER (WHERE paid))::int AS paid,
           (SELECT count(*)::int
              FROM site_visits sv
             WHERE NOT sv.is_bot
               AND sv.day BETWEEN ${span.from}::date AND ${span.to}::date) AS visitors,
           (SELECT min(sv.day)::text FROM site_visits sv) AS since
      FROM stages`);
  const r = row ?? { registered: 0, mocked: 0, trialed: 0, paid: 0, visitors: 0, since: null };
  return {
    funnel: {
      // Zero visits means the counter saw nothing, not that nobody came: it says so as null.
      visitors: r.visitors === 0 ? null : r.visitors,
      registered: r.registered,
      attempted_mock: r.mocked,
      activated_trial: r.trialed,
      paid_customer: r.paid,
      conversion_rate: r.registered === 0 ? null : round1((r.paid / r.registered) * 100),
    },
    since: r.since,
  };
}

/** Score growth in points, from inclusive, to exclusive. */
const SCORE_BINS: readonly Omit<InvestorScoreBin, "count">[] = [
  { from: null, to: -100, label: "< -100" },
  { from: -100, to: -50, label: "-100 to -50" },
  { from: -50, to: 0, label: "-50 to 0" },
  { from: 0, to: 50, label: "0 to 50" },
  { from: 50, to: 100, label: "50 to 100" },
  { from: 100, to: 150, label: "100 to 150" },
  { from: 150, to: 200, label: "150 to 200" },
  { from: 200, to: 250, label: "200 to 250" },
  { from: 250, to: 300, label: "250 to 300" },
  { from: 300, to: null, label: "300+" },
];

/**
 * Full-length scores, first against latest, for students whose latest falls in the window. A
 * sitting of one section or one module records its scope in `_config` and is not a full test's
 * score, so only scope 'full' (or none, from before scopes existed) counts, as on the student's
 * own dashboard.
 */
async function academicImpactOf(span: Span): Promise<InvestorAcademicImpact> {
  const bins = sql.join(
    SCORE_BINS.map((bin, i) => {
      const bounds = [bin.from === null ? "" : `gain >= ${bin.from}`, bin.to === null ? "" : `gain < ${bin.to}`];
      return sql.raw(`(count(*) FILTER (WHERE ${bounds.filter(Boolean).join(" AND ")}))::int AS b${i}`);
    }),
    sql`, `,
  );
  const [row] = await rows<
    {
      students: number;
      initial_avg: number | null;
      current_avg: number | null;
      mean_gain: number | null;
      median_gain: number | null;
    } & Record<string, number | null>
  >(sql`
    WITH ${studentsCte()},
    scored AS (
      SELECT ta.user_id, ta.total_score, ta.completed_at,
             row_number() OVER (PARTITION BY ta.user_id ORDER BY ta.completed_at, ta.id) AS nth,
             count(*) OVER (PARTITION BY ta.user_id) AS taken
        FROM test_attempts ta
        JOIN tests t ON t.id = ta.test_id
       WHERE ta.status = 'COMPLETED'
         AND t.test_type = 'FULL_TEST'
         AND coalesce(ta.domain_breakdown->'_config'->>'scope', 'full') = 'full'
         AND ta.total_score IS NOT NULL
         AND ta.completed_at IS NOT NULL
         AND ta.user_id IN (SELECT s.id FROM students s)
    ),
    gains AS (
      SELECT f.total_score AS first_score,
             l.total_score AS last_score,
             l.total_score - f.total_score AS gain
        FROM scored f
        JOIN scored l ON l.user_id = f.user_id AND l.nth = l.taken
       WHERE f.nth = 1
         AND f.taken >= 2
         AND l.completed_at >= ${dayStart(span.from)}
         AND l.completed_at < ${dayStart(addDays(span.to, 1))}
    )
    SELECT count(*)::int AS students,
           avg(first_score)::float8 AS initial_avg,
           avg(last_score)::float8 AS current_avg,
           avg(gain)::float8 AS mean_gain,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY gain))::float8 AS median_gain,
           ${bins}
      FROM gains`);
  const students = row?.students ?? 0;
  const some = (value: number | null | undefined, round: (v: number) => number) =>
    students === 0 || value === null || value === undefined ? null : round(value);
  return {
    avg_initial_score: some(row?.initial_avg, round0),
    avg_current_score: some(row?.current_avg, round0),
    mean_improvement: some(row?.mean_gain, round1),
    median_improvement: some(row?.median_gain, round1),
    students,
    score_growth_distribution: SCORE_BINS.map((bin, i) => ({ ...bin, count: row?.[`b${i}`] ?? 0 })),
  };
}

async function engagementOf(span: Span): Promise<InvestorEngagement> {
  const lo = dayStart(span.from);
  const hi = dayStart(addDays(span.to, 1));
  const finished = (table: string) => sql`(SELECT count(*)::int
              FROM ${sql.raw(table)} x
             WHERE x.completed_at >= ${lo}
               AND x.completed_at < ${hi}
               AND x.user_id IN (SELECT s.id FROM students s))`;
  const [row] = await rows<{
    completed_exams: number;
    completed_full_exams: number;
    seconds: number | null;
    drills: number;
    book_lessons: number;
    homework: number;
    vocab: number;
  }>(sql`
    WITH ${studentsCte()},
    full_exams AS (
      SELECT ta.id
        FROM test_attempts ta
        JOIN tests t ON t.id = ta.test_id
       WHERE ta.status = 'COMPLETED'
         AND t.test_type = 'FULL_TEST'
         AND coalesce(ta.domain_breakdown->'_config'->>'scope', 'full') = 'full'
         AND ta.total_score IS NOT NULL
         AND ta.completed_at >= ${lo}
         AND ta.completed_at < ${hi}
         AND ta.user_id IN (SELECT s.id FROM students s)
    )
    SELECT (SELECT count(*)::int
              FROM test_attempts ta
             WHERE ta.status = 'COMPLETED'
               AND ta.completed_at >= ${lo}
               AND ta.completed_at < ${hi}
               AND ta.user_id IN (SELECT s.id FROM students s)) AS completed_exams,
           (SELECT count(*)::int FROM full_exams) AS completed_full_exams,
           -- An exam whose modules recorded no time says nothing about how long it took, so it is
           -- left out of the average rather than counted as no minutes at all.
           (SELECT avg(per_exam.seconds)::float8
              FROM (SELECT sum(mr.time_spent_seconds) AS seconds
                      FROM full_exams fe
                      JOIN module_results mr ON mr.attempt_id = fe.id
                     GROUP BY fe.id) per_exam) AS seconds,
           ${finished("drill_attempts")} AS drills,
           ${finished("book_lesson_completions")} AS book_lessons,
           ${finished("homework_attempts")} AS homework,
           ${finished("math_vocab_attempts")} AS vocab`);
  return {
    completed_exams: row?.completed_exams ?? 0,
    completed_full_exams: row?.completed_full_exams ?? 0,
    avg_full_exam_minutes: row?.seconds == null ? null : round1(row.seconds / 60),
    drills: row?.drills ?? 0,
    book_lessons: row?.book_lessons ?? 0,
    homework: row?.homework ?? 0,
    vocab: row?.vocab ?? 0,
  };
}

// --- the three answers --------------------------------------------------------------------------

export async function investorOverview(period: InvestorPeriod, now: Date): Promise<InvestorDashboardResponse> {
  const span = await investorWindow(period, now);
  const months = monthsOf(span.from, span.to);
  // Seven queries at once of its own, so nothing else of ours holds a connection while it runs.
  const stats = await subscriptionStats(now);

  const [counts, recent, growth_series] = await Promise.all([
    studentCounts(),
    lastThirtyDays(span.to),
    growthSeries(span),
  ]);
  const [gross_revenue, sums, payers] = await Promise.all([
    grossRevenue(period, span),
    revenueSums(span),
    revenuePayers(span),
  ]);
  const [live, coverage, calendar] = await Promise.all([mrrNow(now), paidCoverage(), monthEnds(span, now)]);
  const [signups, academic_impact, engagement] = await Promise.all([
    funnelOf(span),
    academicImpactOf(span),
    engagementOf(span),
  ]);

  const bySource = stats.active.by_source;
  const active_subscribers = bySource.payme + bySource.admin_panel + bySource.sheet;
  const mrr = live.mrr;
  const mrr_series: InvestorMrrPoint[] = months.map((month, i) => ({
    month,
    // The current month has not ended: its point is today's MRR.
    mrr: i === months.length - 1 ? mrr : round0(eventMrr(coverage, (calendar.ends.get(month) ?? 0) - 1)),
  }));
  const base = eventMrr(coverage, calendar.prev);
  const dau = round1(recent.pairs / 30);

  return {
    period,
    granularity: span.granularity,
    from: span.from,
    to: span.to,
    generated_at: now.toISOString(),
    currency: "UZS",
    summary: {
      total_users: counts.students,
      seats_unused: counts.unused,
      active_subscribers,
      paying_user_pct: counts.students === 0 ? null : round1((active_subscribers / counts.students) * 100),
      mrr,
      arr: mrr * 12,
      // Both ends rebuilt the same way, so the change is not an artefact of two methods.
      mrr_mom_pct: base > 0 ? round1(((eventMrr(coverage, now.getTime()) - base) / base) * 100) : null,
      gross_revenue,
      dau,
      mau: recent.users,
      // From the DAU as shown, so the card's three numbers divide as printed.
      stickiness_pct: recent.users === 0 ? null : round1((dau / recent.users) * 100),
      avg_score_improvement: academic_impact.mean_improvement,
      median_score_improvement: academic_impact.median_improvement,
      score_sample: academic_impact.students,
    },
    growth_series,
    revenue_series: revenueSeries(months, sums, payers),
    mrr_series,
    funnel: signups.funnel,
    academic_impact,
    engagement,
    disclosures: {
      undated_revenue: { count: stats.undated.count, sum: round0(stats.undated.revenue_sum / 100) },
      unwindowed_ledger: live.unwindowed,
      free_grants: bySource.admin_grant + bySource.other,
      visits_counting_since: signups.since,
    },
  };
}

export async function investorFunnel(period: InvestorPeriod, now: Date): Promise<InvestorFunnelResponse> {
  const span = await investorWindow(period, now);
  const { funnel } = await funnelOf(span);
  return { period, from: span.from, to: span.to, generated_at: now.toISOString(), ...funnel };
}

/**
 * Signup months that overlap the window, the latest twelve, each a whole calendar month. A cohort
 * month is active when a member was active (as in DAU) on any day of it.
 */
export async function investorCohorts(period: InvestorPeriod, now: Date): Promise<InvestorCohortsResponse> {
  const span = await investorWindow(period, now);
  const months = monthsOf(span.from, span.to).slice(-12);
  const [lo, hi] = monthBounds(`${months[0] ?? span.to.slice(0, 7)}-01`, span.to);
  const got = await rows<{ month: string; active_month: string | null; n: number }>(sql`
    WITH ${studentsCte()},
    cohort AS (
      SELECT s.id, to_char(s.joined::timestamp, 'YYYY-MM') AS month
        FROM students s
       WHERE s.joined >= ${lo}::date
         AND s.joined < ${hi}::date
    ),
    act AS (${activity(lo, span.to)})
    SELECT c.month, NULL::text AS active_month, count(*)::int AS n
      FROM cohort c
     GROUP BY c.month
    UNION ALL
    SELECT c.month, to_char(a.day::timestamp, 'YYYY-MM'), count(DISTINCT c.id)::int
      FROM cohort c
      JOIN act a ON a.user_id = c.id
     GROUP BY 1, 2`);

  const size = new Map<string, number>();
  const active = new Map<string, number>();
  for (const r of got) {
    if (r.active_month === null) size.set(r.month, r.n);
    else active.set(`${r.month} ${r.active_month}`, r.n);
  }
  const current = monthIndex(span.to.slice(0, 7));
  const cohorts: InvestorCohort[] = months.map((month) => {
    const n = size.get(month) ?? 0;
    const start = monthIndex(month);
    const retention = Array.from({ length: 12 }, (_, k) =>
      n === 0 || start + k > current
        ? null
        : round1(((active.get(`${month} ${monthLabel(start + k)}`) ?? 0) / n) * 100),
    );
    return { month, size: n, retention };
  });
  return { period, generated_at: now.toISOString(), cohorts };
}
