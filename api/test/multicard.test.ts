/**
 * Rahmat (АО Multicard Payment) — the second checkout, for the pupils without Payme.
 *
 * Nothing here talks to Multicard: `globalThis.fetch` is replaced for the whole file and answers
 * `/auth` and `/payment/invoice` itself, and the credentials are switched on in memory only
 * (test/preload.ts blanks the real ones). What is pinned:
 *
 *   - the button's switch: `/status` says `multicard_available`, and `/multicard/create` is a
 *     503 until every credential is set;
 *   - create places the same order `/create` does and answers Multicard's `checkout_url`;
 *   - a gateway that will not make an invoice costs the pupil nothing: the order is cancelled
 *     and the promo use handed back at once;
 *   - the success callback grants the month only with the right signature, store and amount,
 *     exactly once however often it is repeated, and refuses (Multicard then refunds) a second
 *     payment or an order that is no longer payable;
 *   - a `revert` webhook takes the month back.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { resetMulticardToken } from "../src/modules/payments/multicard";
import { type DbUser, authHeaders, cleanup, createUser, get, post, tokenFor } from "./helpers";

const { multicard_invoices, payment_orders, promo_codes, promo_redemptions, subscriptions, users } =
  schema;

const SECRET = "test_multicard_secret_not_real";
const STORE_ID = "777";
const DAY_MS = 86_400_000;

const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex");
const sha1 = (s: string) => createHash("sha1").update(s, "utf8").digest("hex");

// ─── settings + fetch ─────────────────────────────────────────────────────────

const KEYS = [
  "multicard_application_id",
  "multicard_secret",
  "multicard_store_id",
  "multicard_mxik",
  "multicard_package_code",
  "multicard_test_mode",
] as const;
const saved: Record<string, unknown> = {};
const realFetch = globalThis.fetch;

function switchOn(): void {
  settings.multicard_application_id = "test_app";
  settings.multicard_secret = SECRET;
  settings.multicard_store_id = STORE_ID;
  settings.multicard_mxik = "10399002001000000";
  settings.multicard_package_code = "1500138";
  settings.multicard_test_mode = true;
}

type Seen = { url: string; body: any; auth: string | null };
let seen: Seen[] = [];
/** What the next `/payment/invoice` answers; null answers HTTP 500. */
let invoiceAnswer: ((body: any) => { status: number; json: unknown }) | null = null;
let invoiceCount = 0;

function okInvoice(): void {
  invoiceAnswer = () => {
    invoiceCount += 1;
    return {
      status: 200,
      json: {
        success: true,
        data: {
          uuid: `inv-uuid-${invoiceCount}`,
          checkout_url: `https://checkout.multicard.uz/invoice/inv-uuid-${invoiceCount}`,
        },
      },
    };
  };
}

beforeAll(() => {
  for (const k of KEYS) saved[k] = settings[k];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://dev-mesh.multicard.uz/"))
      throw new Error(`test made an unexpected request: ${url}`);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const headers = new Headers(init?.headers);
    seen.push({ url, body, auth: headers.get("authorization") });
    if (url.endsWith("/auth"))
      return Response.json({ token: "test-bearer", role: "merchant", expiry: "2099-01-01 00:00:00" });
    if (url.endsWith("/payment/invoice")) {
      if (!invoiceAnswer) return Response.json({ success: false }, { status: 500 });
      const a = invoiceAnswer(body);
      return Response.json(a.json, { status: a.status });
    }
    return Response.json({ success: false }, { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  Object.assign(settings, saved);
  await reset();
});

async function reset(): Promise<void> {
  const testUsers = await db.select({ id: users.id }).from(users).where(like(users.email, "%@test.com"));
  if (testUsers.length)
    await db.delete(payment_orders).where(
      inArray(
        payment_orders.user_id,
        testUsers.map((u) => u.id),
      ),
    );
  await db.delete(promo_codes).where(like(promo_codes.code, "BUNTEST%"));
  await cleanup();
}

beforeEach(async () => {
  switchOn();
  resetMulticardToken();
  seen = [];
  invoiceCount = 0;
  okInvoice();
  await reset();
});
afterEach(reset);

// ─── helpers ──────────────────────────────────────────────────────────────────

const student = () => createUser({ email: "mc-student@test.com", full_name: "Test Student" });

async function checkout(user: DbUser, promo?: string) {
  return post("/payments/multicard/create", {
    json: { tier: "basic", ...(promo ? { promo_code: promo } : {}) },
    headers: authHeaders(await tokenFor(user)),
  });
}

async function orderRow(id: number) {
  const [row] = await db.select().from(payment_orders).where(eq(payment_orders.id, id));
  return row!;
}
async function invoiceRow(orderId: number) {
  const [row] = await db.select().from(multicard_invoices).where(eq(multicard_invoices.order_id, orderId));
  return row;
}
async function subOf(userId: number) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.user_id, userId));
  return row!;
}

/** A callback exactly as Multicard signs it. */
function callbackBody(orderId: number, amount: number, extra: Record<string, unknown> = {}) {
  const invoiceId = String(orderId);
  return {
    store_id: Number(STORE_ID),
    amount,
    invoice_id: invoiceId,
    billing_id: "b-1",
    payment_time: "2026-11-23 12:00:00",
    phone: "998900000000",
    card_pan: "860053******8829",
    ps: "uzcard",
    uuid: "pay-uuid-1",
    receipt_url: "https://ofd.example/receipt/1",
    sign: md5(`${STORE_ID}${invoiceId}${amount}${SECRET}`),
    ...extra,
  };
}

const callback = (body: unknown) => post("/payments/multicard/callback", { json: body });

/** A paid-for-nothing pupil with an open Multicard checkout. */
async function openCheckout() {
  const user = await student();
  const res = await checkout(user);
  expect(res.status).toBe(200);
  const out = await res.json();
  const order = await orderRow(out.order_id);
  return { user, order, out };
}

// ─── the switch ───────────────────────────────────────────────────────────────

describe("availability", () => {
  test("/status says whether the Rahmat button may show", async () => {
    expect((await (await get("/payments/status")).json()).multicard_available).toBe(true);
    settings.multicard_secret = "";
    expect((await (await get("/payments/status")).json()).multicard_available).toBe(false);
  });

  test("create is a 503 until every credential is set, and places no order", async () => {
    settings.multicard_package_code = "";
    const user = await student();
    const res = await checkout(user);
    expect(res.status).toBe(503);
    const orders = await db.select().from(payment_orders).where(eq(payment_orders.user_id, user.id));
    expect(orders).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });
});

// ─── create ───────────────────────────────────────────────────────────────────

describe("POST /payments/multicard/create", () => {
  test("places the order and answers Multicard's checkout link", async () => {
    const { order, out } = await openCheckout();
    expect(out.redirect_url).toBe("https://checkout.multicard.uz/invoice/inv-uuid-1");
    expect(out.amount_som).toBe(order.amount_tiyin / 100);
    expect(order.status).toBe("pending");
    expect(order.plan).toBe("BASIC");

    const inv = await invoiceRow(order.id);
    expect(inv?.invoice_uuid).toBe("inv-uuid-1");
    expect(inv?.status).toBe("draft");
    expect(inv?.amount_tiyin).toBe(order.amount_tiyin);

    const call = seen.find((s) => s.url.endsWith("/payment/invoice"))!;
    expect(call.auth).toBe("Bearer test-bearer");
    expect(call.body.store_id).toBe(777);
    expect(call.body.invoice_id).toBe(String(order.id));
    expect(call.body.amount).toBe(order.amount_tiyin);
    expect(call.body.callback_url).toEndWith("/api/v1/payments/multicard/callback");
    expect(call.body.ttl).toBeLessThan(30 * 60);
    expect(call.body.ofd[0]).toMatchObject({
      qty: 1,
      price: order.amount_tiyin,
      total: order.amount_tiyin,
      mxik: "10399002001000000",
      package_code: "1500138",
    });
  });

  test("one token for many checkouts", async () => {
    await openCheckout();
    const other = await createUser({ email: "mc-other@test.com" });
    expect((await checkout(other)).status).toBe(200);
    expect(seen.filter((s) => s.url.endsWith("/auth"))).toHaveLength(1);
  });

  test("no invoice: a 502, the order cancelled and the promo use handed back", async () => {
    const now = new Date().toISOString();
    const [promo] = await db
      .insert(promo_codes)
      .values({ code: "BUNTESTMC", discount_percent: 50, is_active: true, created_at: now, updated_at: now })
      .returning();
    invoiceAnswer = null;

    const user = await student();
    const res = await checkout(user, "BUNTESTMC");
    expect(res.status).toBe(502);

    const [order] = await db.select().from(payment_orders).where(eq(payment_orders.user_id, user.id));
    expect(order!.status).toBe("cancelled");
    expect(await invoiceRow(order!.id)).toBeUndefined();
    const [code] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo!.id));
    expect(code!.used_count).toBe(0);
    const ledger = await db
      .select()
      .from(promo_redemptions)
      .where(eq(promo_redemptions.promo_code_id, promo!.id));
    expect(ledger.every((r) => r.released_at !== null)).toBe(true);

    // And the code works again straight away.
    okInvoice();
    expect((await checkout(user, "BUNTESTMC")).status).toBe(200);
  });

  test("an invoice answer without an https link is no invoice", async () => {
    invoiceAnswer = () => ({
      status: 200,
      json: { success: true, data: { uuid: "x", checkout_url: "javascript:alert(1)" } },
    });
    const user = await student();
    expect((await checkout(user)).status).toBe(502);
  });
});

// ─── the success callback ─────────────────────────────────────────────────────

describe("POST /payments/multicard/callback", () => {
  test("a signed callback grants the month, once", async () => {
    const { user, order } = await openCheckout();
    const before = Date.now();

    const res = await callback(callbackBody(order.id, order.amount_tiyin));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    expect((await orderRow(order.id)).status).toBe("paid");
    const inv = await invoiceRow(order.id);
    expect(inv?.status).toBe("success");
    expect(inv?.payment_uuid).toBe("pay-uuid-1");
    expect(inv?.ps).toBe("uzcard");
    const sub = await subOf(user.id);
    expect(sub.plan).toBe("BASIC");
    expect(sub.status).toBe("ACTIVE");
    expect(sub.payment_provider).toBe("multicard");
    const granted = new Date(sub.expires_at!).getTime();
    expect(granted).toBeGreaterThanOrEqual(before + order.days * DAY_MS - 5_000);

    // Multicard did not hear us and sends it again: still yes, and no second month.
    const again = await callback(callbackBody(order.id, order.amount_tiyin));
    expect(await again.json()).toEqual({ success: true });
    expect(new Date((await subOf(user.id)).expires_at!).getTime()).toBe(granted);
  });

  test("the same callback as a form body is read the same way", async () => {
    const { order } = await openCheckout();
    const body = callbackBody(order.id, order.amount_tiyin);
    const form = new URLSearchParams(Object.entries(body).map(([k, v]): [string, string] => [k, String(v)]));
    // The helper labels any raw body JSON; the handler sniffs the body, not the header.
    const res = await post("/payments/multicard/callback", { raw: form.toString() });
    expect(await res.json()).toEqual({ success: true });
    expect((await orderRow(order.id)).status).toBe("paid");
  });

  test("a second payment on one invoice is refused, so Multicard refunds it", async () => {
    const { order } = await openCheckout();
    await callback(callbackBody(order.id, order.amount_tiyin));
    const res = await callback(callbackBody(order.id, order.amount_tiyin, { uuid: "pay-uuid-2" }));
    const answer = await res.json();
    expect(res.status).toBe(200);
    expect(answer.success).toBe(false);
    expect(answer.message).toBeString();
  });

  test("a bad signature grants nothing", async () => {
    const { user, order } = await openCheckout();
    const res = await callback(callbackBody(order.id, order.amount_tiyin, { sign: md5("forged") }));
    expect((await res.json()).success).toBe(false);
    expect((await orderRow(order.id)).status).toBe("pending");
    expect((await subOf(user.id)).plan).toBe("FREE");
  });

  test("a signature made for another store grants nothing", async () => {
    const { order } = await openCheckout();
    const amount = order.amount_tiyin;
    const res = await callback({
      ...callbackBody(order.id, amount),
      store_id: 999,
      sign: md5(`999${order.id}${amount}${SECRET}`),
    });
    expect((await res.json()).success).toBe(false);
    expect((await orderRow(order.id)).status).toBe("pending");
  });

  test("an amount that is not the order's is refused, even signed", async () => {
    const { order } = await openCheckout();
    const res = await callback(callbackBody(order.id, 100));
    expect((await res.json()).success).toBe(false);
    expect((await orderRow(order.id)).status).toBe("pending");
  });

  test("a cancelled order is refused, so the payer gets the money back", async () => {
    const { order } = await openCheckout();
    await db.update(payment_orders).set({ status: "cancelled" }).where(eq(payment_orders.id, order.id));
    const res = await callback(callbackBody(order.id, order.amount_tiyin));
    expect((await res.json()).success).toBe(false);
    expect((await invoiceRow(order.id))?.status).toBe("draft");
  });

  test("an order Multicard never invoiced (a Payme order) is not theirs to pay", async () => {
    const user = await student();
    const now = new Date().toISOString();
    const [order] = await db
      .insert(payment_orders)
      .values({
        user_id: user.id,
        plan: "BASIC",
        days: 30,
        amount_tiyin: 24_000_000,
        status: "pending",
        discount_tiyin: 0,
        created_at: now,
        updated_at: now,
      })
      .returning();
    const res = await callback(callbackBody(order!.id, order!.amount_tiyin));
    expect((await res.json()).success).toBe(false);
    expect((await orderRow(order!.id)).status).toBe("pending");
  });

  test("with Multicard switched off every callback is refused", async () => {
    const { order } = await openCheckout();
    settings.multicard_application_id = "";
    const res = await callback(callbackBody(order.id, order.amount_tiyin));
    expect((await res.json()).success).toBe(false);
    expect((await orderRow(order.id)).status).toBe("pending");
  });
});

// ─── status webhooks ──────────────────────────────────────────────────────────

describe("POST /payments/multicard/webhook", () => {
  function revertBody(orderId: number, amount: number, how: "md5" | "sha1" = "sha1") {
    const uuid = "pay-uuid-1";
    const invoiceId = String(orderId);
    return {
      uuid,
      invoice_id: invoiceId,
      amount,
      status: "revert",
      sign:
        how === "md5"
          ? md5(`${uuid}${amount}${SECRET}`)
          : sha1(`${uuid}${invoiceId}${amount}${SECRET}`),
    };
  }

  test("a refund made at Multicard takes the month back", async () => {
    const { user, order } = await openCheckout();
    await callback(callbackBody(order.id, order.amount_tiyin));
    expect((await subOf(user.id)).status).toBe("ACTIVE");

    const res = await post("/payments/multicard/webhook", { json: revertBody(order.id, order.amount_tiyin) });
    expect(res.status).toBe(200);
    expect((await orderRow(order.id)).status).toBe("cancelled");
    expect((await invoiceRow(order.id))?.status).toBe("revert");
    const sub = await subOf(user.id);
    expect(sub.status).toBe("EXPIRED");
    expect(new Date(sub.expires_at!).getTime()).toBeLessThanOrEqual(Date.now());

    // Repeated: nothing more is taken.
    const expires = sub.expires_at;
    await post("/payments/multicard/webhook", { json: revertBody(order.id, order.amount_tiyin, "md5") });
    expect((await subOf(user.id)).expires_at).toBe(expires);
  });

  test("a bad signature is a 403 and changes nothing", async () => {
    const { user, order } = await openCheckout();
    await callback(callbackBody(order.id, order.amount_tiyin));
    const res = await post("/payments/multicard/webhook", {
      json: { ...revertBody(order.id, order.amount_tiyin), sign: sha1("forged") },
    });
    expect(res.status).toBe(403);
    expect((await orderRow(order.id)).status).toBe("paid");
    expect((await subOf(user.id)).status).toBe("ACTIVE");
  });

  test("other statuses are acknowledged and ignored", async () => {
    const { order } = await openCheckout();
    await callback(callbackBody(order.id, order.amount_tiyin));
    const res = await post("/payments/multicard/webhook", {
      json: { ...revertBody(order.id, order.amount_tiyin), status: "success" },
    });
    expect(res.status).toBe(200);
    expect((await orderRow(order.id)).status).toBe("paid");
  });
});
