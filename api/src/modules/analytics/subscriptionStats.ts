/**
 * GET /analytics/admin/subscription-stats - every place a sale is written down, none of them
 * counted twice.
 *
 *  - Payme: `payment_orders` with status 'paid', dated by Payme's perform time (when the money
 *    moved), not by `created_at` (when the pupil opened the checkout).
 *  - The panel: `manual_sales` rows with source 'admin_panel'. A panel sale writes no
 *    payment_order - its subscription carries `manual_sale:<id>` instead - so nothing here is
 *    both a Payme order and a ledger row.
 *  - The sheet: every other `manual_sales` source (the imported Google Sheet). Almost none of its
 *    rows carry a date, so they count in the totals and in `undated`, never in a month.
 *
 * "Active" counts people, not rows. A person is active when they hold a live paid subscription
 * that is not the free week, or an imported sale whose `ends_on` has not passed. A sheet row is
 * matched to an account by `user_id`, then e-mail, then primary phone (the same key the ledger's
 * duplicate check uses), and a person with both is counted once, on the subscription. Sheet rows
 * that share an e-mail or a phone share what either of them matched, one hop: a second purchase
 * typed with only the e-mail still lands on the account the first one's phone found, and an
 * expired row still lends its match to a live one. A subscription an admin granted to somebody
 * the sheet shows paying is attributed to the sheet, and one granted over a live panel sale to
 * the panel. Rows whose pupil deleted their account (`personal_data_removed_at`) stay in the
 * money and the sale counts but are nobody's access any more, so they are not active.
 *
 * Known limits, accepted:
 *  - a sale typed into both the sheet and the panel counts twice in the sales and the money;
 *  - people who share a phone or an e-mail (siblings, a parent's number) count as one;
 *  - the sharing is one hop, so rows linked only through a third row may count twice;
 *  - a deleted account takes its Payme orders, and so their money, with it;
 *  - a Payme refund rolls back only the expiry, so a refunded top-up keeps the 'payme' label
 *    until the time underneath it runs out;
 *  - the free weeks started this month are dated by `users.trial_redeemed_at`, which ending a
 *    tester's week early (POST /promo-codes/end-trial) moves back to a week before.
 *
 * The free week is counted apart and never as a payer. Months are Tashkent months, as on the
 * traffic page: a UTC month would move every sale made after 19:00 on the last day of a month
 * into the next one.
 *
 * Every raw parameter is an ISO string with an explicit cast: Drizzle replaces postgres.js's
 * timestamptz serializer with a pass-through, so a JS Date handed to a raw query is never encoded.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/client";
import { round1 } from "../../lib/numbers";
import { REPORT_TZ, reportDay } from "../../middleware/traffic";
import { ADMIN_PANEL_SOURCE } from "../manualSales/load";
import { PLAN_CODE } from "../manualSales/service";

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db.execute(q)) as unknown as T[];
}

/** Inlined, not bound: the zone is a constant, and a bound one would differ per fragment. */
const TZ = sql.raw(`'${REPORT_TZ}'`);
/** basic | premium | other, from the ledger's free-text plan name. Needs the alias `ms`. */
const LEDGER_PLAN = sql.raw(PLAN_CODE);

/** The twelve Tashkent months ending with the current one, oldest first, as "YYYY-MM". */
export function lastTwelveMonths(now: Date): string[] {
  const [year, month] = reportDay(now).split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let back = 11; back >= 0; back -= 1) {
    const index = year * 12 + (month - 1) - back;
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

type Bucket = "1m" | "2m" | "3m" | "4-6m" | "7-12m" | "12m+";

/**
 * Time left on a payer's access, in whole months as sold; `null` is unlimited. The SQL measures
 * average calendar months (30.44 days) and forgives three days before rounding up, so a month
 * sold today, which runs to the end of its last day, reads 1 and not 2. Anything under three
 * days reads 1.
 */
function bucketOf(monthsLeft: number | null): Bucket {
  if (monthsLeft === null) return "12m+";
  if (monthsLeft <= 1) return "1m";
  if (monthsLeft === 2) return "2m";
  if (monthsLeft === 3) return "3m";
  if (monthsLeft <= 6) return "4-6m";
  if (monthsLeft <= 12) return "7-12m";
  return "12m+";
}

/** Where a payer's access comes from. `sheet` covers access an admin granted to a sheet buyer. */
type PayerKind = "payme" | "panel" | "grant" | "other" | "sheet";

export async function subscriptionStats(now: Date) {
  const at = now.toISOString();
  const localNow = sql`(${at}::timestamptz AT TIME ZONE ${TZ})`;
  const monthStart = sql`(date_trunc('month', ${localNow}) AT TIME ZONE ${TZ})`;
  const nextMonthStart = sql`((date_trunc('month', ${localNow}) + interval '1 month') AT TIME ZONE ${TZ})`;
  const windowStart = sql`((date_trunc('month', ${localNow}) - interval '11 months') AT TIME ZONE ${TZ})`;
  const windowStartDay = sql`(date_trunc('month', ${localNow}) - interval '11 months')::date`;
  const nextMonthStartDay = sql`(date_trunc('month', ${localNow}) + interval '1 month')::date`;
  const today = sql`(${localNow})::date`;
  // When Payme moved the money. Orders from before perform time was stored fall back to creation.
  const paidAt = sql`(CASE WHEN po.payme_perform_time_ms > 0
                       THEN to_timestamp(po.payme_perform_time_ms / 1000.0)
                       ELSE po.created_at END)`;
  const panel = ADMIN_PANEL_SOURCE;

  const [paymeTotals, ledgerTotals, paymeMonths, ledgerMonths, trialsThisMonth, avgRows, payerRows] =
    await Promise.all([
      rows<{ sales: number; tiyin: string }>(sql`
        SELECT count(*)::int AS sales, coalesce(sum(po.amount_tiyin), 0)::text AS tiyin
          FROM payment_orders po
         WHERE po.status = 'paid'`),

      rows<{
        panel_sales: number;
        sheet_sales: number;
        panel_uzs: string;
        sheet_uzs: string;
        undated_sales: number;
        undated_uzs: string;
      }>(sql`
        SELECT (count(*) FILTER (WHERE ms.source = ${panel}))::int AS panel_sales,
               (count(*) FILTER (WHERE ms.source <> ${panel}))::int AS sheet_sales,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source = ${panel}), 0)::text AS panel_uzs,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source <> ${panel}), 0)::text AS sheet_uzs,
               (count(*) FILTER (WHERE ms.recorded_on IS NULL))::int AS undated_sales,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.recorded_on IS NULL), 0)::text AS undated_uzs
          FROM manual_sales ms`),

      rows<{ month: string; sales: number; tiyin: string }>(sql`
        SELECT to_char(${paidAt} AT TIME ZONE ${TZ}, 'YYYY-MM') AS month,
               count(*)::int AS sales,
               coalesce(sum(po.amount_tiyin), 0)::text AS tiyin
          FROM payment_orders po
         WHERE po.status = 'paid'
           AND ${paidAt} >= ${windowStart}
           AND ${paidAt} < ${nextMonthStart}
         GROUP BY 1`),

      // recorded_on is already a Tashkent date: the panel writes today-in-Tashkent into it.
      rows<{ month: string; panel_sales: number; sheet_sales: number; panel_uzs: string; sheet_uzs: string }>(sql`
        SELECT to_char(ms.recorded_on::timestamp, 'YYYY-MM') AS month,
               (count(*) FILTER (WHERE ms.source = ${panel}))::int AS panel_sales,
               (count(*) FILTER (WHERE ms.source <> ${panel}))::int AS sheet_sales,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source = ${panel}), 0)::text AS panel_uzs,
               coalesce(sum(ms.amount_uzs) FILTER (WHERE ms.source <> ${panel}), 0)::text AS sheet_uzs
          FROM manual_sales ms
         WHERE ms.recorded_on >= ${windowStartDay}
           AND ms.recorded_on < ${nextMonthStartDay}
         GROUP BY 1`),

      rows<{ started: number }>(sql`
        SELECT count(*)::int AS started
          FROM users u
         WHERE u.trial_redeemed_at >= ${monthStart}
           AND u.trial_redeemed_at < ${nextMonthStart}`),

      // Paid subscriptions of any status. The free week is seven days by construction, so leaving
      // it in measured the trial rather than how long people pay for.
      rows<{ avg: string | null }>(sql`
        SELECT avg(extract(epoch FROM (s.expires_at - s.starts_at)) / 86400.0)::text AS avg
          FROM subscriptions s
         WHERE s.plan <> 'FREE'
           AND s.payment_provider IS DISTINCT FROM 'trial'
           AND s.starts_at IS NOT NULL
           AND s.expires_at IS NOT NULL
           AND s.expires_at > s.starts_at`),

      // One row per (kind, platform?, plan, months left) over the deduplicated payers, then one
      // row counting the live free weeks of everybody who is not a payer.
      rows<{
        kind: PayerKind | "trial";
        on_platform: boolean;
        plan_code: string | null;
        months_left: number | null;
        cnt: number;
      }>(sql`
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
        )
        SELECT CASE WHEN p.kind IN ('grant', 'other') AND p.has_sheet THEN 'sheet'
                    WHEN p.kind IN ('grant', 'other') AND pl.key IS NOT NULL THEN 'panel'
                    ELSE p.kind END AS kind,
               (p.pri = 1) AS on_platform,
               p.plan_code,
               -- 2629746 s is an average calendar month, 259200 s the three days bucketOf forgives.
               CASE WHEN p.expires_at IS NULL THEN NULL::int
                    ELSE greatest(1, ceil((extract(epoch FROM (p.expires_at - ${at}::timestamptz)) - 259200)
                                          / 2629746.0)::int)
               END AS months_left,
               count(*)::int AS cnt
          FROM payers p
          LEFT JOIN panel_live pl ON pl.key = p.key
         GROUP BY 1, 2, 3, 4
        UNION ALL
        SELECT 'trial', false, NULL::text, NULL::int, count(*)::int
          FROM subscriptions s
         WHERE s.status = 'ACTIVE'
           AND s.plan <> 'FREE'
           AND (s.expires_at IS NULL OR s.expires_at > ${at}::timestamptz)
           AND s.payment_provider = 'trial'
           AND NOT EXISTS (SELECT 1 FROM payers p WHERE p.key = 'u:' || s.user_id)`),
    ]);

  // --- totals -------------------------------------------------------------------------------
  const payme = paymeTotals[0] ?? { sales: 0, tiyin: "0" };
  const ledger = ledgerTotals[0] ?? {
    panel_sales: 0,
    sheet_sales: 0,
    panel_uzs: "0",
    sheet_uzs: "0",
    undated_sales: 0,
    undated_uzs: "0",
  };
  const revenue = {
    payme: Number(payme.tiyin),
    admin_panel: Number(ledger.panel_uzs) * 100,
    sheet: Number(ledger.sheet_uzs) * 100,
  };
  const sales = {
    total: payme.sales + ledger.panel_sales + ledger.sheet_sales,
    payme: payme.sales,
    admin_panel: ledger.panel_sales,
    sheet: ledger.sheet_sales,
  };

  // --- months ---------------------------------------------------------------------------------
  const months = lastTwelveMonths(now);
  const paymeByMonth = new Map(paymeMonths.map((r) => [r.month, r]));
  const ledgerByMonth = new Map(ledgerMonths.map((r) => [r.month, r]));
  const monthlyNewPaid = months.map((month) => {
    const p = paymeByMonth.get(month);
    const l = ledgerByMonth.get(month);
    const counts = { payme: p?.sales ?? 0, admin_panel: l?.panel_sales ?? 0, sheet: l?.sheet_sales ?? 0 };
    return { month, count: counts.payme + counts.admin_panel + counts.sheet, ...counts };
  });
  const monthlyRevenue = months.map((month) => {
    const p = paymeByMonth.get(month);
    const l = ledgerByMonth.get(month);
    const sums = {
      payme: Number(p?.tiyin ?? 0),
      admin_panel: Number(l?.panel_uzs ?? 0) * 100,
      sheet: Number(l?.sheet_uzs ?? 0) * 100,
    };
    return { month, revenue_sum: sums.payme + sums.admin_panel + sums.sheet, ...sums };
  });
  const thisMonthSales = monthlyNewPaid.at(-1)?.count ?? 0;
  const thisMonthRevenue = monthlyRevenue.at(-1)?.revenue_sum ?? 0;

  // --- payers ---------------------------------------------------------------------------------
  const bySource = { payme: 0, admin_panel: 0, admin_grant: 0, other: 0, sheet: 0 };
  const planDistribution: Record<string, number> = {};
  const buckets: Record<Bucket, number> = { "1m": 0, "2m": 0, "3m": 0, "4-6m": 0, "7-12m": 0, "12m+": 0 };
  let onPlatform = 0;
  let sheetOnly = 0;
  let trials = 0;
  for (const row of payerRows) {
    if (row.kind === "trial") {
      trials += row.cnt;
      continue;
    }
    if (row.on_platform) onPlatform += row.cnt;
    else sheetOnly += row.cnt;
    const source =
      row.kind === "panel" ? "admin_panel" : row.kind === "grant" ? "admin_grant" : row.kind;
    bySource[source] += row.cnt;
    const plan = row.plan_code ?? "other";
    planDistribution[plan] = (planDistribution[plan] ?? 0) + row.cnt;
    buckets[bucketOf(row.months_left)] += row.cnt;
  }
  const activeTotal = onPlatform + sheetOnly;

  const avgRaw = avgRows[0]?.avg == null ? null : Number(avgRows[0].avg);
  const avgSubDays = avgRaw !== null && Number.isFinite(avgRaw) && avgRaw !== 0 ? round1(avgRaw) : 0.0;

  return {
    currently_paid: activeTotal,
    new_paid_this_month: thisMonthSales,
    total_revenue_sum: revenue.payme + revenue.admin_panel + revenue.sheet,
    avg_sub_days: avgSubDays,
    monthly_new_paid: monthlyNewPaid,
    monthly_revenue: monthlyRevenue,
    plan_distribution: planDistribution,
    duration_buckets: [
      { label: "1 oy", count: buckets["1m"] },
      { label: "2 oy", count: buckets["2m"] },
      { label: "3 oy", count: buckets["3m"] },
      { label: "4-6 oy", count: buckets["4-6m"] },
      { label: "7-12 oy", count: buckets["7-12m"] },
      { label: "12+ oy", count: buckets["12m+"] },
    ],
    revenue,
    sales,
    undated: { count: ledger.undated_sales, revenue_sum: Number(ledger.undated_uzs) * 100 },
    this_month: {
      sales: thisMonthSales,
      revenue_sum: thisMonthRevenue,
      trials_started: trialsThisMonth[0]?.started ?? 0,
    },
    active: {
      total: activeTotal,
      subscriptions: onPlatform,
      sheet_only: sheetOnly,
      trials,
      by_source: bySource,
    },
  };
}
