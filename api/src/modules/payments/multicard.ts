/**
 * Rahmat — АО Multicard Payment online acquiring. The second way to pay, for the pupils who
 * have no Payme: one hosted checkout (app.rhmt.uz) that takes Uzcard, Humo, Visa/Mastercard,
 * and the Click, Uzum, Payme, Alif, Anor… wallets. API: docs.multicard.uz.
 *
 * The flow, and how it maps onto what Payme already does:
 *
 *   1. `POST /payments/multicard/create` places the same `payment_orders` row `/create` does
 *      (promo code and all), then asks Multicard for an invoice and sends the pupil to its
 *      `checkout_url`. The invoice is remembered in `multicard_invoices`.
 *   2. Multicard POSTs a **success callback** to `/payments/multicard/callback` once the money
 *      is taken, signed `md5(store_id + invoice_id + amount + secret)`. We must answer
 *      `{"success": true}` with a 200 for the payment to stand; `{"success": false}` makes
 *      Multicard cancel it and give the payer their money back, showing them `message`. That is
 *      our refusal for an order that is no longer payable — cancelled by the promo sweep, or
 *      already paid some other way. A timeout or a 500 *holds* the money and the callback is
 *      sent again, which is the right outcome for a database hiccup, so an unexpected error is
 *      left to throw rather than turned into a refund.
 *   3. Multicard can also send **status webhooks**. Only `revert` (a refund made in the
 *      merchant cabinet) changes anything here: it takes the month back exactly as Payme's
 *      CancelTransaction does.
 *
 * Locks are taken order → invoice → subscription → promo code, consistent with Payme's
 * Perform/Cancel (order → subscription → promo code) and the checkout sweep.
 *
 * The bearer token from `POST /auth` lives 24 hours and is cached in the process.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import { releaseForOrder } from "../promoCodes/redemptions";

const { multicard_invoices, payment_orders, subscriptions } = schema;

type Order = typeof payment_orders.$inferSelect;

export const MULTICARD_PROVIDER = "multicard";

const DAY_MS = 86_400_000;
const PENDING = "pending";
const PAID = "paid";
const CANCELLED = "cancelled";

/**
 * How long the checkout link stays payable. Under the half hour after which the promo sweep
 * may hand an abandoned order's code to somebody else, so an invoice can never be paid for an
 * order the sweep has already cancelled — unless the pupil started a new checkout themselves.
 */
export const INVOICE_TTL_SECONDS = 25 * 60;

/** The merchant identity and the receipt codes are all present. Anything less hides the button. */
export function multicardReady(): boolean {
  return Boolean(
    settings.multicard_application_id &&
      settings.multicard_secret &&
      settings.multicard_store_id &&
      settings.multicard_mxik &&
      settings.multicard_package_code,
  );
}

function apiBase(): string {
  return settings.multicard_test_mode ? "https://dev-mesh.multicard.uz" : "https://mesh.multicard.uz";
}

/** Our own public address, for the callback and the "back to the site" buttons. */
function siteBase(): string {
  return settings.frontend_url.replace(/\/+$/, "");
}

export class MulticardError extends Error {}

// ─── Token ────────────────────────────────────────────────────────────────────

let cached: { token: string; refreshAt: number } | null = null;
let inflight: Promise<string> | null = null;

/** For tests: forget the cached token. */
export function resetMulticardToken(): void {
  cached = null;
  inflight = null;
}

/** "2026-11-24 15:30:00", Tashkent time (GMT+5), as the auth answer spells its expiry. */
function parseExpiry(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const ms = Date.parse(`${raw.trim().replace(" ", "T")}+05:00`);
  return Number.isFinite(ms) ? ms : null;
}

async function fetchToken(): Promise<string> {
  const res = await fetch(`${apiBase()}/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      application_id: settings.multicard_application_id,
      secret: settings.multicard_secret,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  // The documented answer is `{token, role, expiry}`; the rest of the API wraps in `data`.
  const data = (body?.["data"] as Record<string, unknown> | undefined) ?? body ?? {};
  const token = data["token"];
  if (!res.ok || typeof token !== "string" || !token)
    throw new MulticardError(`auth failed with HTTP ${res.status}`);
  // Refreshed ten minutes early; a missing or odd expiry is taken as the documented 24 hours.
  const expiry = parseExpiry(data["expiry"]) ?? Date.now() + 24 * 3_600_000;
  cached = { token, refreshAt: expiry - 10 * 60_000 };
  return token;
}

async function token(): Promise<string> {
  if (cached && Date.now() < cached.refreshAt) return cached.token;
  // One request for a token however many checkouts start at once.
  inflight ??= fetchToken().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** One authenticated call. A 401 means the token went stale early: fetch a new one, once. */
async function call(method: string, path: string, json?: unknown): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await token()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: json === undefined ? undefined : JSON.stringify(json),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 && attempt === 0) {
      cached = null;
      continue;
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !body || body["success"] !== true) {
      const err = body?.["error"] as { code?: unknown; details?: unknown } | undefined;
      throw new MulticardError(
        `${method} ${path} -> HTTP ${res.status}${err ? ` ${String(err.code)}: ${String(err.details)}` : ""}`,
      );
    }
    return (body["data"] as Record<string, unknown> | undefined) ?? {};
  }
  throw new MulticardError(`${method} ${path} -> 401 twice`);
}

// ─── Invoice ──────────────────────────────────────────────────────────────────

/** The receipt line. Tiyin throughout, as the order is. */
function receiptItem(order: Order, name: string) {
  const vat = Number.parseInt(settings.multicard_vat, 10);
  return {
    qty: 1,
    price: order.amount_tiyin,
    total: order.amount_tiyin,
    mxik: settings.multicard_mxik,
    package_code: settings.multicard_package_code,
    name,
    ...(Number.isFinite(vat) ? { vat } : {}),
    ...(settings.multicard_tin ? { tin: settings.multicard_tin } : {}),
  };
}

/** A store id is numeric in every example; sent as a number when it is one. */
function storeIdValue(): string | number {
  const raw = settings.multicard_store_id;
  return /^\d{1,15}$/.test(raw) ? Number(raw) : raw;
}

/**
 * Ask Multicard for the invoice that pays `order`, and remember it. Throws MulticardError (or
 * a network error) when there is no usable invoice; the caller then gives the order up.
 */
export async function openInvoice(order: Order, planLabel: string): Promise<{ checkout_url: string }> {
  const site = siteBase();
  const data = await call("POST", "/payment/invoice", {
    store_id: storeIdValue(),
    amount: order.amount_tiyin,
    invoice_id: String(order.id),
    callback_url: `${site}/api/v1/payments/multicard/callback`,
    return_url: `${site}/dashboard`,
    return_error_url: `${site}/dashboard`,
    lang: "uz",
    ttl: INVOICE_TTL_SECONDS,
    ofd: [receiptItem(order, `SAT Ecosystem ${planLabel} — ${order.days} kun`)],
  });
  const uuid = data["uuid"];
  const checkoutUrl = data["checkout_url"];
  if (typeof uuid !== "string" || !uuid || uuid.length > 64)
    throw new MulticardError("invoice answer carries no uuid");
  if (typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://"))
    throw new MulticardError("invoice answer carries no https checkout_url");

  const now = new Date().toISOString();
  await db.insert(multicard_invoices).values({
    order_id: order.id,
    invoice_uuid: uuid,
    checkout_url: checkoutUrl,
    amount_tiyin: order.amount_tiyin,
    status: "draft",
    created_at: now,
    updated_at: now,
  });
  return { checkout_url: checkoutUrl };
}

/**
 * No invoice could be made: cancel the order and give its promo use back, so the pupil's code
 * is free for the Payme button straight away instead of half an hour later.
 */
export async function abandonOrder(order: Order): Promise<void> {
  const now = new Date().toISOString();
  await db.transaction(async (tx) => {
    const [gone] = await tx
      .update(payment_orders)
      .set({ status: CANCELLED, updated_at: now })
      .where(and(eq(payment_orders.id, order.id), eq(payment_orders.status, PENDING)))
      .returning({ id: payment_orders.id });
    if (gone && order.promo_code_id !== null)
      await releaseForOrder(tx, order.id, order.promo_code_id, now);
  });
}

// ─── Signatures ───────────────────────────────────────────────────────────────

const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex");
const sha1 = (s: string) => createHash("sha1").update(s, "utf8").digest("hex");

function sameHex(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given.trim().toLowerCase(), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A JSON number or string, as text; anything else is absent. */
function field(raw: Record<string, unknown>, key: string): string | null {
  const v = raw[key];
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** `md5(store_id + invoice_id + amount + secret)`, the success callback's signature. */
export function callbackSign(storeId: string, invoiceId: string, amount: string): string {
  return md5(`${storeId}${invoiceId}${amount}${settings.multicard_secret}`);
}

/**
 * The status webhook's signature. Multicard's page states it two ways — md5(uuid + amount +
 * secret) in the prose, sha1(uuid + invoice_id + amount + secret) in the schema and the example
 * — so either is accepted. Both need the secret, so neither can be forged without it.
 */
export function webhookSignOk(raw: Record<string, unknown>): boolean {
  const uuid = field(raw, "uuid");
  const amount = field(raw, "amount");
  const invoiceId = field(raw, "invoice_id") ?? "";
  if (!uuid || !amount || !settings.multicard_secret) return false;
  const secret = settings.multicard_secret;
  return (
    sameHex(raw["sign"], md5(`${uuid}${amount}${secret}`)) ||
    sameHex(raw["sign"], sha1(`${uuid}${invoiceId}${amount}${secret}`))
  );
}

// ─── The success callback ─────────────────────────────────────────────────────

export type CallbackAnswer = { success: true } | { success: false; message: string };

const ORDER_ID = /^[1-9][0-9]{0,9}$/;
const AMOUNT = /^[0-9]{1,12}$/;

const REFUSE = {
  bad: "Noto'g'ri so'rov",
  notFound: "Buyurtma topilmadi. Pul qaytariladi.",
  amount: "To'lov summasi buyurtmaga mos emas. Pul qaytariladi.",
  alreadyPaid: "Bu buyurtma allaqachon to'langan. Pul qaytariladi.",
  cancelled: "Buyurtma bekor qilingan. Pul qaytariladi — saytda qaytadan to'lov qiling.",
} as const;

const refuse = (message: string): { answer: CallbackAnswer } => ({
  answer: { success: false, message },
});

/**
 * Settle one success callback. `paidOrder` is set only on the call that actually granted the
 * month, so the caller announces each payment once however often Multicard repeats it.
 */
export async function settleCallback(
  raw: Record<string, unknown>,
): Promise<{ answer: CallbackAnswer; paidOrder?: Order; ps?: string | null }> {
  if (!multicardReady()) return refuse(REFUSE.bad);

  const storeId = field(raw, "store_id");
  const invoiceId = field(raw, "invoice_id");
  const amountText = field(raw, "amount");
  const paymentUuid = field(raw, "uuid");
  if (!storeId || !invoiceId || !amountText) return refuse(REFUSE.bad);
  if (!sameHex(raw["sign"], callbackSign(storeId, invoiceId, amountText))) return refuse(REFUSE.bad);
  if (storeId !== settings.multicard_store_id) return refuse(REFUSE.bad);
  if (!ORDER_ID.test(invoiceId) || Number(invoiceId) > 2_147_483_647) return refuse(REFUSE.notFound);
  if (!AMOUNT.test(amountText)) return refuse(REFUSE.amount);
  if (!paymentUuid || paymentUuid.length > 64) return refuse(REFUSE.bad);

  const amount = Number(amountText);
  const orderId = Number(invoiceId);
  const ps = field(raw, "ps")?.slice(0, 32) ?? null;
  const billingId = field(raw, "billing_id")?.slice(0, 64) ?? null;
  const receipt = field(raw, "receipt_url");
  const receiptUrl = receipt && /^https:\/\//.test(receipt) ? receipt.slice(0, 2000) : null;

  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(payment_orders)
      .where(eq(payment_orders.id, orderId))
      .for("update");
    const [invoice] = await tx
      .select()
      .from(multicard_invoices)
      .where(eq(multicard_invoices.order_id, orderId))
      .for("update");
    // An order Multicard was never asked about — a Payme order, say — is not theirs to pay.
    if (!order || !invoice) return refuse(REFUSE.notFound);
    if (amount !== order.amount_tiyin || amount !== invoice.amount_tiyin) return refuse(REFUSE.amount);

    if (invoice.status === "success") {
      // The same payment again: Multicard did not hear our first yes. Anything else is a second
      // payment on one invoice, and that one goes back to whoever made it.
      return invoice.payment_uuid === paymentUuid
        ? { answer: { success: true } as const }
        : refuse(REFUSE.alreadyPaid);
    }
    if (order.status === PAID) return refuse(REFUSE.alreadyPaid);
    if (order.status !== PENDING) return refuse(REFUSE.cancelled);

    const now = new Date();
    const nowIso = now.toISOString();
    await tx
      .update(payment_orders)
      .set({ status: PAID, updated_at: nowIso })
      .where(eq(payment_orders.id, order.id));
    await tx
      .update(multicard_invoices)
      .set({
        status: "success",
        payment_uuid: paymentUuid,
        ps,
        billing_id: billingId,
        receipt_url: receiptUrl,
        paid_at: nowIso,
        updated_at: nowIso,
      })
      .where(eq(multicard_invoices.order_id, order.id));

    if (order.user_id !== null) {
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.user_id, order.user_id))
        .for("update");
      // Stacked on time still left, as a Payme payment is.
      const current = sub?.expires_at ? new Date(sub.expires_at) : null;
      const base = current && current > now ? current : now;
      const granted = {
        plan: order.plan,
        status: "ACTIVE" as const,
        starts_at: nowIso,
        expires_at: new Date(base.getTime() + order.days * DAY_MS).toISOString(),
        payment_reference: `multicard:${paymentUuid}`,
        payment_provider: MULTICARD_PROVIDER,
        updated_at: nowIso,
      };
      if (sub) await tx.update(subscriptions).set(granted).where(eq(subscriptions.id, sub.id));
      else await tx.insert(subscriptions).values({ user_id: order.user_id, created_at: nowIso, ...granted });
    }
    return { answer: { success: true } as const, paidOrder: { ...order, status: PAID }, ps };
  });
}

// ─── Status webhooks ──────────────────────────────────────────────────────────

/**
 * A status webhook. Only `revert` — the payment refunded from Multicard's side — changes
 * anything: the order is cancelled, the month it granted is taken back, and its promo use is
 * returned, the inverse of the callback. Every repeat after the first finds the invoice already
 * reverted and does nothing. `false` means the signature did not check out.
 */
export async function settleWebhook(raw: Record<string, unknown>): Promise<boolean> {
  if (!multicardReady() || !webhookSignOk(raw)) return false;
  if (field(raw, "status") !== "revert") return true;

  const invoiceId = field(raw, "invoice_id");
  const uuid = field(raw, "uuid");
  if (!invoiceId || !ORDER_ID.test(invoiceId) || Number(invoiceId) > 2_147_483_647) return true;
  const orderId = Number(invoiceId);

  await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(payment_orders)
      .where(eq(payment_orders.id, orderId))
      .for("update");
    const [invoice] = await tx
      .select()
      .from(multicard_invoices)
      .where(eq(multicard_invoices.order_id, orderId))
      .for("update");
    if (!order || !invoice || invoice.status !== "success") return;
    // The webhook names either the payment or the invoice; one of them must be this one's.
    if (uuid !== invoice.payment_uuid && uuid !== invoice.invoice_uuid) return;

    const now = new Date();
    const nowIso = now.toISOString();
    if (order.status === PAID && order.user_id !== null) {
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.user_id, order.user_id))
        .for("update");
      const granted = sub?.expires_at ? new Date(sub.expires_at) : null;
      if (sub && granted) {
        const rolledBack = new Date(granted.getTime() - order.days * DAY_MS);
        await tx
          .update(subscriptions)
          .set({
            expires_at: rolledBack.toISOString(),
            ...(rolledBack <= now ? { status: "EXPIRED" as const } : {}),
            updated_at: nowIso,
          })
          .where(eq(subscriptions.id, sub.id));
      }
    }
    await tx
      .update(payment_orders)
      .set({ status: CANCELLED, updated_at: nowIso })
      .where(eq(payment_orders.id, order.id));
    await tx
      .update(multicard_invoices)
      .set({ status: "revert", reverted_at: nowIso, updated_at: nowIso })
      .where(eq(multicard_invoices.order_id, order.id));
    if (order.promo_code_id !== null)
      await releaseForOrder(tx, order.id, order.promo_code_id, nowIso);
  });
  return true;
}

/** A callback body as JSON or as a form, whichever it came as; `{}` when it is neither. */
export function parseBody(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(trimmed));
}
