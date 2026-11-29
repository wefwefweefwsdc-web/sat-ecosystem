/**
 * `GET /crm/unpaid` — the Kassa's "To'lamaganlar" page: who started a checkout in the window and
 * has not paid since, how far they got on Payme, and what they said stopped them.
 *
 * Counted per pupil, not per order: a pupil who pressed "Get Standard" four times is one pupil who
 * did not pay, with `tries: 4`. A pupil who paid at any point on or after their first checkout in
 * the window counts as paid, whichever plan it was. Refunds are left out entirely, and so are
 * landing-page guests (no account, nobody to ask) and staff accounts testing the checkout.
 *
 * Who sees whom follows the CRM card: the bosses and the cashier see everybody; a manager sees
 * their own pupils and the ones nobody has taken yet, pupils without a card included.
 */
import { Hono } from "hono";
import { sql, type SQL } from "drizzle-orm";
import {
  CRM_UNPAID_MAX_DAYS,
  CrmUnpaidQuery,
  UNPAID_STAGES,
  type CrmUnpaidReport,
  type CrmUnpaidRow,
  type UnpaidAnswer,
  type UnpaidStage,
} from "@sat/contracts";
import { db } from "../../db/client";
import { badRequest } from "../../lib/errors";
import { pgErrorOf } from "../../lib/pgError";
import { validate } from "../../lib/validation";
import { crmUser, getUser, type AuthEnv } from "../../middleware/auth";
import { stageSql } from "../payments/unpaid";

const NO_STORE = { "cache-control": "private, no-store, max-age=0" };
const SEES_ALL = new Set(["ADMIN", "HEAD_MANAGER", "CASHIER"]);
const DAY_MS = 86_400_000;

/** Tashkent is UTC+5 all year. */
const tashkentToday = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
const apiPlan = (p: unknown) => (p === "PREMIUM" ? "premium" : p === "BASIC" ? "basic" : null);

type Raw = {
  user_id: number; tries: number; paid_tries: number; paid: boolean;
  full_name: string | null; email: string; phone: string | null;
  crm_student_id: number | null; manager_name: string | null;
  plan: string; amount_tiyin: number; discount_tiyin: number; promo_code: string | null;
  stage: UnpaidStage; last_try_at: string;
  reason: string | null; note: string | null; answered_at: string | null;
  current_plan: string | null; current_plan_until: string | null; current_plan_source: string | null;
};

function reportSql(from: string, to: string, scope: SQL, withFeedback: boolean): SQL {
  // Without the table (a deploy whose migrations have not run yet) every pupil reads "not asked".
  const feedback = withFeedback
    ? sql`SELECT DISTINCT ON (f.user_id) f.user_id, f.reason, f.note, f.created_at
            FROM payment_order_feedback f
            JOIN payment_orders o ON o.id = f.order_id
            JOIN per_user p ON p.user_id = f.user_id
           WHERE o.created_at >= p.first_at
           ORDER BY f.user_id, f.created_at DESC`
    : sql`SELECT NULL::int AS user_id, NULL::varchar AS reason, NULL::text AS note,
                 NULL::timestamptz AS created_at WHERE false`;
  return sql`
    WITH win AS (
      SELECT o.* FROM payment_orders o
        JOIN users u ON u.id = o.user_id AND u.role = 'STUDENT'
       WHERE o.plan <> 'FREE'
         AND COALESCE(o.payme_state, 0) <> -2
         AND o.created_at >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
         AND o.created_at <  ((${to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
    ),
    per_user AS (
      SELECT user_id, count(*)::int AS tries,
             (count(*) FILTER (WHERE status = 'paid'))::int AS paid_tries,
             min(created_at) AS first_at
        FROM win GROUP BY user_id
    ),
    last_try AS (
      SELECT DISTINCT ON (w.user_id) w.user_id, w.plan, w.amount_tiyin, w.discount_tiyin,
             w.promo_code_id, w.created_at, ${stageSql("w")} AS stage
        FROM win w
       ORDER BY w.user_id, w.created_at DESC, w.id DESC
    ),
    fb AS (${feedback})
    SELECT p.user_id, p.tries, p.paid_tries,
           EXISTS (SELECT 1 FROM payment_orders po
                    WHERE po.user_id = p.user_id AND po.status = 'paid' AND po.created_at >= p.first_at) AS paid,
           u.full_name, u.email,
           COALESCE(NULLIF(trim(s.phone), ''), u.phone) AS phone,
           s.id AS crm_student_id,
           COALESCE(NULLIF(trim(m.full_name), ''), m.email) AS manager_name,
           l.plan, l.amount_tiyin, l.discount_tiyin, pc.code AS promo_code, l.stage,
           l.created_at AS last_try_at,
           fb.reason, fb.note, fb.created_at AS answered_at,
           sub.plan AS current_plan, sub.expires_at AS current_plan_until,
           sub.payment_provider AS current_plan_source
      FROM per_user p
      JOIN users u ON u.id = p.user_id
      JOIN last_try l ON l.user_id = p.user_id
      LEFT JOIN crm_students s ON s.user_id = p.user_id AND s.deleted_at IS NULL
      LEFT JOIN users m ON m.id = s.manager_id
      LEFT JOIN promo_codes pc ON pc.id = l.promo_code_id
      LEFT JOIN fb ON fb.user_id = p.user_id
      LEFT JOIN subscriptions sub ON sub.user_id = p.user_id AND sub.status = 'ACTIVE'
            AND sub.plan <> 'FREE' AND (sub.expires_at IS NULL OR sub.expires_at > now())
     WHERE ${scope}
     ORDER BY l.created_at DESC, p.user_id DESC`;
}

const ANSWERS: readonly (UnpaidAnswer | "none")[] = [
  "too_expensive", "no_card", "payment_failed", "pay_cash", "just_looking", "other", "skipped", "none",
];

export const crmUnpaidRoutes = new Hono<AuthEnv>().get(
  "/unpaid",
  crmUser,
  validate("query", CrmUnpaidQuery),
  async (c) => {
    const me = getUser(c);
    const q = c.req.valid("query");
    const to = q.to ?? tashkentToday();
    const from = q.from ?? addDays(to, -6);
    if (from > to) throw badRequest("Boshlanish sanasi tugash sanasidan keyin bo'lmaydi");
    if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > CRM_UNPAID_MAX_DAYS) {
      throw badRequest(`Bir so'rovda ${CRM_UNPAID_MAX_DAYS} kundan ko'p bo'lmaydi`);
    }

    const scope = SEES_ALL.has(me.role) ? sql`true` : sql`(s.manager_id IS NULL OR s.manager_id = ${me.id})`;
    let raw: Raw[];
    try {
      raw = (await db.execute(reportSql(from, to, scope, true))) as unknown as Raw[];
    } catch (err) {
      if (pgErrorOf(err)?.code !== "42P01") throw err;
      raw = (await db.execute(reportSql(from, to, scope, false))) as unknown as Raw[];
    }

    const by_reason = Object.fromEntries(ANSWERS.map((a) => [a, 0])) as CrmUnpaidReport["by_reason"];
    const by_stage = Object.fromEntries(UNPAID_STAGES.map((s) => [s, 0])) as CrmUnpaidReport["by_stage"];
    const rows: CrmUnpaidRow[] = [];
    let checkouts = 0;
    let paidCheckouts = 0;
    let paid = 0;
    for (const r of raw) {
      checkouts += Number(r.tries);
      paidCheckouts += Number(r.paid_tries);
      if (r.paid) {
        paid += 1;
        continue;
      }
      const reason = (ANSWERS as readonly string[]).includes(r.reason ?? "") ? (r.reason as UnpaidAnswer) : null;
      by_reason[reason ?? "none"] += 1;
      by_stage[r.stage] += 1;
      rows.push({
        user_id: r.user_id,
        crm_student_id: r.crm_student_id,
        full_name: r.full_name?.trim() || r.email,
        email: r.email,
        phone: r.phone,
        manager_name: r.manager_name,
        plan: apiPlan(r.plan) ?? "basic",
        amount_som: Math.round(Number(r.amount_tiyin) / 100),
        discount_som: Math.round(Number(r.discount_tiyin) / 100),
        promo_code: r.promo_code,
        stage: r.stage,
        last_try_at: iso(r.last_try_at)!,
        tries: Number(r.tries),
        reason,
        note: reason ? r.note : null,
        answered_at: reason ? iso(r.answered_at) : null,
        current_plan: apiPlan(r.current_plan),
        current_plan_until: iso(r.current_plan_until),
        current_plan_source: r.current_plan_source,
      });
    }

    const body: CrmUnpaidReport = {
      from,
      to,
      started: raw.length,
      paid,
      didnt_pay: rows.length,
      checkouts,
      paid_checkouts: paidCheckouts,
      by_reason,
      by_stage,
      rows,
    };
    return c.json(body, 200, NO_STORE);
  },
);
