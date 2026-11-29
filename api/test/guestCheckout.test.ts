/**
 * Pay first, register after: the landing page's checkout for a visitor with no account.
 *
 * What has to hold, end to end:
 *   - the order goes in with no user and only the hash of its claim code;
 *   - Payme can perform and refund it like any other order, touching nobody's subscription;
 *   - the code puts the paid month on exactly one account, once, whether that account is
 *     registered with it or already existed;
 *   - a code that is unknown, unpaid, refunded or spent refuses the registration outright, so
 *     nobody is handed a free account they think they paid for.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { sha256Hex } from "../src/lib/hash";
import { type DbUser, PASSWORD, authHeaders, cleanup, createUser, get, post, tokenFor } from "./helpers";

const { payment_orders, promo_codes, promo_redemptions, subscriptions, users } = schema;

const PAYME_AUTH = {
  Authorization: `Basic ${Buffer.from("Paycom:test_payme_key_not_a_real_secret").toString("base64")}`,
};
const DAY_MS = 86_400_000;
const GUEST = "BUNTEST Guest";

async function reset(): Promise<void> {
  await db.delete(payment_orders).where(like(payment_orders.guest_name, "BUNTEST%"));
  await db.delete(promo_codes).where(like(promo_codes.code, "BUNTEST%"));
  await cleanup();
}
beforeEach(reset);
afterEach(reset);

async function guestCheckout(tier: "basic" | "premium" = "basic", promo_code?: string) {
  const res = await post("/payments/guest-checkout", {
    json: { tier, full_name: GUEST, phone: "+998901234567", promo_code },
  });
  expect(res.status).toBe(200);
  return res.json() as Promise<{ redirect_url: string; order_id: number; amount_som: number; claim_code: string }>;
}

async function orderRow(id: number) {
  const [row] = await db.select().from(payment_orders).where(eq(payment_orders.id, id));
  return row!;
}

async function rpc(method: string, params: unknown) {
  const res = await post("/payments/payme", {
    json: { jsonrpc: "2.0", id: 1, method, params },
    headers: PAYME_AUTH,
  });
  const body = await res.json();
  expect(body).not.toHaveProperty("error");
  return body.result;
}

/** CreateTransaction then PerformTransaction, as Payme does once the card is charged. */
async function pay(orderId: number, txn = `guest-${orderId}`) {
  const order = await orderRow(orderId);
  await rpc("CreateTransaction", {
    id: txn,
    time: 1,
    amount: order.amount_tiyin,
    account: { order_id: String(orderId) },
  });
  await rpc("PerformTransaction", { id: txn });
  return txn;
}

const register = (email: string, claim_code?: string) =>
  post("/auth/register", {
    json: { email, password: PASSWORD, full_name: "Test Guest", phone: "+998901234567", claim_code },
  });

async function subOf(userId: number) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.user_id, userId));
  return row!;
}

async function userByEmail(email: string) {
  const [row] = await db.select().from(users).where(eq(users.email, email));
  return row ?? null;
}

describe("POST /payments/guest-checkout", () => {
  test("an order with no user, the code's hash, and a way back from Payme", async () => {
    const body = await guestCheckout("premium");
    expect(body.claim_code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(body.amount_som).toBe(1_399_000);

    const row = await orderRow(body.order_id);
    expect(row.user_id).toBeNull();
    expect(row.plan).toBe("PREMIUM");
    expect(row.guest_phone).toBe("+998901234567");
    expect(row.claim_token_hash).toBe(sha256Hex(body.claim_code.replace(/-/g, "")));
    expect(JSON.stringify(row)).not.toContain(body.claim_code);

    const payload = Buffer.from(body.redirect_url.split("/").pop()!, "base64").toString("utf8");
    expect(payload).toContain(`ac.order_id=${body.order_id}`);
    expect(payload).toEndWith(`;c=${settings.frontend_url.replace(/\/+$/, "")}/claim/${body.claim_code}`);
  });

  test("needs a name and a phone, and nothing else to be free", async () => {
    const res = await post("/payments/guest-checkout", { json: { tier: "free", full_name: GUEST, phone: "+998901234567" } });
    expect(res.status).toBe(422);
    const noPhone = await post("/payments/guest-checkout", { json: { tier: "basic", full_name: GUEST } });
    expect(noPhone.status).toBe(422);
  });

  test("a deploy without Payme answers 503 and writes nothing", async () => {
    const key = settings.payme_key;
    settings.payme_key = "";
    try {
      const res = await post("/payments/guest-checkout", {
        json: { tier: "basic", full_name: GUEST, phone: "+998901234567" },
      });
      expect(res.status).toBe(503);
    } finally {
      settings.payme_key = key;
    }
    expect(await db.select().from(payment_orders).where(like(payment_orders.guest_name, "BUNTEST%"))).toHaveLength(0);
  });
});

describe("GET /payments/guest/:code", () => {
  test("pending until Payme performs, then paid; typing it loosely still finds it", async () => {
    const { claim_code, order_id } = await guestCheckout();
    const first = await (await get(`/payments/guest/${claim_code}`)).json();
    expect(first).toEqual({
      status: "pending",
      tier: "basic",
      days: 30,
      amount_som: 359_000,
      guest_name: GUEST,
      guest_phone: "+998901234567",
    });

    await pay(order_id);
    const loose = claim_code.toLowerCase().replace(/-/g, " ");
    const after = await (await get(`/payments/guest/${encodeURIComponent(loose)}`)).json();
    expect(after.status).toBe("paid");
  });

  test("an unknown code is a 404", async () => {
    const res = await get("/payments/guest/AAAA-BBBB-CCCC");
    expect(res.status).toBe(404);
  });
});

describe("Payme on a guest order", () => {
  test("perform marks it paid and touches no subscription", async () => {
    const bystander = await createUser({ email: "bystander@test.com", full_name: "Bystander" });
    const before = await subOf(bystander.id);
    const { order_id } = await guestCheckout();
    await pay(order_id);
    expect((await orderRow(order_id)).status).toBe("paid");
    expect(await subOf(bystander.id)).toEqual(before);
  });

  test("a refund before anybody claims it leaves the code unusable", async () => {
    const { order_id, claim_code } = await guestCheckout();
    const txn = await pay(order_id);
    await rpc("CancelTransaction", { id: txn, reason: 5 });

    expect((await (await get(`/payments/guest/${claim_code}`)).json()).status).toBe("cancelled");
    const res = await register("refunded@test.com", claim_code);
    expect(res.status).toBe(400);
    expect(await userByEmail("refunded@test.com")).toBeNull();
  });
});

describe("registering with the code", () => {
  test("the new account starts on the paid plan, and the code is spent", async () => {
    const { order_id, claim_code } = await guestCheckout("premium");
    const txn = await pay(order_id);

    const res = await register("guest@test.com", claim_code);
    expect(res.status).toBe(201);
    const user = (await userByEmail("guest@test.com"))!;
    const sub = await subOf(user.id);
    expect(sub.plan).toBe("PREMIUM");
    expect(sub.status).toBe("ACTIVE");
    expect(sub.payment_reference).toBe(txn);
    const left = Date.parse(sub.expires_at!) - Date.now();
    expect(left).toBeGreaterThan(29.9 * DAY_MS);
    expect(left).toBeLessThanOrEqual(30 * DAY_MS);

    const order = await orderRow(order_id);
    expect(order.user_id).toBe(user.id);
    expect(order.claimed_at).not.toBeNull();
    expect((await (await get(`/payments/guest/${claim_code}`)).json()).status).toBe("claimed");

    // The same code a second time refuses the registration whole: no account, no free plan.
    const again = await register("guest2@test.com", claim_code);
    expect(again.status).toBe(400);
    expect((await again.json()).detail).toBe("Bu to'lov kodi allaqachon ishlatilgan.");
    expect(await userByEmail("guest2@test.com")).toBeNull();
  });

  test("an unpaid or unknown code refuses the registration", async () => {
    const { claim_code } = await guestCheckout();
    const pending = await register("early@test.com", claim_code);
    expect(pending.status).toBe(400);
    expect(await userByEmail("early@test.com")).toBeNull();

    const unknown = await register("typo@test.com", "ZZZZ-ZZZZ-ZZZZ");
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).detail).toBe("To'lov kodi topilmadi");
    expect(await userByEmail("typo@test.com")).toBeNull();
  });

  test("two registrations racing on one code: exactly one account", async () => {
    const { order_id, claim_code } = await guestCheckout();
    await pay(order_id);
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) => register(`race${i}@test.com`, claim_code)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(3);
  });

  test("without a code, registration is exactly what it was", async () => {
    const res = await register("plain@test.com");
    expect(res.status).toBe(201);
    const sub = await subOf((await userByEmail("plain@test.com"))!.id);
    expect(sub.plan).toBe("FREE");
    expect(sub.expires_at).toBeNull();
  });
});

describe("POST /payments/guest/:code/claim", () => {
  async function withTime(user: DbUser, days: number) {
    await db
      .update(subscriptions)
      .set({ plan: "BASIC", status: "ACTIVE", expires_at: new Date(Date.now() + days * DAY_MS).toISOString() })
      .where(eq(subscriptions.user_id, user.id));
  }

  test("an existing account gets the month stacked on what it has left", async () => {
    const user = await createUser({ email: "member@test.com", full_name: "Member" });
    await withTime(user, 10);
    const { order_id, claim_code } = await guestCheckout();
    await pay(order_id);

    const res = await post(`/payments/guest/${claim_code}/claim`, { headers: authHeaders(await tokenFor(user)) });
    expect(res.status).toBe(200);
    const left = Date.parse((await subOf(user.id)).expires_at!) - Date.now();
    expect(left).toBeGreaterThan(39.9 * DAY_MS);
    expect((await orderRow(order_id)).user_id).toBe(user.id);

    const twice = await post(`/payments/guest/${claim_code}/claim`, { headers: authHeaders(await tokenFor(user)) });
    expect(twice.status).toBe(400);
  });

  test("needs a signed-in user", async () => {
    const { claim_code } = await guestCheckout();
    expect((await post(`/payments/guest/${claim_code}/claim`)).status).toBe(401);
  });

  test("a refund after the claim takes the month back off that account", async () => {
    const user = await createUser({ email: "member@test.com", full_name: "Member" });
    await withTime(user, 10);
    const { order_id, claim_code } = await guestCheckout();
    const txn = await pay(order_id);
    await post(`/payments/guest/${claim_code}/claim`, { headers: authHeaders(await tokenFor(user)) });

    await rpc("CancelTransaction", { id: txn, reason: 5 });
    const left = Date.parse((await subOf(user.id)).expires_at!) - Date.now();
    expect(left).toBeLessThan(10.1 * DAY_MS);
    expect(left).toBeGreaterThan(9.9 * DAY_MS);
  });
});

describe("promo codes for a guest", () => {
  /** A public admin code with a cap: the only kind a guest can spend. */
  async function makePromo(overrides: Partial<typeof promo_codes.$inferInsert> = {}) {
    const now = new Date().toISOString();
    const [row] = await db
      .insert(promo_codes)
      .values({
        code: "BUNTESTGUEST",
        discount_percent: 50,
        is_active: true,
        max_uses: 5,
        created_at: now,
        updated_at: now,
        ...overrides,
      })
      .returning();
    return row!;
  }

  const check = async (code: string, tier: "basic" | "premium" = "basic") =>
    (await post("/payments/guest/promo", { json: { code, tier } })).json();

  test("/guest/promo answers like /validate, with no account", async () => {
    await makePromo();
    const ok = await check(" buntestguest ");
    expect(ok.valid).toBe(true);
    expect(ok.discount_type).toBe("percent");
    expect(ok.discount_percent).toBe(50);
    expect(ok.message).toBe("50% chegirma qo'llaniladi");

    const unknown = await check("BUNTESTNOPE");
    expect(unknown.valid).toBe(false);
    expect(unknown.message).toBe("Promo kod yaroqsiz yoki muddati tugagan");
  });

  test("an uncapped, targeted or owned code needs an account, and says so no differently", async () => {
    const someone = await createUser({ email: "owner@test.com", full_name: "Owner" });
    await makePromo({ code: "BUNTESTUNCAPPED", max_uses: null });
    await makePromo({ code: "BUNTESTUSER", target_type: "user", target_user_id: someone.id });
    await makePromo({ code: "BUNTESTOWNED", owner_user_id: someone.id });
    await makePromo({ code: "BUNTESTTRIAL", kind: "trial", discount_percent: 100 });
    for (const code of ["BUNTESTUNCAPPED", "BUNTESTUSER", "BUNTESTOWNED", "BUNTESTTRIAL"]) {
      const res = await check(code);
      expect(res.valid).toBe(false);
      expect(res.message).toBe("Promo kod yaroqsiz yoki muddati tugagan");
    }
  });

  test("the other plan's code names the plan", async () => {
    await makePromo({ scope: "premium" });
    const res = await check("BUNTESTGUEST", "basic");
    expect(res.valid).toBe(false);
    expect(res.message).toBe("This code only applies to the Pro plan");
  });

  test("checkout charges the discounted price and spends one use with no user", async () => {
    const promo = await makePromo();
    const body = await guestCheckout("basic", "buntestguest");
    expect(body.amount_som).toBe(179_500);

    const order = await orderRow(body.order_id);
    expect(order.promo_code_id).toBe(promo.id);
    expect(order.discount_tiyin).toBe(17_950_000);
    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo.id));
    expect(after!.used_count).toBe(1);
    expect(after!.used_by_user_id).toBeNull();
    const ledger = await db.select().from(promo_redemptions).where(eq(promo_redemptions.promo_code_id, promo.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.user_id).toBeNull();
    expect(ledger[0]!.order_id).toBe(body.order_id);
  });

  test("a refused code writes no order", async () => {
    await makePromo({ max_uses: null });
    const res = await post("/payments/guest-checkout", {
      json: { tier: "basic", full_name: GUEST, phone: "+998901234567", promo_code: "BUNTESTGUEST" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Promo kod yaroqsiz yoki muddati tugagan");
    expect(await db.select().from(payment_orders).where(like(payment_orders.guest_name, "BUNTEST%"))).toHaveLength(0);
  });

  test("once per phone number, however it is typed", async () => {
    await makePromo();
    await guestCheckout("basic", "BUNTESTGUEST");
    const again = await post("/payments/guest-checkout", {
      json: { tier: "premium", full_name: GUEST, phone: "+998 90 123-45-67", promo_code: "BUNTESTGUEST" },
    });
    expect(again.status).toBe(400);
    const other = await post("/payments/guest-checkout", {
      json: { tier: "basic", full_name: GUEST, phone: "+998907654321", promo_code: "BUNTESTGUEST" },
    });
    expect(other.status).toBe(200);
  });

  test("the cap holds", async () => {
    await makePromo({ max_uses: 1 });
    await guestCheckout("basic", "BUNTESTGUEST");
    const res = await check("BUNTESTGUEST");
    expect(res.valid).toBe(false);
  });

  test("the claim hands the spent use to the account, so it counts against that pupil", async () => {
    const promo = await makePromo();
    const { order_id, claim_code } = await guestCheckout("basic", "BUNTESTGUEST");
    await pay(order_id);
    expect((await register("guest@test.com", claim_code)).status).toBe(201);
    const user = (await userByEmail("guest@test.com"))!;

    const [ledger] = await db.select().from(promo_redemptions).where(eq(promo_redemptions.order_id, order_id));
    expect(ledger!.user_id).toBe(user.id);
    const res = await post("/payments/create", {
      json: { tier: "basic", promo_code: "BUNTESTGUEST" },
      headers: authHeaders(await tokenFor(user)),
    });
    expect(res.status).toBe(400);
    expect(promo.per_user_limit).toBe(1);
  });
});
