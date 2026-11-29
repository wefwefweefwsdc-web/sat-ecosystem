/**
 * The App Store / Google Play webhook: a store purchase writes the same `subscriptions` row
 * the website reads, never shortens access bought another way, and a refund or expiry only
 * ever undoes what the store itself granted.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, createUser, get, post, tokenFor, type DbUser } from "./helpers";

const SECRET = "Bearer rc-test-secret";
const DAY = 86_400_000;

let pupil: DbUser;

const sub = async () =>
  (await db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, pupil.id) }))!;

const hook = (event: Record<string, unknown>, auth = SECRET) =>
  post("/payments/revenuecat", { json: { api_version: "1.0", event }, headers: { Authorization: auth } });

const purchase = (over: Record<string, unknown> = {}) => ({
  type: "INITIAL_PURCHASE",
  id: crypto.randomUUID(),
  app_user_id: String(pupil.id),
  store: "APP_STORE",
  environment: "SANDBOX",
  expiration_at_ms: Date.now() + 30 * DAY,
  original_transaction_id: "1000000000000001",
  transaction_id: "1000000000000001",
  ...over,
});

beforeAll(() => {
  process.env.REVENUECAT_WEBHOOK_AUTH = SECRET;
});

beforeEach(async () => {
  await cleanup();
  pupil = await createUser({ email: "rc-pupil@test.com" });
});

afterAll(async () => {
  await cleanup();
  delete process.env.REVENUECAT_WEBHOOK_AUTH;
});

describe("POST /payments/revenuecat", () => {
  test("a wrong or missing secret is 401 and writes nothing", async () => {
    expect((await hook(purchase(), "Bearer nope")).status).toBe(401);
    expect((await post("/payments/revenuecat", { json: { event: purchase() } })).status).toBe(401);
    expect((await sub()).plan).toBe("FREE");
  });

  test("an unset secret refuses every call", async () => {
    delete process.env.REVENUECAT_WEBHOOK_AUTH;
    expect((await hook(purchase())).status).toBe(401);
    process.env.REVENUECAT_WEBHOOK_AUTH = SECRET;
  });

  test("a store purchase unlocks Standard, and /auth/me (website and app) says so", async () => {
    const res = await hook(purchase());
    expect(res.status).toBe(200);
    expect((await res.json()).result).toBe("granted");
    const s = await sub();
    expect(s.plan).toBe("BASIC");
    expect(s.status).toBe("ACTIVE");
    expect(s.payment_provider).toBe("app_store");
    expect(s.payment_reference).toBe("1000000000000001");

    const me = await get("/auth/me", { headers: authHeaders(await tokenFor(pupil)) });
    expect((await me.json()).subscription_plan).toBe("basic");
  });

  test("a renewal moves the expiry forward; Google Play is recorded as play_store", async () => {
    await hook(purchase({ store: "PLAY_STORE" }));
    const later = Date.now() + 60 * DAY;
    await hook(purchase({ type: "RENEWAL", store: "PLAY_STORE", expiration_at_ms: later }));
    const s = await sub();
    expect(new Date(s.expires_at!).getTime()).toBe(later);
    expect(s.payment_provider).toBe("play_store");
  });

  test("a longer month bought on the website is never shortened or downgraded", async () => {
    const webExpiry = new Date(Date.now() + 90 * DAY).toISOString();
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: webExpiry, payment_provider: "payme" })
      .where(eq(schema.subscriptions.user_id, pupil.id));
    expect((await (await hook(purchase())).json()).result).toBe("kept: existing access runs longer");
    const s = await sub();
    expect(s.plan).toBe("PREMIUM");
    expect(new Date(s.expires_at!).getTime()).toBe(new Date(webExpiry).getTime());
  });

  test("a refund ends store access now; an expiry clamps to the store's date", async () => {
    await hook(purchase());
    await hook(purchase({ type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT" }));
    let s = await sub();
    expect(s.status).toBe("EXPIRED");
    const me = await get("/auth/me", { headers: authHeaders(await tokenFor(pupil)) });
    expect((await me.json()).subscription_plan).toBe("free");

    await hook(purchase({ original_transaction_id: "2", transaction_id: "2" }));
    await hook(purchase({ type: "EXPIRATION", original_transaction_id: "2", expiration_at_ms: Date.now() - 1000 }));
    s = await sub();
    expect(s.status).toBe("EXPIRED");
  });

  test("a refund or expiry never touches a month paid through Payme", async () => {
    const webExpiry = new Date(Date.now() + 20 * DAY).toISOString();
    await db
      .update(schema.subscriptions)
      .set({ plan: "BASIC", status: "ACTIVE", expires_at: webExpiry, payment_provider: "payme", payment_reference: "pm1" })
      .where(eq(schema.subscriptions.user_id, pupil.id));
    await hook(purchase({ type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT" }));
    await hook(purchase({ type: "EXPIRATION", expiration_at_ms: Date.now() - 1000 }));
    const s = await sub();
    expect(s.status).toBe("ACTIVE");
    expect(new Date(s.expires_at!).getTime()).toBe(new Date(webExpiry).getTime());
  });

  test("turning auto-renew off keeps access to the end of the period", async () => {
    await hook(purchase());
    const before = (await sub()).expires_at;
    await hook(purchase({ type: "CANCELLATION", cancel_reason: "UNSUBSCRIBE" }));
    const s = await sub();
    expect(s.status).toBe("ACTIVE");
    expect(s.expires_at).toBe(before);
  });

  test("anonymous ids, unknown users and test pings answer 200 and change nothing", async () => {
    for (const ev of [
      purchase({ app_user_id: "$RCAnonymousID:abc", original_app_user_id: null, aliases: [] }),
      purchase({ app_user_id: "999999999" }),
      { type: "TEST", app_user_id: String(pupil.id) },
    ]) {
      const res = await hook(ev);
      expect(res.status).toBe(200);
    }
    expect((await sub()).plan).toBe("FREE");
  });

  test("the user id is found in aliases when the app user id is anonymous", async () => {
    await hook(purchase({ app_user_id: "$RCAnonymousID:x", aliases: ["$RCAnonymousID:x", String(pupil.id)] }));
    expect((await sub()).plan).toBe("BASIC");
  });
});
