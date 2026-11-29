/**
 * The pupil's side of "why didn't you pay?" — see packages/contracts/src/unpaid.ts.
 *
 *   GET  /payments/unpaid/ask                   the one checkout to ask about now, or none
 *   POST /payments/unpaid/:order_id/feedback    the answer (or "skipped" when the card is closed)
 *
 * The ask is deliberately rare. Only the pupil's *latest* checkout is a candidate, and only when it
 * is at least half an hour old (they may still be on Payme), at most two weeks old (nobody
 * remembers why after that), not paid or refunded, not answered, and the pupil has not answered
 * about any checkout in the last week. A pupil who already holds the plan some other way — cash at
 * the centre, a group, a gift — is not asked about money they no longer owe.
 *
 * The first answer for an order wins; a repeat is accepted and ignored, so a double tap or a
 * second tab cannot overwrite it or send staff a second Telegram card.
 */
import { Hono } from "hono";
import { sql, type SQL } from "drizzle-orm";
import {
  UnpaidFeedbackRequest,
  type UnpaidAsk,
  type UnpaidStage,
} from "@sat/contracts";
import { db } from "../../db/client";
import { conflict, notFound } from "../../lib/errors";
import { pgErrorOf } from "../../lib/pgError";
import { validate } from "../../lib/validation";
import { activeUser, getUser, type AuthEnv } from "../../middleware/auth";
import { notifyUnpaidReason } from "../reports/telegram";

const NO_STORE = { "cache-control": "private, no-store, max-age=0" };

/** Before this, the pupil may still be on Payme's page. */
export const ASK_AFTER_MINUTES = 30;
/** After this, nobody remembers why. */
export const ASK_WITHIN_DAYS = 14;
/** One answer a week at most, however many checkouts they start. */
export const ASK_COOLDOWN_DAYS = 7;

/**
 * How far an unpaid order got, from its Payme fields. `o` is the payment_orders alias. Payme's
 * state is read first: an order a newer checkout replaced can still carry a Payme transaction.
 * Refunded (-2) and paid orders never reach here — callers filter them out.
 */
export function stageSql(o: string): SQL {
  const t = sql.raw(o);
  return sql`CASE
    WHEN ${t}.payme_state = 1 THEN 'card_step'
    WHEN ${t}.payme_state = -1 AND ${t}.payme_cancel_reason = 4 THEN 'timed_out'
    WHEN ${t}.payme_state = -1 THEN 'failed'
    WHEN ${t}.status = 'cancelled' THEN 'abandoned'
    ELSE 'opened'
  END`;
}

/** The table arrives with a deploy's migrations; until then there is nothing to ask or keep. */
const missingTable = (err: unknown) => pgErrorOf(err)?.code === "42P01";

/** Same bound as GET /payments/orders/:order_id: anything else is not an order of theirs. */
function orderIdParam(raw: string | undefined): number {
  if (!raw || !/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > 2147483647) throw notFound("Payment not found");
  return Number(raw);
}

/** An active paid-for plan that covers what this order would have bought. Trials do not count. */
const coveredSql = (userId: number, planCol: SQL) => sql`EXISTS (
  SELECT 1 FROM subscriptions s
   WHERE s.user_id = ${userId}
     AND s.status = 'ACTIVE'
     AND s.plan <> 'FREE'
     AND (s.expires_at IS NULL OR s.expires_at > now())
     AND COALESCE(s.payment_provider, '') <> 'trial'
     AND (s.plan = ${planCol} OR s.plan = 'PREMIUM'))`;

type AskRow = { id: number; plan: "BASIC" | "PREMIUM"; amount_tiyin: number; created_at: string | Date; stage: UnpaidStage };

export const unpaidRoutes = new Hono<AuthEnv>()
  .get("/unpaid/ask", activeUser, async (c) => {
    const me = getUser(c);
    let row: AskRow | undefined;
    try {
      [row] = (await db.execute(sql`
        WITH latest AS (
          SELECT o.* FROM payment_orders o
           WHERE o.user_id = ${me.id}
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT 1
        )
        SELECT o.id, o.plan, o.amount_tiyin, o.created_at, ${stageSql("o")} AS stage
          FROM latest o
         WHERE o.status <> 'paid'
           AND o.plan <> 'FREE'
           AND COALESCE(o.payme_state, 0) <> -2
           AND o.created_at <= now() - make_interval(mins => ${ASK_AFTER_MINUTES})
           AND o.created_at >  now() - make_interval(days => ${ASK_WITHIN_DAYS})
           AND NOT EXISTS (SELECT 1 FROM payment_order_feedback f WHERE f.order_id = o.id)
           AND NOT EXISTS (
             SELECT 1 FROM payment_order_feedback f
              WHERE f.user_id = ${me.id}
                AND f.created_at > now() - make_interval(days => ${ASK_COOLDOWN_DAYS}))
           AND NOT ${coveredSql(me.id, sql`o.plan`)}`)) as unknown as AskRow[];
    } catch (err) {
      if (!missingTable(err)) throw err;
    }
    const body: UnpaidAsk = {
      order: row
        ? {
            order_id: row.id,
            plan: row.plan === "PREMIUM" ? "premium" : "basic",
            amount_som: Math.round(Number(row.amount_tiyin) / 100),
            created_at: new Date(row.created_at).toISOString(),
            stage: row.stage,
          }
        : null,
    };
    return c.json(body, 200, NO_STORE);
  })
  .post("/unpaid/:order_id/feedback", activeUser, validate("json", UnpaidFeedbackRequest), async (c) => {
    const me = getUser(c);
    const id = orderIdParam(c.req.param("order_id"));
    const body = c.req.valid("json");

    const [order] = (await db.execute(sql`
      SELECT o.id, o.status, o.plan, o.amount_tiyin, o.discount_tiyin, ${stageSql("o")} AS stage,
             p.code AS promo_code
        FROM payment_orders o
        LEFT JOIN promo_codes p ON p.id = o.promo_code_id
       WHERE o.id = ${id} AND o.user_id = ${me.id}`)) as unknown as {
      id: number; status: string; plan: string; amount_tiyin: number; discount_tiyin: number;
      stage: UnpaidStage; promo_code: string | null;
    }[];
    if (!order) throw notFound("Payment not found");
    if (order.status === "paid") throw conflict("This checkout was paid");

    let inserted = false;
    try {
      const rows = await db.execute(sql`
        INSERT INTO payment_order_feedback (order_id, user_id, reason, note)
        VALUES (${id}, ${me.id}, ${body.reason}, ${body.note ?? null})
        ON CONFLICT (order_id) DO NOTHING
        RETURNING order_id`);
      inserted = rows.length > 0;
    } catch (err) {
      if (!missingTable(err)) throw err;
    }

    const reason = body.reason;
    if (inserted && reason !== "skipped") {
      // Fire and forget: the pupil's answer is saved; a Telegram outage must not turn it into an error.
      void (async () => {
        const [who] = (await db.execute(sql`
          SELECT u.full_name, u.email, COALESCE(NULLIF(trim(s.phone), ''), u.phone) AS phone,
                 (SELECT count(*)::int FROM payment_orders o
                   WHERE o.user_id = u.id AND o.status <> 'paid'
                     AND o.created_at > now() - make_interval(days => ${ASK_WITHIN_DAYS})) AS tries
            FROM users u
            LEFT JOIN crm_students s ON s.user_id = u.id AND s.deleted_at IS NULL
           WHERE u.id = ${me.id}
           LIMIT 1`)) as unknown as { full_name: string | null; email: string; phone: string | null; tries: number }[];
        await notifyUnpaidReason({
          full_name: who?.full_name ?? null,
          email: who?.email ?? me.email,
          phone: who?.phone ?? null,
          plan: order.plan,
          amount_som: Math.round(Number(order.amount_tiyin) / 100),
          promo_code: order.promo_code,
          stage: order.stage,
          tries: Number(who?.tries ?? 1),
          reason,
          note: body.note ?? null,
        });
      })().catch(() => console.warn("[UNPAID] Telegram notice failed; the answer is saved"));
    }
    return c.body(null, 204, NO_STORE);
  });
