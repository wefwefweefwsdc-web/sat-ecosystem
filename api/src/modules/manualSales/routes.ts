/**
 * `/orders/manual` - sales an admin records by hand, and the ledger they sit in.
 *
 * Mounted at `/orders` beside the public `POST /orders/book` router, so every route here carries
 * `adminUser` itself: a router-wide `.use` would close the book-order form to the public too.
 *
 * Every answer that can carry a pupil's login, and the ledger with its names and numbers, goes
 * out no-store.
 */
import { Hono } from "hono";
import { ManualSaleCreate, ManualSaleListQuery } from "@sat/contracts";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { createManualSale, listManualSales, resetManualSalePassword } from "./service";

const NO_STORE = { "cache-control": "private, no-store, max-age=0" };

export const manualSalesRoutes = new Hono<AuthEnv>()
  .get("/manual", adminUser, validate("query", ManualSaleListQuery), async (c) => {
    return c.json(await listManualSales(c.req.valid("query")), 200, NO_STORE);
  })
  .post("/manual", adminUser, validate("json", ManualSaleCreate), async (c) => {
    const { status, result } = await createManualSale(getUser(c), c.req.valid("json"));
    return c.json(result, status, NO_STORE);
  })
  .post("/manual/:sale_id/reset-password", adminUser, async (c) => {
    const credentials = await resetManualSalePassword(pathInt(c, "sale_id"));
    return c.json(credentials, 200, NO_STORE);
  });
