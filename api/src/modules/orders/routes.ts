import { telegramWebhookSecret, validWebhookSecret } from "../../lib/telegramSecurity";
import { sql } from "drizzle-orm";
import { db } from "../../db/client";
import { handleReportUpdate, notifyOrder } from "../reports/telegram";
import { ApiError, forbidden } from "../../lib/errors";
/** Persist website orders, then tell the staff bot's group. Reports share its authenticated webhook. */
import { Hono } from "hono";
import { BOOK_CATALOG, BookOrderRequest, type BookOrderLine, type BookOrderResult } from "@sat/contracts";
import { validate } from "../../lib/validation";
import { type AuthEnv } from "../../middleware/auth";

export const ordersRoutes = new Hono<AuthEnv>();

/**
 * What is stored for an order. A cart is priced from the catalogue (the client sends ids and
 * counts, never prices) and `book_title` is rewritten from it, so the Telegram card of an older
 * deploy, or any reader that only knows `book_title`, still names every book. Without a cart
 * the payload is stored as it came: the single-book modal, the hero enquiry and the ad lead.
 */
export function storedOrder(payload: BookOrderRequest): Record<string, unknown> {
  const stored: Record<string, unknown> = { ...payload };
  delete stored.items;
  if (!payload.items?.length) return stored;
  const items: BookOrderLine[] = payload.items.map(({ book_id, qty }) => ({ book_id, qty, ...BOOK_CATALOG[book_id] }));
  stored.items = items;
  stored.total_uzs = items.reduce((n, l) => n + l.qty * l.price_uzs, 0);
  stored.book_title = items.map((l) => (l.qty > 1 ? `${l.title} ×${l.qty}` : l.title)).join("; ");
  return stored;
}

/**
 * POST /orders/book — public; an Authorization header, if one is sent, is never parsed.
 *
 * The order is saved first and answered at once. The group card (TELEGRAM_BOT_TOKEN into
 * TELEGRAM_ORDER_CHAT_ID) is posted after the response, so the visitor never waits on
 * Telegram; with either variable unset nothing is sent and the answer is the same 200.
 */
ordersRoutes.post("/book", validate("json", BookOrderRequest), async (c) => {
  const payload = storedOrder(c.req.valid("json"));
  let id: number;
  try {
    const [row] = await db.execute(sql`INSERT INTO website_orders (payload) VALUES (${JSON.stringify(payload)}::jsonb) RETURNING id`);
    id = Number(row?.id);
  } catch {
    throw new ApiError(503, "Your order was not saved. Please try again.");
  }
  if (Number.isSafeInteger(id)) void notifyOrder(id, payload).catch(() => {});
  const body: BookOrderResult = { ok: true };
  return c.json(body);
});

/**
 * The staff bot's webhook. Telegram is answered before the update is processed: a slow
 * database or Telegram call never makes it retry, and button presses are answered by the
 * handler itself, with a toast, as the first thing it sends.
 */
ordersRoutes.post("/webhook", async (c) => {
  if (!validWebhookSecret(c.req.header("X-Telegram-Bot-Api-Secret-Token"), telegramWebhookSecret("order")))
    throw forbidden("Invalid webhook secret");
  let update: unknown;
  try { update = await c.req.json(); } catch { return c.json({ ok: true }); }
  void handleReportUpdate(update);
  return c.json({ ok: true });
});
