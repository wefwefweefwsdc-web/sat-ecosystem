/**
 * /api/v1/kassa - the cashier's ledger. A cashier reads it and records payments; only an admin
 * deletes one. Nothing here touches access: see service.ts.
 */
import { Hono } from "hono";
import { KassaExportQuery, KassaListQuery, KassaPaymentCreate, KassaSummaryQuery } from "@sat/contracts";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, cashierUser, getUser, type AuthEnv } from "../../middleware/auth";
import { createKassaPayment, deleteKassaPayment, exportKassaCsv, kassaSummary, listKassaPayments } from "./service";

/** Money and pupils' phones: never cached by a browser or anything in between. */
const NO_STORE = { "cache-control": "private, no-store, max-age=0" };

export const kassaRoutes = new Hono<AuthEnv>()
  .get("/summary", cashierUser, validate("query", KassaSummaryQuery), async (c) =>
    c.json(await kassaSummary(c.req.valid("query")), 200, NO_STORE),
  )
  .get("/payments/export", cashierUser, validate("query", KassaExportQuery), async (c) => {
    const { filename, body } = await exportKassaCsv(c.req.valid("query"));
    return c.body(body, 200, {
      ...NO_STORE,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
    });
  })
  .get("/payments", cashierUser, validate("query", KassaListQuery), async (c) =>
    c.json(await listKassaPayments(c.req.valid("query")), 200, NO_STORE),
  )
  .post("/payments", cashierUser, validate("json", KassaPaymentCreate), async (c) => {
    const { status, result } = await createKassaPayment(getUser(c), c.req.valid("json"));
    return c.json(result, status, NO_STORE);
  })
  .delete("/payments/:payment_id", adminUser, async (c) => {
    await deleteKassaPayment(getUser(c), pathInt(c, "payment_id"));
    return c.body(null, 204, { ...NO_STORE, "content-type": "application/json" });
  });
