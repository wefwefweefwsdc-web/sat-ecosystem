import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CrmPurchaseCreate } from "@sat/contracts";
import { db } from "../../db/client";
import { crmUser, getUser, type AuthEnv } from "../../middleware/auth";
import { pathInt, validate } from "../../lib/validation";
import { conflict, forbidden, notFound } from "../../lib/errors";
import { createPurchase } from "../crm/service";
const NO_STORE = { "cache-control": "private, no-store" };

/** Books a cart order asked for, all titles together; 0 for anything without a cart. */
export function orderCopies(payload: unknown): number {
  let p: unknown = payload;
  try { if (typeof p === "string") p = JSON.parse(p); } catch { return 0; }
  const items = (p as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return 0;
  return items.reduce<number>((n, it) => {
    const q = Number((it as { qty?: unknown } | null)?.qty);
    return Number.isInteger(q) && q > 0 && q <= 999 ? n + q : n;
  }, 0);
}
const canSeeAll = (role: string) =>
  ["ADMIN", "HEAD_MANAGER", "CASHIER"].includes(role);
export const orderInboxRoutes = new Hono<AuthEnv>()
  .get("/inbox", crmUser, async (c) => {
    const me = getUser(c);
    const scope = canSeeAll(me.role)
      ? sql``
      : sql`AND (o.manager_id IS NULL OR o.manager_id = ${me.id})`;
    // The sale an order became is shown on its card: the pupil it went to, and the product and
    // amount when this viewer may see that pupil's money (the same rule as the pupil card).
    const money = canSeeAll(me.role)
      ? sql`true`
      : sql`(s.manager_id IS NULL OR s.manager_id = ${me.id})`;
    const rows = await db.execute(sql`SELECT o.id, o.payload, o.status, o.manager_id, o.crm_student_id,
        o.purchase_request_id,
        to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
        to_char(o.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at,
        COALESCE(NULLIF(trim(u.full_name), ''), u.email) AS manager_name,
        s.full_name AS student_name,
        CASE WHEN ${money} THEN l.product_name END AS sale_product,
        CASE WHEN ${money} THEN l.amount_uzs::text END AS sale_amount
      FROM website_orders o
      LEFT JOIN users u ON u.id = o.manager_id
      LEFT JOIN crm_students s ON s.id = o.crm_student_id AND s.deleted_at IS NULL
      LEFT JOIN crm_ledger l ON l.request_id = o.purchase_request_id AND l.kind = 'purchase' AND l.deleted_at IS NULL
      WHERE true ${scope} ORDER BY o.created_at DESC, o.id DESC LIMIT 200`);
    return c.json(rows, 200, NO_STORE);
  })
  .patch(
    "/inbox/:id",
    crmUser,
    validate(
      "json",
      z.object({ status: z.enum(["in_process", "accepted", "rejected"]) }),
    ),
    async (c) => {
      const me = getUser(c);
      const id = pathInt(c, "id");
      await db.transaction(async (tx) => {
        const [order] = await tx.execute(
          sql`SELECT * FROM website_orders WHERE id = ${id} FOR UPDATE`,
        );
        if (!order) throw notFound("Order not found");
        if (
          !canSeeAll(me.role) &&
          order.manager_id &&
          order.manager_id !== me.id
        )
          throw forbidden("Assigned to another manager");
        if (order.status === "sold" || order.purchase_request_id)
          throw conflict("A sale has already started for this order");
        await tx.execute(
          sql`UPDATE website_orders SET status = ${c.req.valid("json").status}, manager_id = ${me.id}, updated_at = now() WHERE id = ${id}`,
        );
      });
      return c.json({ ok: true }, 200, NO_STORE);
    },
  )
  .post(
    "/inbox/:id/sell",
    crmUser,
    validate(
      "json",
      z.object({
        student_id: z.number().int().positive(),
        purchase: CrmPurchaseCreate,
      }),
    ),
    async (c) => {
      const me = getUser(c);
      const id = pathInt(c, "id");
      const body = c.req.valid("json");
      // Reserve an idempotency key before touching money. A failed response is safe to retry.
      let copies = 0;
      await db.transaction(async (tx) => {
        const [order] = await tx.execute(
          sql`SELECT * FROM website_orders WHERE id = ${id} FOR UPDATE`,
        );
        if (!order) throw notFound("Order not found");
        if (
          !canSeeAll(me.role) &&
          order.manager_id &&
          order.manager_id !== me.id
        )
          throw forbidden("Assigned to another manager");
        copies = orderCopies(order.payload);
        if (
          order.purchase_request_id &&
          (order.purchase_request_id !== body.purchase.request_id ||
            order.crm_student_id !== body.student_id)
        )
          throw conflict(
            "Retry the original sale; a purchase is already attached",
          );
        const [student] = await tx.execute(
          sql`SELECT manager_id FROM crm_students WHERE id = ${body.student_id} AND deleted_at IS NULL FOR UPDATE`,
        );
        if (!student) throw notFound("Student not found");
        if (
          !canSeeAll(me.role) &&
          student.manager_id &&
          student.manager_id !== me.id
        )
          throw forbidden("Student belongs to another manager");
        const prior = await tx.execute(
          sql`SELECT student_id, product_id, kind FROM crm_ledger WHERE request_id = ${body.purchase.request_id}::uuid`,
        );
        if (
          prior.some(
            (r) =>
              r.student_id !== body.student_id ||
              r.product_id !== body.purchase.product_id ||
              r.kind !== "purchase",
          )
        )
          throw conflict("Request key belongs to a different operation");
        await tx.execute(sql`UPDATE website_orders SET manager_id = ${me.id}, crm_student_id = ${body.student_id},
      purchase_request_id = ${body.purchase.request_id}, updated_at = now() WHERE id = ${id}`);
      });
      const result = await createPurchase(me, body.student_id, body.purchase, { copies });
      await db.execute(
        sql`UPDATE website_orders SET status = 'sold', updated_at = now() WHERE id = ${id}`,
      );
      return c.json(result.result, result.status, NO_STORE);
    },
  );
