/**
 * Port of backend/tests/test_payme.py, plus the branches that suite never covered.
 *
 * The state machine Payme requires:
 *
 *     CreateTransaction                                 -> state  1, reason null
 *     CreateTransaction -> PerformTransaction           -> state  2, reason null
 *     CreateTransaction -> CancelTransaction            -> state -1, reason 3
 *     CreateTransaction -> PerformTransaction -> Cancel -> state -2, reason 5
 *
 * The hard requirement throughout is idempotency: repeating a call must return a
 * byte-identical result, and CheckTransaction must echo exactly what the earlier
 * Create/Perform/Cancel returned.
 *
 * Added here because the Python suite asserts none of them, and a port could have broken
 * every one of them and still gone green:
 *   - the promo code is actually consumed by `/payments/create` and released again by a
 *     cancellation;
 *   - the 100-tiyin floor under a 100%-off code;
 *   - the shape of the checkout URL, decoded rather than trusted;
 *   - the four deliberate deviations from the Python, each of which is a hole in the
 *     original: a Perform/Cancel/Check that names no transaction must touch nothing;
 *   - what a code has carried since it grew rules: a fixed amount, a per-pupil limit, a plan,
 *     a kind, the redemptions ledger a cancellation stamps, and the sweep that takes back a use
 *     an abandoned checkout is sitting on.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asc, eq, inArray, like } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import {
  type ApiResponse,
  type DbUser,
  authHeaders,
  cleanup,
  createUser,
  get,
  post,
  tokenFor,
} from "./helpers";

const { payment_orders, promo_codes, promo_redemptions, subscriptions, users } = schema;

const PAYME_KEY = "test_payme_key_not_a_real_secret";
const MERCHANT_ID = "test_merchant_id";

/** Payme always authenticates as the literal login "Paycom"; only the key matters. */
const basic = (login: string, key: string) => ({
  Authorization: `Basic ${Buffer.from(`${login}:${key}`, "utf8").toString("base64")}`,
});
const PAYME_AUTH = basic("Paycom", PAYME_KEY);

const AMOUNT_TIYIN = 24_000_000; // 240 000 so'm
const DAYS = 30;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------------------------

/**
 * `payment_orders` cascades from `users`, but `promo_codes.created_by_user_id` does not — a
 * leftover promo code would block `cleanup()` from deleting the user that created it. So the
 * orders go first, then the codes, then the users.
 */
async function cleanupPayments(): Promise<void> {
  const testUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, "%@test.com"));
  if (testUsers.length)
    await db.delete(payment_orders).where(
      inArray(
        payment_orders.user_id,
        testUsers.map((u) => u.id),
      ),
    );
  await db.delete(promo_codes).where(like(promo_codes.code, "BUNTEST%"));
}

async function reset(): Promise<void> {
  await cleanupPayments();
  await cleanup();
}

beforeEach(reset);
afterEach(reset);

type Order = typeof payment_orders.$inferSelect;

async function makeUser(email = "student@test.com"): Promise<DbUser> {
  return createUser({ email, full_name: "Test Student" });
}

/** A pending payment order, as `/payments/create` would leave it. */
async function makeOrder(
  user: DbUser,
  overrides: Partial<typeof payment_orders.$inferInsert> = {},
): Promise<Order> {
  const now = new Date().toISOString();
  const [order] = await db
    .insert(payment_orders)
    .values({
      user_id: user.id,
      plan: "BASIC",
      days: DAYS,
      amount_tiyin: AMOUNT_TIYIN,
      status: "pending",
      discount_tiyin: 0,
      created_at: now,
      updated_at: now,
      ...overrides,
    })
    .returning();
  return order!;
}

async function reload(orderId: number): Promise<Order> {
  const [row] = await db.select().from(payment_orders).where(eq(payment_orders.id, orderId));
  return row!;
}

async function subscriptionOf(userId: number) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.user_id, userId));
  return row!;
}

type Promo = typeof promo_codes.$inferSelect;

/** Every checkout refusal, whatever the reason: one answer, so a code cannot be probed. */
const PROMO_REFUSED = { detail: "Promo kod yaroqsiz yoki muddati tugagan" };

/**
 * A public admin code, written straight into the table. Some of the rows below are ones
 * `POST /promo-codes` will not write — a fixed amount at or above the price, say — and none of
 * these tests is about the admin route, so the insert is the honest way to reach them.
 * The code has to start with BUNTEST so that cleanupPayments() finds it.
 */
async function plantCode(
  overrides: Partial<typeof promo_codes.$inferInsert> & { code: string },
): Promise<Promo> {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(promo_codes)
    .values({
      discount_percent: 50,
      is_active: true,
      created_at: now,
      updated_at: now,
      ...overrides,
    })
    .returning();
  return row!;
}

async function codeRow(promoId: number): Promise<Promo> {
  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.id, promoId));
  return row!;
}

/** The redemptions ledger for one code, oldest first. */
async function ledgerOf(promoId: number) {
  return db
    .select()
    .from(promo_redemptions)
    .where(eq(promo_redemptions.promo_code_id, promoId))
    .orderBy(asc(promo_redemptions.id));
}

async function ordersOn(promoId: number): Promise<Order[]> {
  return db
    .select()
    .from(payment_orders)
    .where(eq(payment_orders.promo_code_id, promoId))
    .orderBy(asc(payment_orders.id));
}

async function checkout(
  user: DbUser,
  code: string,
  tier: "basic" | "premium" = "basic",
): Promise<ApiResponse> {
  return post("/payments/create", {
    json: { tier, promo_code: code },
    headers: authHeaders(await tokenFor(user)),
  });
}

/**
 * What any race between one pupil's checkouts on one code must leave, however the requests
 * interleave. Two at the same moment: the later cannot see the earlier's uncommitted order, so it
 * queues on the code's lock and is refused. One that starts after the other has committed
 * replaces that order instead. Either way: at least one went through, every refusal is the one
 * refusal, every 200 placed an order, exactly one of those is left to pay and holds the code's one
 * live use, and every other was cancelled with its use given back.
 */
async function expectOnePayableOrder(results: ApiResponse[], promoId: number, userId: number) {
  const placed = results.filter((r) => r.status === 200);
  expect(placed.length).toBeGreaterThan(0);
  for (const r of results.filter((r) => r.status !== 200)) {
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(PROMO_REFUSED);
  }

  const orders = await ordersOn(promoId);
  expect(orders).toHaveLength(placed.length);
  const payable = orders.filter((o) => o.status === "pending");
  expect(payable).toHaveLength(1);
  expect(orders.filter((o) => o.status !== "pending").every((o) => o.status === "cancelled")).toBe(true);

  const ledger = await ledgerOf(promoId);
  expect(ledger).toHaveLength(orders.length);
  const live = ledger.filter((r) => r.released_at === null);
  expect(live).toHaveLength(1);
  expect(live[0]!.order_id).toBe(payable[0]!.id);
  expect(live[0]!.user_id).toBe(userId);
  expect((await codeRow(promoId)).used_count).toBe(1);
}

/** Push an order's creation back in time, which is all the stale sweep looks at. */
async function backdate(orderId: number, minutes: number): Promise<void> {
  await db
    .update(payment_orders)
    .set({ created_at: new Date(Date.now() - minutes * 60_000).toISOString() })
    .where(eq(payment_orders.id, orderId));
}

// ---------------------------------------------------------------------------------------------
// JSON-RPC helpers
// ---------------------------------------------------------------------------------------------

async function rpcRaw(
  method: string,
  params: unknown,
  requestId: unknown = 1,
  headers: Record<string, string> = PAYME_AUTH,
): Promise<ApiResponse> {
  return post("/payments/payme", {
    json: { jsonrpc: "2.0", id: requestId, method, params },
    headers,
  });
}

/** One JSON-RPC call. The status line is always 200 — the protocol carries its own errors. */
async function rpc(method: string, params: unknown, requestId: unknown = 1): Promise<any> {
  const res = await rpcRaw(method, params, requestId);
  expect(res.status).toBe(200);
  return res.json();
}

async function createTxn(order: Order, txn: string): Promise<any> {
  const body = await rpc("CreateTransaction", {
    id: txn,
    time: 1,
    amount: order.amount_tiyin,
    account: { order_id: String(order.id) },
  });
  expect(body).not.toHaveProperty("error");
  return body.result;
}

// ---------------------------------------------------------------------------------------------

describe("GET /payments/status", () => {
  test("reports configuration without leaking it", async () => {
    const res = await get("/payments/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    // The free hours follow the admin's switch, which this suite does not set.
    expect([null, 24]).toContain(body.entry_trial_hours);
    // Rahmat is off in every test run (test/preload.ts); test/multicard.test.ts switches it on.
    expect(body).toEqual({
      payme_available: true,
      multicard_available: false,
      test_mode: true,
      entry_trial_hours: body.entry_trial_hours,
    });
    // Nothing resembling a credential reaches the wire.
    expect(JSON.stringify(body)).not.toContain(PAYME_KEY);
    expect(JSON.stringify(body)).not.toContain(MERCHANT_ID);
  });

  test("needs no token", async () => {
    expect((await get("/payments/status")).status).toBe(200);
  });
});

describe("POST /payments/create", () => {
  test("Standard tier price and order row", async () => {
    const user = await makeUser();
    const res = await post("/payments/create", {
      json: { tier: "basic" },
      headers: authHeaders(await tokenFor(user)),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.amount_som).toBe(359_000);

    const order = await reload(body.order_id);
    expect(order.plan).toBe("BASIC");
    expect(order.days).toBe(30);
    expect(order.amount_tiyin).toBe(35_900_000);
    expect(order.status).toBe("pending");
    expect(order.discount_tiyin).toBe(0);
    expect(order.promo_code_id).toBeNull();
  });

  test("Pro tier price and order row", async () => {
    const user = await makeUser();
    const res = await post("/payments/create", {
      json: { tier: "premium" },
      headers: authHeaders(await tokenFor(user)),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.amount_som).toBe(1_399_000);

    const order = await reload(body.order_id);
    expect(order.plan).toBe("PREMIUM");
    expect(order.days).toBe(30);
  });

  test("the checkout URL is the Payme payload, base64 with its padding", async () => {
    const user = await makeUser();
    const res = await post("/payments/create", {
      json: { tier: "basic" },
      headers: authHeaders(await tokenFor(user)),
    });
    const body = await res.json();

    const encoded = body.redirect_url.replace("https://test.paycom.uz/", "");
    expect(body.redirect_url.startsWith("https://test.paycom.uz/")).toBe(true);
    const payload = `m=${MERCHANT_ID};ac.order_id=${body.order_id};a=35900000`;
    expect(Buffer.from(encoded, "base64").toString("utf8")).toBe(payload);
    // Standard padded base64, byte for byte what Python's base64.b64encode writes: Payme's
    // checkout page rejects the URL-safe alphabet and the unpadded form. Whether a literal
    // `=` appears depends on the payload's length mod 3 — a four-digit order id needs none —
    // so the invariant to assert is the length, not a trailing character.
    expect(encoded).toBe(Buffer.from(payload, "utf8").toString("base64"));
    expect(encoded.length % 4).toBe(0);
    expect(encoded).not.toMatch(/[-_]/);
  });

  test("the free tier is not for sale", async () => {
    const user = await makeUser();
    const res = await post("/payments/create", {
      json: { tier: "free" },
      headers: authHeaders(await tokenFor(user)),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("tier must be 'basic' (Standard) or 'premium' (Pro)");
  });

  test("an unknown tier is a validation error, not a 400", async () => {
    const user = await makeUser();
    const res = await post("/payments/create", {
      json: { tier: "nonsense" },
      headers: authHeaders(await tokenFor(user)),
    });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].loc).toEqual(["body", "tier"]);
    expect(detail[0].type).toBe("enum");
  });

  test("requires auth", async () => {
    expect((await post("/payments/create", { json: { tier: "basic" } })).status).toBe(401);
  });

  describe("promo codes", () => {
    async function makePromo(
      creator: DbUser,
      overrides: Partial<typeof promo_codes.$inferInsert> = {},
    ) {
      const now = new Date().toISOString();
      const [row] = await db
        .insert(promo_codes)
        .values({
          code: "BUNTESTHALF",
          discount_percent: 50,
          is_active: true,
          created_by_user_id: creator.id,
          created_at: now,
          updated_at: now,
          ...overrides,
        })
        .returning();
      return row!;
    }

    test("discounts the flat tier price and consumes the code", async () => {
      const user = await makeUser();
      const promo = await makePromo(user);

      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "BUNTESTHALF" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      // 50% off the flat 359 000 so'm Standard price.
      expect(body.amount_som).toBe(179_500);

      const order = await reload(body.order_id);
      expect(order.plan).toBe("BASIC");
      expect(order.discount_tiyin).toBe(17_950_000);
      expect(order.amount_tiyin).toBe(17_950_000);
      expect(order.promo_code_id).toBe(promo.id);

      // The half the Python suite never checked: the code is spent, atomically, on create.
      const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo.id));
      expect(after!.used_by_user_id).toBe(user.id);
      expect(after!.used_at).not.toBeNull();
    });

    test("the code is matched case-insensitively and trimmed", async () => {
      const user = await makeUser();
      await makePromo(user);
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "  buntesthalf  " },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).amount_som).toBe(179_500);
    });

    test("a 100% code still bills the 100-tiyin floor", async () => {
      const user = await makeUser();
      await makePromo(user, { code: "BUNTESTFREE", discount_percent: 100 });
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "BUNTESTFREE" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      // Payme rejects a zero-amount transaction, so the order is 100 tiyin — 1 so'm.
      expect(body.amount_som).toBe(1);
      expect((await reload(body.order_id)).amount_tiyin).toBe(100);
    });

    test("an unknown code is refused in Uzbek", async () => {
      const user = await makeUser();
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "BUNTESTNOPE" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe("Promo kod yaroqsiz yoki muddati tugagan");
    });

    test("an already-spent code is refused", async () => {
      const user = await makeUser();
      await makePromo(user, { used_by_user_id: user.id, used_at: new Date().toISOString() });
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "BUNTESTHALF" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(400);
    });

    test("an inactive code is refused", async () => {
      const user = await makeUser();
      await makePromo(user, { is_active: false });
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "BUNTESTHALF" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(400);
    });

    test("an expired code is refused, an undated one is not", async () => {
      const user = await makeUser();
      const token = authHeaders(await tokenFor(user));
      await makePromo(user, {
        code: "BUNTESTOLD",
        expires_at: new Date(Date.now() - DAY_MS).toISOString(),
      });
      expect(
        (await post("/payments/create", { json: { tier: "basic", promo_code: "BUNTESTOLD" }, headers: token }))
          .status,
      ).toBe(400);

      await makePromo(user, { code: "BUNTESTOPEN", expires_at: null });
      expect(
        (await post("/payments/create", { json: { tier: "basic", promo_code: "BUNTESTOPEN" }, headers: token }))
          .status,
      ).toBe(200);
    });

    test("an empty promo_code is ignored rather than refused", async () => {
      const user = await makeUser();
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: "" },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).amount_som).toBe(359_000);
    });

    test("a null promo_code is ignored", async () => {
      const user = await makeUser();
      const res = await post("/payments/create", {
        json: { tier: "basic", promo_code: null },
        headers: authHeaders(await tokenFor(user)),
      });
      expect(res.status).toBe(200);
    });

    test("two racing checkouts on the same code leave one order to pay", async () => {
      const user = await makeUser();
      const promo = await makePromo(user);
      const token = authHeaders(await tokenFor(user));

      const results = await Promise.all([
        post("/payments/create", { json: { tier: "basic", promo_code: "BUNTESTHALF" }, headers: token }),
        post("/payments/create", { json: { tier: "basic", promo_code: "BUNTESTHALF" }, headers: token }),
      ]);
      await expectOnePayableOrder(results, promo.id, user.id);
    });

    /**
     * `max_uses` moves the guarantee from `used_by_user_id IS NULL` to
     * `used_count < max_uses`, and checkEligibility() is the one place both are judged, so the
     * routes that can spend a code cannot disagree. These are the cases that would let a capped
     * code be spent more times than an admin allowed.
     */
    describe("a cap an admin set", () => {
      // A different pupil each time — makeUser() defaults to one fixed address, and the point
      // of a cap is that it counts people rather than one person's attempts.
      async function spend(code: string, who: string) {
        const pupil = await makeUser(`${who}@test.com`);
        return post("/payments/create", {
          json: { tier: "basic", promo_code: code },
          headers: authHeaders(await tokenFor(pupil)),
        });
      }

      test("three different pupils spend a code capped at three, the fourth cannot", async () => {
        const admin = await makeUser();
        await makePromo(admin, { code: "BUNTESTCAP3", max_uses: 3 });

        for (let i = 0; i < 3; i++) {
          const res = await spend("BUNTESTCAP3", `cap3-${i}`);
          expect(res.status).toBe(200);
          // Every one of them gets the discount, not just the first.
          expect((await res.json()).amount_som).toBe(179_500);
        }
        expect((await spend("BUNTESTCAP3", "cap3-late")).status).toBe(400);

        const [after] = await db
          .select()
          .from(promo_codes)
          .where(eq(promo_codes.code, "BUNTESTCAP3"));
        expect(after!.used_count).toBe(3);
        // Still written on a capped code: it is the most recent redeemer, which is all the
        // admin roster can show without a redemptions table to join against.
        expect(after!.used_by_user_id).not.toBeNull();
      });

      test("a cap of one behaves exactly like an uncapped code", async () => {
        const admin = await makeUser();
        await makePromo(admin, { code: "BUNTESTCAP1", max_uses: 1 });
        expect((await spend("BUNTESTCAP1", "cap1-a")).status).toBe(200);
        expect((await spend("BUNTESTCAP1", "cap1-b")).status).toBe(400);
      });

      test("an uncapped code is still single-use, whatever its counter says", async () => {
        // The counter exists on every row now. It must not become a second way in for a code
        // whose cap is null — there `used_by_user_id IS NULL` is still the only guard.
        const admin = await makeUser();
        await makePromo(admin, {
          code: "BUNTESTNOCAP",
          max_uses: null,
          used_count: 0,
          used_by_user_id: admin.id,
          used_at: new Date().toISOString(),
        });
        expect((await spend("BUNTESTNOCAP", "nocap")).status).toBe(400);
      });

      test("four checkouts racing for two uses produce exactly two orders", async () => {
        const admin = await makeUser();
        await makePromo(admin, { code: "BUNTESTCAPRACE", max_uses: 2 });
        const pupils = await Promise.all(
          ["a", "b", "c", "d"].map((n) => makeUser(`caprace-${n}@test.com`)),
        );
        const headers = await Promise.all(
          pupils.map(async (p) => authHeaders(await tokenFor(p))),
        );

        const results = await Promise.all(
          headers.map((h) =>
            post("/payments/create", {
              json: { tier: "basic", promo_code: "BUNTESTCAPRACE" },
              headers: h,
            }),
          ),
        );
        // Read-then-write without a lock would let all four see used_count 0 and all four
        // through. The checkout locks the code row before judging it, so each loser queues
        // behind a winner and reads the count that winner committed.
        expect(results.map((r) => r.status).sort()).toEqual([200, 200, 400, 400]);

        const [after] = await db
          .select()
          .from(promo_codes)
          .where(eq(promo_codes.code, "BUNTESTCAPRACE"));
        expect(after!.used_count).toBe(2);
      });
    });

    describe("a fixed amount off", () => {
      test("50 000 so'm off Standard charges 309 000 so'm", async () => {
        const user = await makeUser();
        // A fixed code stores discount_percent 0, so anything that priced by the percent alone
        // would bill the full 359 000. The amount column is the only thing that can get this right.
        const promo = await plantCode({
          code: "BUNTESTFIXED",
          discount_percent: 0,
          discount_amount_tiyin: 5_000_000,
        });

        const res = await checkout(user, "BUNTESTFIXED");
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.amount_som).toBe(309_000);

        const order = await reload(body.order_id);
        expect(order.amount_tiyin).toBe(30_900_000);
        expect(order.discount_tiyin).toBe(5_000_000);
        expect(order.promo_code_id).toBe(promo.id);
        // What the gateway actually charges is the `a=` in the checkout URL, not amount_som.
        const encoded = body.redirect_url.replace("https://test.paycom.uz/", "");
        expect(Buffer.from(encoded, "base64").toString("utf8")).toBe(
          `m=${MERCHANT_ID};ac.order_id=${order.id};a=30900000`,
        );
      });

      test("an amount at or above the price still bills the 100-tiyin floor", async () => {
        // The admin route refuses to create this row, because a fixed amount that swallows the
        // whole price is a free plan dressed as a discount. It can still exist — an edit to the
        // price list, or a hand-written row — and the checkout must not send Payme a zero or a
        // negative amount when it does.
        const user = await makeUser();
        await plantCode({
          code: "BUNTESTFIXEDFLOOR",
          discount_percent: 0,
          discount_amount_tiyin: 50_000_000,
        });

        const res = await checkout(user, "BUNTESTFIXEDFLOOR");
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.amount_som).toBe(1);

        const order = await reload(body.order_id);
        expect(order.amount_tiyin).toBe(100);
        // The recorded discount is capped at the price, not copied from the code.
        expect(order.discount_tiyin).toBe(35_900_000);
      });
    });

    describe("racing checkouts", () => {
      test("five taps from one pupil on a per-pupil limit of one leave one order to pay", async () => {
        // The cap has nine uses to spare, so the only thing that can refuse a tap is the per-pupil
        // count — and that is a count over promo_redemptions, a different table, which no single
        // UPDATE on the code row can re-check soundly under a race. What makes it hold is the lock
        // on the code row: a tap that started before the one ahead of it committed queues behind
        // it and counts the ledger row it committed. A tap that started after replaces that order
        // instead — so however the five interleave, one order is left to pay.
        const user = await makeUser();
        const promo = await plantCode({ code: "BUNTESTPERUSER", max_uses: 10, per_user_limit: 1 });
        const headers = authHeaders(await tokenFor(user));

        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            post("/payments/create", {
              json: { tier: "basic", promo_code: "BUNTESTPERUSER" },
              headers,
            }),
          ),
        );
        await expectOnePayableOrder(results, promo.id, user.id);
      });

      test("six pupils racing for three uses leave three orders, three ledger rows and a count of three", async () => {
        // Six, one more than the default pool of five connections, so at least one checkout
        // waits for a connection while the others wait on the code's lock. The lock holder never
        // needs a second connection, so that queue drains rather than deadlocking.
        const promo = await plantCode({ code: "BUNTESTSIXRACE", max_uses: 3 });
        const pupils = await Promise.all(
          ["a", "b", "c", "d", "e", "f"].map((n) => makeUser(`sixrace-${n}@test.com`)),
        );
        const headers = await Promise.all(pupils.map(async (p) => authHeaders(await tokenFor(p))));

        const results = await Promise.all(
          headers.map((h) =>
            post("/payments/create", {
              json: { tier: "basic", promo_code: "BUNTESTSIXRACE" },
              headers: h,
            }),
          ),
        );
        expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 400, 400, 400]);

        expect((await codeRow(promo.id)).used_count).toBe(3);
        const winners = pupils.filter((_, i) => results[i]!.status === 200).map((p) => p.id);
        const orders = await ordersOn(promo.id);
        expect(orders.map((o) => o.user_id).sort()).toEqual([...winners].sort());
        // The counter and the ledger are written together under the lock, so they cannot drift:
        // one live row per winner, each pointing at that winner's own order.
        const live = (await ledgerOf(promo.id)).filter((r) => r.released_at === null);
        expect(live).toHaveLength(3);
        expect(live.map((r) => r.user_id).sort()).toEqual([...winners].sort());
        expect(live.map((r) => r.order_id).sort()).toEqual(orders.map((o) => o.id).sort());
      });
    });

    describe("what a code may be spent on", () => {
      test("a Pro-only code at the Standard checkout gets the one generic refusal", async () => {
        // /validate is allowed to say "this code is for Pro", because it only says so once
        // everything else has passed. The checkout is not: its 400 is the same sentence for every
        // reason, so the pupil is sent back to the page that can explain.
        const user = await makeUser();
        const promo = await plantCode({ code: "BUNTESTPROONLY", scope: "premium", max_uses: 5 });

        const res = await checkout(user, "BUNTESTPROONLY", "basic");
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual(PROMO_REFUSED);
        expect((await codeRow(promo.id)).used_count).toBe(0);
        expect(await ledgerOf(promo.id)).toHaveLength(0);
        expect(await ordersOn(promo.id)).toHaveLength(0);

        // The same pupil, the same code, the plan it was made for.
        const pro = await checkout(user, "BUNTESTPROONLY", "premium");
        expect(pro.status).toBe(200);
        expect((await pro.json()).amount_som).toBe(699_500);
      });

      test("a trial code cannot be spent at checkout", async () => {
        // A trial code stores discount_percent 100, which is how the old clients show it. Priced
        // by that column it would sell a month of the plan for 1 so'm on a code meant for a free
        // week. Its own pupil holding it changes nothing: the kind is checked before the owner.
        const user = await makeUser();
        const promo = await plantCode({
          code: "BUNTESTTRIAL",
          kind: "trial",
          discount_percent: 100,
          duration_days: 7,
          owner_user_id: user.id,
        });

        const res = await checkout(user, "BUNTESTTRIAL");
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual(PROMO_REFUSED);
        expect((await codeRow(promo.id)).used_count).toBe(0);
        expect(await ledgerOf(promo.id)).toHaveLength(0);
        expect(await ordersOn(promo.id)).toHaveLength(0);
      });
    });

    /**
     * The use is spent when the order is placed, not when it is paid, so a pupil who opens the
     * Payme page and walks away would hold it for ever: Payme only cancels a transaction it
     * created, and an abandoned order never got one. The next checkout on the same code takes
     * such a use back: from the same pupil at once, from anybody else once the order is thirty
     * minutes old. These pin both edges of that — what is swept, and what must not be.
     */
    describe("the sweep of unpaid orders", () => {
      test("an order abandoned for over half an hour gives its use to the next pupil", async () => {
        const first = await makeUser("stale-a@test.com");
        const second = await makeUser("stale-b@test.com");
        const promo = await plantCode({ code: "BUNTESTSTALE" }); // uncapped: one use in all

        const abandoned = (await (await checkout(first, "BUNTESTSTALE")).json()).order_id;
        await backdate(abandoned, 31);

        const res = await checkout(second, "BUNTESTSTALE");
        expect(res.status).toBe(200);

        const swept = await reload(abandoned);
        expect(swept.status).toBe("cancelled");
        expect(swept.payme_transaction_id).toBeNull();

        const ledger = await ledgerOf(promo.id);
        expect(ledger).toHaveLength(2);
        expect(ledger[0]!.order_id).toBe(abandoned);
        expect(ledger[0]!.released_at).not.toBeNull();
        expect(ledger[1]!.user_id).toBe(second.id);
        expect(ledger[1]!.released_at).toBeNull();

        const after = await codeRow(promo.id);
        expect(after.used_count).toBe(1);
        expect(after.used_by_user_id).toBe(second.id);

        // The first pupil comes back to the Payme tab and pays. Too late: their use now belongs
        // to somebody else, so the order must refuse the transaction rather than bind to it.
        const late = await rpc("CreateTransaction", {
          id: "txn_stale_late",
          time: 1,
          amount: swept.amount_tiyin,
          account: { order_id: String(abandoned) },
        });
        expect(late.error.code).toBe(-31008);
        expect((await reload(abandoned)).payme_transaction_id).toBeNull();
      });

      test("a pupil's own unpaid order is replaced by their next checkout, however fresh", async () => {
        // The use is spent when the order is placed. Without this, a pupil who closed the Payme
        // page would be refused their own code for half an hour — told it was invalid when they
        // had never paid with it.
        const pupil = await makeUser("fresh-a@test.com");
        const promo = await plantCode({ code: "BUNTESTFRESH" }); // uncapped: one use in all

        const first = (await (await checkout(pupil, "BUNTESTFRESH")).json()).order_id;
        const again = await checkout(pupil, "BUNTESTFRESH");
        expect(again.status).toBe(200);
        const second = (await again.json()).order_id;
        expect(second).not.toBe(first);

        const replaced = await reload(first);
        expect(replaced.status).toBe("cancelled");
        expect((await reload(second)).status).toBe("pending");
        const ledger = await ledgerOf(promo.id);
        expect(ledger.map((r) => [r.order_id, r.released_at === null])).toEqual([
          [first, false],
          [second, true],
        ]);
        const after = await codeRow(promo.id);
        expect(after.used_count).toBe(1);
        expect(after.used_by_user_id).toBe(pupil.id);

        // The Payme tab opened for the first order can no longer be paid.
        const late = await rpc("CreateTransaction", {
          id: "txn_replaced",
          time: 1,
          amount: replaced.amount_tiyin,
          account: { order_id: String(first) },
        });
        expect(late.error.code).toBe(-31008);
      });

      test("somebody else's unpaid order keeps the code for half an hour", async () => {
        const first = await makeUser("fresh-b@test.com");
        const second = await makeUser("fresh-c@test.com");
        const promo = await plantCode({ code: "BUNTESTFRESHB" });

        const orderId = (await (await checkout(first, "BUNTESTFRESHB")).json()).order_id;

        // A minute before the cutoff.
        await backdate(orderId, 29);
        const other = await checkout(second, "BUNTESTFRESHB");
        expect(other.status).toBe(400);
        expect(await other.json()).toEqual(PROMO_REFUSED);

        expect((await reload(orderId)).status).toBe("pending");
        const ledger = await ledgerOf(promo.id);
        expect(ledger).toHaveLength(1);
        expect(ledger[0]!.released_at).toBeNull();
        const after = await codeRow(promo.id);
        expect(after.used_count).toBe(1);
        expect(after.used_by_user_id).toBe(first.id);
      });

      test("a pupil's own order Payme already holds a transaction for is not replaced", async () => {
        // They may be on the Payme page typing their card number. If they never pay, Payme
        // cancels the transaction itself, and that gives the use back.
        const pupil = await makeUser("fresh-d@test.com");
        const promo = await plantCode({ code: "BUNTESTMINE" });

        const orderId = (await (await checkout(pupil, "BUNTESTMINE")).json()).order_id;
        await createTxn(await reload(orderId), "txn_mine_in_flight");

        const again = await checkout(pupil, "BUNTESTMINE");
        expect(again.status).toBe(400);
        expect(await again.json()).toEqual(PROMO_REFUSED);
        expect(await ordersOn(promo.id)).toHaveLength(1);
        expect((await reload(orderId)).status).toBe("pending");

        const performed = await rpc("PerformTransaction", { id: "txn_mine_in_flight" });
        expect(performed.result.state).toBe(2);
      });

      test("an old order Payme already holds a transaction for is not swept", async () => {
        // Age alone is not abandonment. Once CreateTransaction has bound the order, Payme owns
        // its fate and will Perform or Cancel it; sweeping it here would take back a use from a
        // pupil whose money may already be on its way.
        const first = await makeUser("held-a@test.com");
        const second = await makeUser("held-b@test.com");
        const promo = await plantCode({ code: "BUNTESTHELD" });

        const orderId = (await (await checkout(first, "BUNTESTHELD")).json()).order_id;
        await createTxn(await reload(orderId), "txn_held_by_payme");
        await backdate(orderId, 31);

        const res = await checkout(second, "BUNTESTHELD");
        expect(res.status).toBe(400);

        const held = await reload(orderId);
        expect(held.status).toBe("pending");
        expect(held.payme_transaction_id).toBe("txn_held_by_payme");
        expect((await ledgerOf(promo.id))[0]!.released_at).toBeNull();
        expect((await codeRow(promo.id)).used_count).toBe(1);

        // And the slow payer still gets what they paid for.
        const performed = await rpc("PerformTransaction", { id: "txn_held_by_payme" });
        expect(performed.result.state).toBe(2);
      });
    });
  });
});

describe("webhook auth", () => {
  test("a missing Authorization header is rejected", async () => {
    const res = await post("/payments/payme", {
      json: { jsonrpc: "2.0", id: 1, method: "CheckPerformTransaction", params: {} },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.error.code).toBe(-32504);
    // The one error that does not echo the caller's id.
    expect(body.id).toBeNull();
  });

  test("a wrong key is rejected", async () => {
    const res = await rpcRaw("CheckPerformTransaction", {}, 1, basic("Paycom", "wrong_key"));
    expect((await res.json()).error.code).toBe(-32504);
  });

  test("a non-Basic scheme is rejected", async () => {
    const res = await rpcRaw("CheckPerformTransaction", {}, 1, { Authorization: `Bearer ${PAYME_KEY}` });
    expect((await res.json()).error.code).toBe(-32504);
  });

  test("garbage after 'Basic ' is rejected without raising", async () => {
    const res = await rpcRaw("CheckPerformTransaction", {}, 1, { Authorization: "Basic !!!not-base64!!!" });
    expect(res.status).toBe(200);
    expect((await res.json()).error.code).toBe(-32504);
  });

  /*
   * The gateway's own tooling probes a callback with bodies the merchant did not expect. An
   * unhandled throw here answers the byte-exact plain-text `Internal Server Error`, which
   * Payme reads as a broken merchant — and, because FAULT_STATUSES is exactly {500}, also
   * composes a Telegram crash alert for every probe.
   */
  test("a body that is not JSON answers a JSON-RPC parse error, not a 500", async () => {
    const res = await post("/payments/payme", { headers: PAYME_AUTH, raw: "not json at all" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json();
    expect(body.error.code).toBe(-32700);
    expect(body.id).toBeNull();
  });

  test("a JSON body that is not an object names no method rather than throwing", async () => {
    for (const raw of ["[1,2,3]", '"hello"', "null", "7"]) {
      const res = await post("/payments/payme", { headers: PAYME_AUTH, raw });
      expect(res.status).toBe(200);
      expect((await res.json()).error.code).toBe(-32300);
    }
  });

  test("an empty body is a parse error, not a crash", async () => {
    const res = await post("/payments/payme", { headers: PAYME_AUTH, raw: "" });
    expect(res.status).toBe(200);
    expect((await res.json()).error.code).toBe(-32700);
  });

  test("the login half is ignored — only the key is compared", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc(
      "CheckPerformTransaction",
      { account: { order_id: String(order.id) }, amount: AMOUNT_TIYIN },
      1,
    );
    expect(body.result).toEqual({ allow: true });

    // A completely different login, same key: still authenticated.
    const res = await rpcRaw(
      "CheckPerformTransaction",
      { account: { order_id: String(order.id) }, amount: AMOUNT_TIYIN },
      1,
      basic("anyone-at-all", PAYME_KEY),
    );
    expect((await res.json()).result).toEqual({ allow: true });
  });

  describe("the development fallback", () => {
    // Restored by hand: `settings` is a plain object shared by the whole test process.
    const realKey = settings.payme_key;
    const realEnv = settings.environment;
    afterEach(() => {
      settings.payme_key = realKey;
      settings.environment = realEnv;
    });

    test("with no key configured, any Basic header passes in development", async () => {
      settings.payme_key = "";
      settings.environment = "development";
      const res = await rpcRaw("NoSuchMethod", {}, 1, basic("x", "y"));
      expect((await res.json()).error.code).toBe(-32300);
    });

    test("and is closed in production", async () => {
      settings.payme_key = "";
      settings.environment = "production";
      const res = await rpcRaw("NoSuchMethod", {}, 1, basic("x", "y"));
      expect((await res.json()).error.code).toBe(-32504);
    });
  });
});

describe("CheckPerformTransaction", () => {
  test("allows a pending order for the right amount", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: String(order.id) },
      amount: AMOUNT_TIYIN,
    });
    expect(body.result).toEqual({ allow: true });
  });

  test("no account named", async () => {
    const body = await rpc("CheckPerformTransaction", { amount: AMOUNT_TIYIN });
    expect(body.error.code).toBe(-31050);
    expect(body.error.message.en).toBe("Order not found");
  });

  test("unknown order", async () => {
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: "999999999" },
      amount: AMOUNT_TIYIN,
    });
    expect(body.error.code).toBe(-31050);
  });

  test("a non-numeric order id is 'not found', not a crash", async () => {
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: "abc" },
      amount: AMOUNT_TIYIN,
    });
    expect(body.error.code).toBe(-31050);
  });

  test("wrong amount", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: String(order.id) },
      amount: 1,
    });
    expect(body.error.code).toBe(-31001);
    expect(body.error.message.en).toBe("Wrong amount");
  });

  test("a missing amount is a wrong amount", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CheckPerformTransaction", { account: { order_id: String(order.id) } });
    expect(body.error.code).toBe(-31001);
  });

  test("an already paid order", async () => {
    const user = await makeUser();
    const order = await makeOrder(user, { status: "paid" });
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: String(order.id) },
      amount: AMOUNT_TIYIN,
    });
    expect(body.error.code).toBe(-31050);
    expect(body.error.message.en).toBe("Order already paid");
  });

  test("a cancelled order is not payable (deviation 5)", async () => {
    // The Python said `allow: true` here. A cancelled order has given its promo use back, so
    // telling Payme it may be paid is telling it something false.
    const user = await makeUser();
    const order = await makeOrder(user, { status: "cancelled" });
    const body = await rpc("CheckPerformTransaction", {
      account: { order_id: String(order.id) },
      amount: AMOUNT_TIYIN,
    });
    expect(body.error.code).toBe(-31008);
    expect(body.error.message.en).toBe("Transaction cancelled");
  });
});

describe("CreateTransaction", () => {
  test("returns state 1", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const result = await createTxn(order, "txn_create_1");
    expect(result.state).toBe(1);
    expect(result.transaction).toBe("txn_create_1");
    expect(result.create_time).toBeGreaterThan(0);

    const stored = await reload(order.id);
    expect(stored.payme_transaction_id).toBe("txn_create_1");
    expect(stored.payme_state).toBe(1);
    expect(stored.payme_create_time_ms).toBe(result.create_time);
  });

  test("a repeat create returns an identical create_time", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const first = await createTxn(order, "txn_create_2");
    await Bun.sleep(5); // a fresh clock would differ by now
    const second = await createTxn(order, "txn_create_2");
    expect(second).toEqual(first);
  });

  test("wrong amount is rejected", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CreateTransaction", {
      id: "txn_bad_amount",
      amount: 1,
      account: { order_id: String(order.id) },
    });
    expect(body.error.code).toBe(-31001);
  });

  test("unknown order is rejected", async () => {
    const body = await rpc("CreateTransaction", {
      id: "txn_no_order",
      amount: AMOUNT_TIYIN,
      account: { order_id: "999999999" },
    });
    expect(body.error.code).toBe(-31050);
  });

  test("a second transaction id on a live order is refused", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_first");
    const body = await rpc("CreateTransaction", {
      id: "txn_second",
      amount: AMOUNT_TIYIN,
      account: { order_id: String(order.id) },
    });
    expect(body.error.code).toBe(-31099);
  });

  test("a cancelled order reports -31008, even for a different transaction id", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_cancel_order");
    await rpc("CancelTransaction", { id: "txn_cancel_order", reason: 3 });

    // The cancelled check runs before the already-has-a-transaction check. Swapping the two
    // would answer -31099 here, which is a different sandbox result.
    const body = await rpc("CreateTransaction", {
      id: "txn_different",
      amount: AMOUNT_TIYIN,
      account: { order_id: String(order.id) },
    });
    expect(body.error.code).toBe(-31008);
  });

  test("naming no transaction creates nothing (deviation from the Python)", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CreateTransaction", {
      amount: AMOUNT_TIYIN,
      account: { order_id: String(order.id) },
    });
    expect(body.error.code).toBe(-32602);

    const stored = await reload(order.id);
    expect(stored.payme_transaction_id).toBeNull();
    expect(stored.payme_state).toBeNull();
    expect(stored.status).toBe("pending");
  });
});

describe("PerformTransaction", () => {
  test("grants the order's tier for 30 days", async () => {
    const user = await makeUser();
    const order = await makeOrder(user, { plan: "PREMIUM", amount_tiyin: 1_399_000 * 100 });
    const txn = "txn_premium_perform";
    await createTxn(order, txn);

    const before = Date.now();
    const result = (await rpc("PerformTransaction", { id: txn })).result;
    expect(result.state).toBe(2);
    expect(result.transaction).toBe(txn);
    expect(result.perform_time).toBeGreaterThanOrEqual(before);

    const sub = await subscriptionOf(user.id);
    expect(sub.plan).toBe("PREMIUM");
    expect(sub.status).toBe("ACTIVE");
    expect(sub.payment_provider).toBe("payme");
    expect(sub.payment_reference).toBe(txn);
    const granted = new Date(sub.expires_at!).getTime() - before;
    expect(granted).toBeGreaterThan((DAYS - 1) * DAY_MS);

    const stored = await reload(order.id);
    expect(stored.status).toBe("paid");
    expect(stored.payme_state).toBe(2);
  });

  test("extends an expiry that is still in the future rather than replacing it", async () => {
    const user = await makeUser();
    const future = new Date(Date.now() + 10 * DAY_MS);
    await db
      .update(subscriptions)
      .set({ plan: "BASIC", status: "ACTIVE", expires_at: future.toISOString() })
      .where(eq(subscriptions.user_id, user.id));

    const order = await makeOrder(user);
    await createTxn(order, "txn_extend");
    await rpc("PerformTransaction", { id: "txn_extend" });

    const sub = await subscriptionOf(user.id);
    // The 30 days stack on top of the 10 that were left, not over them.
    expect(new Date(sub.expires_at!).getTime() - future.getTime()).toBe(DAYS * DAY_MS);
  });

  test("a repeat perform replays the stored perform_time", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_perform_repeat");
    const first = (await rpc("PerformTransaction", { id: "txn_perform_repeat" })).result;
    await Bun.sleep(5);
    const second = (await rpc("PerformTransaction", { id: "txn_perform_repeat" })).result;
    expect(second).toEqual(first);
  });

  test("a repeat perform does not grant a second month", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_perform_once");
    await rpc("PerformTransaction", { id: "txn_perform_once" });
    const afterFirst = (await subscriptionOf(user.id)).expires_at;
    await rpc("PerformTransaction", { id: "txn_perform_once" });
    expect((await subscriptionOf(user.id)).expires_at).toBe(afterFirst);
  });

  /*
   * The repeat above is sequential, and sequential is the easy case. Payme retries a callback
   * it has not had an answer to, so two Performs for one transaction id genuinely overlap.
   * Read-the-row-then-test-in-JavaScript-then-write lets both callers see `pending`, and both
   * add thirty days to the same subscription — a free month per retry, which is why the
   * `status <> 'paid'` predicate has to live inside the UPDATE rather than in an `if` above it.
   *
   * HONEST LIMIT OF THIS TEST. It is a smoke test, not a proof. Against a local Postgres the
   * first call usually commits before the second one reads, so the interleaving it is written
   * for does not reliably occur: run against the unguarded version it was measured to fail
   * roughly one run in three. It cannot produce a false failure — with the predicate in place
   * it passes every time — so it is kept for the invariants it does pin (every answer reports
   * state 2, every answer reports the same perform_time, exactly one month is granted). The
   * guard itself is justified by the shape of the code, not by this test going green.
   */
  test("concurrent performs grant one month and agree on perform_time", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_perform_race");

    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) => rpc("PerformTransaction", { id: "txn_perform_race" }, i)),
    );

    for (const answer of answers) expect(answer.result.state).toBe(2);
    const times = new Set(answers.map((a) => a.result.perform_time));
    expect(times.size).toBe(1);

    // One month from now, not two. The fixture's subscription has already expired, so the
    // grant runs from `now`, and a double-credit would land sixty days out instead of thirty.
    const after = new Date((await subscriptionOf(user.id)).expires_at!).getTime();
    expect(Math.abs(after - (Date.now() + DAYS * DAY_MS))).toBeLessThan(60_000);
  });

  test("unknown transaction", async () => {
    const body = await rpc("PerformTransaction", { id: "nope" });
    expect(body.error.code).toBe(-31003);
    expect(body.error.message.en).toBe("Transaction not found");
  });

  test("a cancelled transaction cannot be performed", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_cancel_then_perform");
    await rpc("CancelTransaction", { id: "txn_cancel_then_perform", reason: 3 });
    const body = await rpc("PerformTransaction", { id: "txn_cancel_then_perform" });
    expect(body.error.code).toBe(-31008);
  });

  test("a cancel that lands between the perform's read and its claim wins", async () => {
    // The perform reads the order as pending, then its claim queues on a lock this test holds
    // while the order is cancelled underneath it. The claim must re-check the row it finally
    // locks and pay nothing: the cancel has already given the order's promo use back.
    const user = await makeUser();
    const order = await makeOrder(user);
    const txn = "txn_perform_vs_cancel";
    await createTxn(order, txn);
    const subBefore = await subscriptionOf(user.id);

    let lockHeld!: () => void;
    const held = new Promise<void>((resolve) => (lockHeld = resolve));
    let letGo!: () => void;
    const released = new Promise<void>((resolve) => (letGo = resolve));
    const canceller = db.transaction(async (tx) => {
      await tx.select().from(payment_orders).where(eq(payment_orders.id, order.id)).for("update");
      lockHeld();
      await released;
      await tx
        .update(payment_orders)
        .set({ status: "cancelled", payme_state: -1, payme_cancel_time_ms: Date.now() })
        .where(eq(payment_orders.id, order.id));
    });
    await held;

    const performing = rpc("PerformTransaction", { id: txn });
    // Long enough for the perform to read the row and queue on the lock. Too short only means
    // it reads the cancelled row instead, which answers the same.
    await Bun.sleep(300);
    letGo();
    await canceller;

    const body = await performing;
    expect(body.error.code).toBe(-31008);
    expect(body.error.message.en).toBe("Transaction cancelled");
    const stored = await reload(order.id);
    expect(stored.status).toBe("cancelled");
    expect(stored.payme_perform_time_ms).toBeNull();
    const subAfter = await subscriptionOf(user.id);
    expect(subAfter.plan).toBe(subBefore.plan);
    expect(subAfter.expires_at).toBe(subBefore.expires_at);
  });

  test("naming no transaction pays out nothing (the Python granted a free month here)", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const subBefore = await subscriptionOf(user.id);

    for (const params of [{}, { id: "" }, { id: null }]) {
      const body = await rpc("PerformTransaction", params);
      expect(body.error.code).toBe(-31003);
    }

    // The pending order is untouched and no subscription was granted. In FastAPI this same
    // request compiled to `WHERE payme_transaction_id IS NULL`, matched this very row, and
    // paid it out.
    const stored = await reload(order.id);
    expect(stored.status).toBe("pending");
    expect(stored.payme_state).toBeNull();
    const subAfter = await subscriptionOf(user.id);
    expect(subAfter.plan).toBe(subBefore.plan);
    expect(subAfter.expires_at).toBe(subBefore.expires_at);
  });
});

describe("CancelTransaction", () => {
  test("a repeat cancel replays the stored result", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_cancel_repeat");

    const first = (await rpc("CancelTransaction", { id: "txn_cancel_repeat", reason: 3 })).result;
    await Bun.sleep(5);
    const second = (await rpc("CancelTransaction", { id: "txn_cancel_repeat", reason: 3 })).result;

    expect(second).toEqual(first);
    expect(first.state).toBe(-1);
    // Not luck-of-the-clock: the replay comes from the stored column.
    const stored = await reload(order.id);
    expect(second.cancel_time).toBe(stored.payme_cancel_time_ms);
    expect(stored.payme_cancel_reason).toBe(3);
    expect(stored.status).toBe("cancelled");
  });

  test("check after cancel matches the cancel", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const created = await createTxn(order, "txn_cancel_then_check");
    const cancelled = (await rpc("CancelTransaction", { id: "txn_cancel_then_check", reason: 3 }))
      .result;

    const checked = (await rpc("CheckTransaction", { id: "txn_cancel_then_check" })).result;
    expect(checked.cancel_time).toBe(cancelled.cancel_time);
    expect(checked.create_time).toBe(created.create_time);
    expect(checked.state).toBe(-1);
    expect(checked.reason).toBe(3);
    expect(checked.perform_time).toBe(0);
  });

  test("an absent reason round-trips as null, never as 0", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_cancel_no_reason");
    await rpc("CancelTransaction", { id: "txn_cancel_no_reason" });

    const checked = (await rpc("CheckTransaction", { id: "txn_cancel_no_reason" })).result;
    expect(checked.reason).toBeNull();
  });

  test("unknown transaction", async () => {
    const body = await rpc("CancelTransaction", { id: "nope", reason: 3 });
    expect(body.error.code).toBe(-31003);
  });

  test("a cancellation releases the promo code for reuse", async () => {
    const user = await makeUser();
    const now = new Date().toISOString();
    const [promo] = await db
      .insert(promo_codes)
      .values({
        code: "BUNTESTREFUND",
        discount_percent: 50,
        is_active: true,
        used_by_user_id: user.id,
        used_at: now,
        created_by_user_id: user.id,
        created_at: now,
        updated_at: now,
      })
      .returning();
    const order = await makeOrder(user, { promo_code_id: promo!.id, discount_tiyin: 100 });
    await createTxn(order, "txn_promo_release");

    await rpc("CancelTransaction", { id: "txn_promo_release", reason: 3 });

    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo!.id));
    expect(after!.used_by_user_id).toBeNull();
    expect(after!.used_at).toBeNull();
  });

  test("a cancellation gives back one of a capped code's uses", async () => {
    // The release used to only null used_by_user_id. On a capped code that column decides
    // nothing — leave the counter alone and a cancelled order silently burns a use for ever.
    const user = await makeUser();
    const now = new Date().toISOString();
    const [promo] = await db
      .insert(promo_codes)
      .values({
        code: "BUNTESTCAPREFUND",
        discount_percent: 50,
        is_active: true,
        max_uses: 5,
        used_count: 3,
        used_by_user_id: user.id,
        used_at: now,
        created_by_user_id: user.id,
        created_at: now,
        updated_at: now,
      })
      .returning();
    const order = await makeOrder(user, { promo_code_id: promo!.id, discount_tiyin: 100 });
    await createTxn(order, "txn_capped_release");

    await rpc("CancelTransaction", { id: "txn_capped_release", reason: 3 });

    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo!.id));
    expect(after!.used_count).toBe(2);
    expect(after!.used_by_user_id).toBeNull();
  });

  test("releasing a code that was never counted cannot drive it below zero", async () => {
    const user = await makeUser();
    const now = new Date().toISOString();
    const [promo] = await db
      .insert(promo_codes)
      .values({
        code: "BUNTESTZERORELEASE",
        discount_percent: 50,
        is_active: true,
        max_uses: 2,
        used_count: 0,
        created_by_user_id: user.id,
        created_at: now,
        updated_at: now,
      })
      .returning();
    const order = await makeOrder(user, { promo_code_id: promo!.id, discount_tiyin: 100 });
    await createTxn(order, "txn_zero_release");

    await rpc("CancelTransaction", { id: "txn_zero_release", reason: 3 });

    // GREATEST(0 - 1, 0). A negative counter would hand out a use nobody ever spent.
    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo!.id));
    expect(after!.used_count).toBe(0);
  });

  test("a cancelled checkout stamps its ledger row and the same pupil can spend the code again", async () => {
    // An uncapped code with the default per-pupil limit of one, so two separate guards stand
    // between this pupil and a second spend: used_by_user_id on the code, and their live row in
    // the ledger. A release that cleared only one of them would still refuse them below.
    const user = await makeUser();
    const promo = await plantCode({ code: "BUNTESTRELEASE" });

    const orderId = (await (await checkout(user, "BUNTESTRELEASE")).json()).order_id;
    await createTxn(await reload(orderId), "txn_ledger_release");

    const cancelled = await rpc("CancelTransaction", { id: "txn_ledger_release", reason: 3 });
    expect(cancelled.result.state).toBe(-1);

    // Stamped, not deleted: who tried the code survives the refund.
    const [row] = await ledgerOf(promo.id);
    expect(row!.order_id).toBe(orderId);
    expect(row!.user_id).toBe(user.id);
    expect(row!.released_at).not.toBeNull();
    const released = await codeRow(promo.id);
    expect(released.used_count).toBe(0);
    expect(released.used_by_user_id).toBeNull();
    expect(released.used_at).toBeNull();

    const again = await checkout(user, "BUNTESTRELEASE");
    expect(again.status).toBe(200);
    const againId = (await again.json()).order_id;

    const ledger = await ledgerOf(promo.id);
    expect(ledger).toHaveLength(2);
    expect(ledger[0]!.released_at).not.toBeNull();
    expect(ledger[1]!.order_id).toBe(againId);
    expect(ledger[1]!.released_at).toBeNull();
    const respent = await codeRow(promo.id);
    expect(respent.used_count).toBe(1);
    expect(respent.used_by_user_id).toBe(user.id);
  });

  test("two overlapping cancels give the use back once", async () => {
    // Two pupils spend first, so the counter stands at two. From one, GREATEST(…, 0) would
    // floor a double release at zero and hide it; from two, a double release reads as 0 and a
    // single one as 1.
    //
    // Like the concurrent performs above, this cannot fail falsely but may not always produce
    // the overlap it is written for; the lock on the order row is what it pins when it does.
    const a = await makeUser("dblcancel-a@test.com");
    const b = await makeUser("dblcancel-b@test.com");
    const promo = await plantCode({ code: "BUNTESTDBLCANCEL", max_uses: 5 });

    const orderA = (await (await checkout(a, "BUNTESTDBLCANCEL")).json()).order_id;
    expect((await checkout(b, "BUNTESTDBLCANCEL")).status).toBe(200);
    expect((await codeRow(promo.id)).used_count).toBe(2);
    await createTxn(await reload(orderA), "txn_double_cancel");

    const [first, second] = await Promise.all([
      rpc("CancelTransaction", { id: "txn_double_cancel", reason: 3 }, 1),
      rpc("CancelTransaction", { id: "txn_double_cancel", reason: 3 }, 2),
    ]);
    expect(first.result.state).toBe(-1);
    expect(second.result.state).toBe(-1);
    // Whichever queued on the lock replays the winner's stored cancel_time rather than its own.
    expect(second.result.cancel_time).toBe(first.result.cancel_time);

    expect((await codeRow(promo.id)).used_count).toBe(1);
    const ledger = await ledgerOf(promo.id);
    const released = ledger.filter((r) => r.released_at !== null);
    expect(released).toHaveLength(1);
    expect(released[0]!.order_id).toBe(orderA);
    expect(ledger.find((r) => r.user_id === b.id)!.released_at).toBeNull();
  });

  test("an order placed before the ledger existed still gives its use back", async () => {
    // Orders from before promo_redemptions have no row in it. Their use was only ever on the
    // counter, so the counter is where the cancellation has to give it back — finding no ledger
    // row to stamp must not be read as "already released".
    const user = await makeUser();
    const promo = await plantCode({
      code: "BUNTESTLEGACY",
      max_uses: 5,
      used_count: 2,
      used_by_user_id: user.id,
      used_at: new Date().toISOString(),
    });
    const order = await makeOrder(user, { promo_code_id: promo.id, discount_tiyin: 100 });
    await createTxn(order, "txn_legacy_release");
    expect(await ledgerOf(promo.id)).toHaveLength(0);

    await rpc("CancelTransaction", { id: "txn_legacy_release", reason: 3 });

    const after = await codeRow(promo.id);
    expect(after.used_count).toBe(1);
    expect(after.used_by_user_id).toBeNull();
    // The release gives back what the counter held; it does not invent a history for it.
    expect(await ledgerOf(promo.id)).toHaveLength(0);

    // With no ledger row to find stamped, only the replay branch stops a repeat giving back a
    // second use.
    const replay = await rpc("CancelTransaction", { id: "txn_legacy_release", reason: 3 });
    expect(replay.result.state).toBe(-1);
    expect((await codeRow(promo.id)).used_count).toBe(1);
  });

  test("naming no transaction cancels nothing", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const body = await rpc("CancelTransaction", { reason: 3 });
    expect(body.error.code).toBe(-31003);
    expect((await reload(order.id)).status).toBe("pending");
  });
});

describe("CancelTransaction after a successful perform", () => {
  test("is a refund: state -2, and the perform_time survives", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const txn = "txn_perform_then_cancel";
    await createTxn(order, txn);
    const performed = (await rpc("PerformTransaction", { id: txn })).result;
    expect(performed.state).toBe(2);

    const cancelled = (await rpc("CancelTransaction", { id: txn, reason: 5 })).result;
    expect(cancelled.state).toBe(-2);

    const checked = (await rpc("CheckTransaction", { id: txn })).result;
    expect(checked.state).toBe(-2);
    expect(checked.reason).toBe(5);
    expect(checked.perform_time).toBe(performed.perform_time);
    expect(checked.perform_time).not.toBe(0);
    expect(checked.cancel_time).toBe(cancelled.cancel_time);
  });

  test("a repeat refund is idempotent", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_refund_repeat");
    await rpc("PerformTransaction", { id: "txn_refund_repeat" });

    const first = (await rpc("CancelTransaction", { id: "txn_refund_repeat", reason: 5 })).result;
    await Bun.sleep(5);
    const second = (await rpc("CancelTransaction", { id: "txn_refund_repeat", reason: 5 })).result;
    expect(second).toEqual(first);
    expect(second.state).toBe(-2);
  });

  test("the granted days are rolled back and the subscription reads as expired", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_refund_rollback");
    await rpc("PerformTransaction", { id: "txn_refund_rollback" });

    const granted = new Date((await subscriptionOf(user.id)).expires_at!).getTime();

    await rpc("CancelTransaction", { id: "txn_refund_rollback", reason: 5 });

    const sub = await subscriptionOf(user.id);
    const rolledBack = new Date(sub.expires_at!).getTime();
    expect(granted - rolledBack).toBe(DAYS * DAY_MS);
    expect(rolledBack).toBeLessThanOrEqual(Date.now());
    expect(sub.status).toBe("EXPIRED");
  });

  test("a refund of a premium order rolls back the same 30 days", async () => {
    const user = await makeUser();
    const order = await makeOrder(user, { plan: "PREMIUM", amount_tiyin: 1_399_000 * 100 });
    await createTxn(order, "txn_premium_refund");
    await rpc("PerformTransaction", { id: "txn_premium_refund" });

    const granted = new Date((await subscriptionOf(user.id)).expires_at!).getTime();
    await rpc("CancelTransaction", { id: "txn_premium_refund", reason: 5 });

    const sub = await subscriptionOf(user.id);
    expect(granted - new Date(sub.expires_at!).getTime()).toBe(DAYS * DAY_MS);
    expect(sub.status).toBe("EXPIRED");
  });
});

describe("CheckTransaction", () => {
  test("a pending transaction reads as state 1", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const created = await createTxn(order, "txn_pending_check");

    const checked = (await rpc("CheckTransaction", { id: "txn_pending_check" })).result;
    expect(checked.state).toBe(1);
    expect(checked.reason).toBeNull();
    expect(checked.perform_time).toBe(0);
    expect(checked.cancel_time).toBe(0);
    expect(checked.create_time).toBe(created.create_time);
  });

  test("a performed transaction reads as state 2", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    await createTxn(order, "txn_performed_check");
    const performed = (await rpc("PerformTransaction", { id: "txn_performed_check" })).result;

    const checked = (await rpc("CheckTransaction", { id: "txn_performed_check" })).result;
    expect(checked.state).toBe(2);
    expect(checked.reason).toBeNull();
    expect(checked.perform_time).toBe(performed.perform_time);
    expect(checked.cancel_time).toBe(0);
  });

  test("unknown transaction", async () => {
    const body = await rpc("CheckTransaction", { id: "nope" });
    expect(body.error.code).toBe(-31003);
  });

  test("naming no transaction reveals nothing", async () => {
    const user = await makeUser();
    await makeOrder(user);
    const body = await rpc("CheckTransaction", {});
    expect(body.error.code).toBe(-31003);
    expect(body).not.toHaveProperty("result");
  });
});

describe("GetStatement", () => {
  test("a window containing the transaction", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const created = await createTxn(order, "txn_statement");

    const body = await rpc("GetStatement", { from: 0, to: created.create_time + 1000 });
    expect(body).not.toHaveProperty("error");
    const entry = body.result.transactions.find((t: any) => t.id === "txn_statement");
    expect(entry).toBeDefined();
    expect(entry.transaction).toBe("txn_statement");
    expect(entry.amount).toBe(AMOUNT_TIYIN);
    expect(entry.account).toEqual({ order_id: String(order.id) });
    expect(entry.time).toBe(created.create_time);
    expect(entry.create_time).toBe(created.create_time);
    expect(entry.perform_time).toBe(0);
    expect(entry.cancel_time).toBe(0);
    expect(entry.state).toBe(1);
    expect(entry.reason).toBeNull();
  });

  test("a window before the transaction is empty of it", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const created = await createTxn(order, "txn_statement_out");
    const body = await rpc("GetStatement", { from: 0, to: created.create_time - 1000 });
    expect(
      body.result.transactions.find((t: any) => t.id === "txn_statement_out"),
    ).toBeUndefined();
  });

  test("missing bounds", async () => {
    const body = await rpc("GetStatement", { from: 0 });
    expect(body.error.code).toBe(-32602);
    expect(body.error.message.en).toBe("Missing 'from' or 'to'");
  });

  test("non-numeric bounds are an error, not a crash", async () => {
    const body = await rpc("GetStatement", { from: "abc", to: "def" });
    expect(body.error.code).toBe(-32602);
  });

  test("string bounds that are numbers still work", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);
    const created = await createTxn(order, "txn_statement_strings");
    const body = await rpc("GetStatement", {
      from: "0",
      to: String(created.create_time + 1000),
    });
    expect(
      body.result.transactions.find((t: any) => t.id === "txn_statement_strings"),
    ).toBeDefined();
  });
});

describe("the JSON-RPC envelope", () => {
  test("an unknown method names itself", async () => {
    const body = await rpc("NoSuchMethod", {});
    expect(body.error.code).toBe(-32300);
    expect(body.error.message.en).toBe("Method not found: NoSuchMethod");
  });

  test("key order is jsonrpc, id, then result or error", async () => {
    const user = await makeUser();
    const order = await makeOrder(user);

    const ok = await rpcRaw(
      "CheckPerformTransaction",
      { account: { order_id: String(order.id) }, amount: AMOUNT_TIYIN },
      7,
    );
    expect(Object.keys(await ok.json())).toEqual(["jsonrpc", "id", "result"]);

    const bad = await rpcRaw("NoSuchMethod", {}, 7);
    const badBody = await bad.json();
    expect(Object.keys(badBody)).toEqual(["jsonrpc", "id", "error"]);
    expect(Object.keys(badBody.error)).toEqual(["code", "message"]);
    expect(Object.keys(badBody.error.message)).toEqual(["uz", "ru", "en"]);
    // All three languages carry the same English sentence.
    expect(new Set(Object.values(badBody.error.message)).size).toBe(1);
  });

  test("the caller's id is echoed, whatever its type", async () => {
    for (const id of [42, "abc", null]) {
      const res = await rpcRaw("NoSuchMethod", {}, id);
      expect((await res.json()).id).toEqual(id);
    }
  });

  test("every answer is HTTP 200", async () => {
    const cases: [string, unknown][] = [
      ["CheckPerformTransaction", {}],
      ["CreateTransaction", {}],
      ["PerformTransaction", {}],
      ["CancelTransaction", {}],
      ["CheckTransaction", {}],
      ["GetStatement", {}],
      ["NoSuchMethod", {}],
      ["", {}],
    ];
    for (const [method, params] of cases) {
      const res = await rpcRaw(method, params);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
    }
  });
});

afterAll(reset);
