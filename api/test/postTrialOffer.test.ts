/**
 * The half-price code that follows the free week.
 *
 * A pupil who has spent their one free week is offered 50% off a plan for the next thirty days.
 * Nothing pushes it at them: there is no scheduler in this codebase, so the offer is minted the
 * first time somebody asks whether it exists — a pupil opening their dashboard, or an admin
 * pressing "End free week" on the testers page.
 *
 * What each promise here is guarding:
 *
 *  - **Not before the week is over.** The card must not appear while the free access it follows
 *    is still running, or the pupil is told to buy something they already have.
 *  - **One code, for ever.** `uq_promo_codes_owner_discount` makes that a database rule, so a
 *    dashboard reloaded twenty times mints one row, not twenty.
 *  - **It is one pupil's code, and that is enforced where it is spent.** Before personal codes
 *    existed neither `/validate` nor the checkout claim read `owner_user_id`, so a code was worth
 *    50% to whoever saw it. The checkout case below is the one that matters: `/validate` reserves
 *    nothing, and a refusal there means nothing if the claim still pays out.
 *  - **Ending a week never hands one out.** The admin button only ever moves
 *    `users.trial_redeemed_at` EARLIER, because that stamp is the cap on the free week itself —
 *    a route that could clear it would be a button that gives second free weeks, which is the
 *    bug this whole feature exists to fix.
 *  - **Ending a week never shortens a purchase.** `subscriptions` is unique on `user_id`, so a
 *    pupil who bought a plan and then took their free week has one row carrying both. Cutting it
 *    short here would destroy time somebody paid for — the same invariant whose violation ate a
 *    payer's months once already.
 *
 * Who is offered one, and at what percent, is Rule 2 on the admin's Promo Codes screen
 * (`promo_settings`). Off is not nobody: the `trial-promo` testers are offered one whatever the
 * switch says, which is how most of the cases here run. On is every pupil. The percent is read
 * when the code is minted, and again whenever an unspent offer is read: raising it raises the
 * offers pupils hold (and renews them), lowering it never takes anything back, and switching the
 * rule back Off mints nothing new but withdraws nothing. Every offer it mints or raises is for
 * Standard alone.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { TRIAL_DURATION_DAYS } from "../src/modules/attempts/service";
import { POST_TRIAL_DISCOUNT, POST_TRIAL_OFFER_DAYS } from "../src/modules/promoCodes/offer";
import { invalidatePromoRules } from "../src/modules/promoCodes/rules";
import {
  authHeaders,
  call,
  cleanup,
  createUser,
  get,
  post,
  testAdmin,
  tokenFor,
  type DbUser,
} from "./helpers";

const DAY_MS = 86_400_000;

let admin: DbUser;
let adminToken: string;

/**
 * Personal codes are owned by a `@test.com` account and cascade away with it, but an order that
 * spent one pins the code — `payment_orders.promo_code_id` has no ON DELETE action — so the
 * orders go first or `cleanup()` fails for every suite that runs after this one. The pupil who
 * earned a code is also its `created_by_user_id`, which is what finds it here.
 */
async function dropFixtureCodes() {
  const mine = sql`created_by_user_id IN (SELECT id FROM users WHERE email LIKE '%@test.com')`;
  await db.execute(sql`DELETE FROM payment_orders WHERE promo_code_id IN
                       (SELECT id FROM promo_codes WHERE ${mine})`);
  await db.execute(sql`DELETE FROM promo_codes WHERE ${mine}`);
}

/**
 * The automatic rules are one row every suite shares, so this file saves it, holds both rules
 * Off at the seeded fifty percent for the length of the file, and puts it back at the end. Fifty
 * is what `POST_TRIAL_DISCOUNT` names, and the cases that never mention the rule assert it.
 *
 * Written straight to the table, so the process's thirty-second cache has to be told.
 */
const RULES_OFF = {
  mock_trial_enabled: false,
  post_trial_enabled: false,
  post_trial_percent: POST_TRIAL_DISCOUNT,
  entry_trial_enabled: false,
};
type RuleValues = typeof RULES_OFF;

let savedRules: typeof schema.promo_settings.$inferSelect | undefined;

async function storeRules(
  values: RuleValues & { post_trial_code_id?: number | null; updated_by_user_id?: number | null; updated_at?: string },
) {
  const set = { post_trial_code_id: null, ...values, updated_at: values.updated_at ?? new Date().toISOString() };
  await db
    .insert(schema.promo_settings)
    .values({ id: 1, ...set })
    .onConflictDoUpdate({ target: schema.promo_settings.id, set });
  invalidatePromoRules();
}

async function restoreRules() {
  if (!savedRules) {
    await db.delete(schema.promo_settings).where(eq(schema.promo_settings.id, 1));
    invalidatePromoRules();
    return;
  }
  // Whoever last saved them may be a fixture account `cleanup()` has since removed, and the key
  // would refuse their id back.
  const by = savedRules.updated_by_user_id;
  const stillThere = by === null ? undefined : await userRow(by);
  await storeRules({
    mock_trial_enabled: savedRules.mock_trial_enabled,
    post_trial_enabled: savedRules.post_trial_enabled,
    post_trial_percent: savedRules.post_trial_percent,
    entry_trial_enabled: savedRules.entry_trial_enabled,
    post_trial_code_id: savedRules.post_trial_code_id,
    updated_by_user_id: stillThere?.id ?? null,
    updated_at: savedRules.updated_at,
  });
}

beforeAll(async () => {
  savedRules = await db.query.promo_settings.findFirst({ where: eq(schema.promo_settings.id, 1) });
  await storeRules(RULES_OFF);
});

beforeEach(async () => {
  // Every case starts Off, so one that switched a rule on and then failed cannot leak it.
  await storeRules(RULES_OFF);
  await dropFixtureCodes();
  await cleanup();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
});

afterAll(async () => {
  await dropFixtureCodes();
  await cleanup();
  await restoreRules();
});

const as = (token: string) => ({ headers: authHeaders(token) });
const asAdmin = () => as(adminToken);

/**
 * A tester. Rule 2 is held Off for the file and testers are offered the discount whatever it
 * says, so the cases that are not about the rule use them and stay true however an admin has
 * set it.
 */
async function pupil(n: number): Promise<{ user: DbUser; token: string }> {
  const user = await createUser({
    email: `offer${n}@test.com`,
    full_name: `Offer Pupil ${n}`,
    is_preview: true,
  });
  return { user, token: await tokenFor(user) };
}

/** A pupil who is not a tester, which is every account outside the team. */
async function outsider(n: number): Promise<{ user: DbUser; token: string }> {
  const user = await createUser({ email: `offerout${n}@test.com`, full_name: `Offer Outsider ${n}` });
  return { user, token: await tokenFor(user) };
}

/** Rule 1 and Rule 2 as the admin screen saves them: all three values, every time. */
async function setRules(values: Partial<RuleValues>) {
  const res = await call("PUT", "/promo-codes/rules", { ...asAdmin(), json: { ...RULES_OFF, ...values } });
  expect(res.status).toBe(200);
  return res.json();
}

/** Put a pupil's free week `daysAgo` days behind them. Negative means it is still running. */
async function tookTheWeek(userId: number, daysAgo: number) {
  await db
    .update(schema.users)
    .set({ trial_redeemed_at: new Date(Date.now() - daysAgo * DAY_MS).toISOString() })
    .where(eq(schema.users.id, userId));
}

async function setSubscription(userId: number, values: Record<string, unknown>) {
  await db
    .update(schema.subscriptions)
    .set({ ...values, updated_at: new Date().toISOString() })
    .where(eq(schema.subscriptions.user_id, userId));
}

const subscriptionOf = (userId: number) =>
  db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, userId) });

const userRow = (userId: number) =>
  db.query.users.findFirst({ where: eq(schema.users.id, userId) });

const myOffer = (token: string) => get("/promo-codes/my-offer", as(token));

const endTrial = (userId: number) =>
  post("/promo-codes/end-trial", { ...asAdmin(), json: { user_id: userId } });

const ownedCodes = (userId: number) =>
  db.query.promo_codes.findMany({ where: eq(schema.promo_codes.owner_user_id, userId) });

// =============================================================================================
// When it is due
// =============================================================================================

describe("GET /promo-codes/my-offer", () => {
  test("a pupil who never took the free week is offered nothing", async () => {
    const { user, token } = await pupil(1);
    const res = await myOffer(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
    expect(await ownedCodes(user.id)).toHaveLength(0);
  });

  test("a pupil still inside their free week is offered nothing", async () => {
    const { user, token } = await pupil(2);
    await tookTheWeek(user.id, 2);

    const res = await myOffer(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
    // Nothing is minted either: the card is not merely hidden, the code does not exist yet, so a
    // pupil who goes looking in the upgrade dialog cannot find one early.
    expect(await ownedCodes(user.id)).toHaveLength(0);
  });

  test("the week over, the code is minted on the spot", async () => {
    const { user, token } = await pupil(3);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);

    const res = await myOffer(token);
    expect(res.status).toBe(200);
    const offer = await res.json();
    expect(offer).not.toBeNull();
    expect(offer.discount_percent).toBe(POST_TRIAL_DISCOUNT);
    expect(offer.used_at).toBeNull();
    expect(offer.code.startsWith(`SAT${POST_TRIAL_DISCOUNT}-`)).toBe(true);

    const days = Math.round((new Date(offer.expires_at).getTime() - Date.now()) / DAY_MS);
    expect(days).toBe(POST_TRIAL_OFFER_DAYS);

    const [row] = await ownedCodes(user.id);
    expect(row!.kind).toBe("discount");
    // Null on purpose: this buys a cheaper plan, it does not hand out days the way a trial does.
    expect(row!.duration_days).toBeNull();
    expect(row!.owner_user_id).toBe(user.id);
  });

  test("reloading the dashboard does not mint a second one", async () => {
    const { user, token } = await pupil(4);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);

    const first = await (await myOffer(token)).json();
    const second = await (await myOffer(token)).json();
    const third = await (await myOffer(token)).json();

    expect(second.code).toBe(first.code);
    expect(third.code).toBe(first.code);
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });

  test("two dashboards opened at once still mint one code between them", async () => {
    const { user, token } = await pupil(5);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);

    const [a, b, c] = await Promise.all([myOffer(token), myOffer(token), myOffer(token)]);
    const codes = await Promise.all([a.json(), b.json(), c.json()]);
    for (const offer of codes) expect(offer).not.toBeNull();
    expect(new Set(codes.map((o) => o.code)).size).toBe(1);
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });

  test("a spent code is still reported, so the client can stop offering it", async () => {
    const { user, token } = await pupil(6);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const offer = await (await myOffer(token)).json();

    await db
      .update(schema.promo_codes)
      .set({ used_by_user_id: user.id, used_at: new Date().toISOString() })
      .where(eq(schema.promo_codes.code, offer.code));

    const again = await (await myOffer(token)).json();
    expect(again.code).toBe(offer.code);
    expect(again.used_at).not.toBeNull();
    // And no replacement is minted for a pupil who has already had their discount.
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });

  test("requires a signed-in account", async () => {
    expect((await get("/promo-codes/my-offer")).status).toBe(401);
  });

  /**
   * Seven days after the claim is when a minted week ends, but an admin's trial code can run for
   * up to ninety. A pupil still inside free time a trial is paying for is not offered money off
   * it yet — and nothing is minted, so the thirty days the offer lasts do not start early.
   */
  test("a pupil still on a trial-funded subscription is offered nothing until it lapses", async () => {
    await setRules({ post_trial_enabled: true });
    const { user, token } = await outsider(1);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      payment_provider: "trial",
      expires_at: new Date(Date.now() + 6 * DAY_MS).toISOString(),
    });

    const res = await myOffer(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
    expect(await ownedCodes(user.id)).toHaveLength(0);

    // The subscription was the only thing in the way.
    await setSubscription(user.id, { expires_at: new Date(Date.now() - DAY_MS).toISOString() });
    const later = await (await myOffer(token)).json();
    expect(later).not.toBeNull();
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });
});

// =============================================================================================
// Who is offered one
// =============================================================================================

describe("Rule 2: the offer after the free week", () => {
  /** An outsider whose free week ended yesterday: due an offer, if the rule says so. */
  async function weekEnded(n: number) {
    const p = await outsider(n);
    await tookTheWeek(p.user.id, TRIAL_DURATION_DAYS + 1);
    return p;
  }

  test("Off: a pupil outside the preview whose week ended is offered nothing, and nothing is minted", async () => {
    const { user, token } = await weekEnded(2);

    const res = await myOffer(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
    expect(await ownedCodes(user.id)).toHaveLength(0);
  });

  test("On at 30%: the pupil is minted a SAT30- code for thirty percent", async () => {
    await setRules({ post_trial_enabled: true, post_trial_percent: 30 });
    const { user, token } = await weekEnded(3);

    const offer = await (await myOffer(token)).json();
    expect(offer).not.toBeNull();
    expect(offer.code).toStartWith("SAT30-");
    expect(offer.discount_percent).toBe(30);

    const [row] = await ownedCodes(user.id);
    expect(row!.code).toBe(offer.code);
    expect(row!.kind).toBe("discount");
    expect(row!.discount_percent).toBe(30);
  });

  test("raising the percent raises an unspent offer already made, on the same code, renewed", async () => {
    await setRules({ post_trial_enabled: true, post_trial_percent: 30 });
    const { user, token } = await weekEnded(4);
    const minted = await (await myOffer(token)).json();
    // Nearly lapsed, so the renewal shows.
    const soon = new Date(Date.now() + DAY_MS).toISOString();
    await db.update(schema.promo_codes).set({ expires_at: soon }).where(eq(schema.promo_codes.code, minted.code));

    await setRules({ post_trial_enabled: true, post_trial_percent: 70 });

    // The email that goes with a raise tells every pupil the new figure, so the code they
    // already hold has to be worth it. Same code: one the pupil wrote down still works.
    const again = await (await myOffer(token)).json();
    expect(again.code).toBe(minted.code);
    expect(again.discount_percent).toBe(70);
    const [row] = await ownedCodes(user.id);
    expect(await ownedCodes(user.id)).toHaveLength(1);
    expect(row!.scope).toBe("basic");
    expect(new Date(row!.expires_at!).getTime()).toBeGreaterThan(Date.now() + (POST_TRIAL_OFFER_DAYS - 1) * DAY_MS);

    // And the checkout's own read agrees, which is what the pupil will actually be charged by.
    const validated = await (
      await post("/promo-codes/validate", { ...as(token), json: { code: minted.code } })
    ).json();
    expect(validated.valid).toBe(true);
    expect(validated.discount_percent).toBe(70);
  });

  test("lowering the percent never takes back an offer already made", async () => {
    await setRules({ post_trial_enabled: true, post_trial_percent: 70 });
    const { token } = await weekEnded(6);
    const minted = await (await myOffer(token)).json();

    await setRules({ post_trial_enabled: true, post_trial_percent: 30 });

    const again = await (await myOffer(token)).json();
    expect(again.code).toBe(minted.code);
    expect(again.discount_percent).toBe(70);
  });

  test("a spent offer is never re-priced", async () => {
    await setRules({ post_trial_enabled: true, post_trial_percent: 30 });
    const { user, token } = await weekEnded(7);
    const minted = await (await myOffer(token)).json();
    await db
      .update(schema.promo_codes)
      .set({ used_at: new Date().toISOString(), used_by_user_id: user.id })
      .where(eq(schema.promo_codes.code, minted.code));

    await setRules({ post_trial_enabled: true, post_trial_percent: 70 });

    const [row] = await ownedCodes(user.id);
    await myOffer(token);
    const [after] = await ownedCodes(user.id);
    expect(after!.discount_percent).toBe(30);
    expect(after!.expires_at).toBe(row!.expires_at);
  });

  test("the offer is for Standard: it is refused against Pro", async () => {
    await setRules({ post_trial_enabled: true, post_trial_percent: 95 });
    const { token } = await weekEnded(8);
    const minted = await (await myOffer(token)).json();
    const check = (tier: string) =>
      post("/promo-codes/validate", { ...as(token), json: { code: minted.code, tier } }).then((r) => r.json());
    expect((await check("basic")).valid).toBe(true);
    expect((await check("premium")).valid).toBe(false);
  });

  test("back Off: an offer already made is still returned", async () => {
    await setRules({ post_trial_enabled: true });
    const { user, token } = await weekEnded(5);
    const minted = await (await myOffer(token)).json();
    expect(minted).not.toBeNull();

    await setRules({ post_trial_enabled: false });

    const again = await (await myOffer(token)).json();
    expect(again).not.toBeNull();
    expect(again.code).toBe(minted.code);
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });
});

describe("Rule 2 with a shared code: one text, one price, for everybody", () => {
  /** Standard is 359,000; 349,100 off leaves 9,900, which no whole percent gives. */
  async function sharedCode(values: Partial<typeof schema.promo_codes.$inferInsert> = {}) {
    const [row] = await db
      .insert(schema.promo_codes)
      .values({
        code: "SAT9900TEST",
        kind: "discount",
        discount_percent: 0,
        discount_amount_tiyin: 34_910_000,
        scope: "basic",
        target_type: "public",
        max_uses: 100_000,
        per_user_limit: 1,
        created_by_user_id: admin.id,
        ...values,
      })
      .returning();
    return row!;
  }
  const putCode = (code: string | null, values: Partial<RuleValues> = {}) =>
    call("PUT", "/promo-codes/rules", { ...asAdmin(), json: { ...RULES_OFF, ...values, post_trial_code: code } });

  test("an unknown code is refused, and so is one that works only once in total", async () => {
    expect((await putCode("NOSUCHCODE")).status).toBe(400);
    await sharedCode({ max_uses: null });
    const res = await putCode("sat9900test");
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toContain("Max uses");
  });

  test("saved by its text, whatever the case, and priced at 9,900", async () => {
    const row = await sharedCode();
    const res = await putCode("sat9900test", { post_trial_enabled: true });
    expect(res.status).toBe(200);
    const rules = await res.json();
    expect(rules.post_trial_code).toBe("SAT9900TEST");
    expect(rules.post_trial_code_id).toBe(row.id);
    expect(rules.post_trial_price_uzs).toBe(9_900);

    // A save that does not name the code leaves it alone; an empty one clears it.
    expect((await setRules({ post_trial_enabled: true })).post_trial_code).toBe("SAT9900TEST");
    expect((await (await putCode("")).json()).post_trial_code).toBeNull();
  });

  test("a pupil whose week ended is shown the shared code, and nothing is minted", async () => {
    await sharedCode();
    expect((await putCode("SAT9900TEST", { post_trial_enabled: true })).status).toBe(200);
    const { user, token } = await outsider(40);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);

    const offer = await (await myOffer(token)).json();
    expect(offer).toMatchObject({ code: "SAT9900TEST", price_uzs: 9_900, discount_percent: 97, personal: false });
    expect(await ownedCodes(user.id)).toHaveLength(0);

    const check = (tier: string) =>
      post("/promo-codes/validate", { ...as(token), json: { code: "SAT9900TEST", tier } }).then((r) => r.json());
    expect((await check("basic")).valid).toBe(true);
    expect((await check("premium")).valid).toBe(false);
  });

  test("a pupil who cannot spend it is shown nothing", async () => {
    await sharedCode({ is_active: false });
    expect((await putCode("SAT9900TEST", { post_trial_enabled: true })).status).toBe(200);
    const { user, token } = await outsider(41);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    expect(await (await myOffer(token)).json()).toBeNull();
  });

  test("a checkout left unpaid keeps the card up; once paid, the card goes", async () => {
    // The use is spent when the order is placed, so without a preview a pupil who opened Payme
    // and closed it would lose the card and be told the code was invalid, having paid nothing.
    await sharedCode();
    expect((await putCode("SAT9900TEST", { post_trial_enabled: true })).status).toBe(200);
    const { user, token } = await outsider(42);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);

    const res = await post("/payments/create", { ...as(token), json: { tier: "basic", promo_code: "SAT9900TEST" } });
    expect(res.status).toBe(200);
    const orderId = (await res.json()).order_id;

    const check = () =>
      post("/promo-codes/validate", { ...as(token), json: { code: "SAT9900TEST", tier: "basic" } }).then((r) => r.json());
    expect(await (await myOffer(token)).json()).toMatchObject({ code: "SAT9900TEST", price_uzs: 9_900 });
    expect((await check()).valid).toBe(true);

    await db.update(schema.payment_orders).set({ status: "paid" }).where(eq(schema.payment_orders.id, orderId));

    expect(await (await myOffer(token)).json()).toBeNull();
    expect(await check()).toMatchObject({ valid: false, message: "Siz bu promo koddan allaqachon foydalangansiz" });
  });
});

// =============================================================================================
// Whose code it is
// =============================================================================================

describe("a personal code belongs to one pupil", () => {
  async function offerFor(n: number) {
    const { user, token } = await pupil(n);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const offer = await (await myOffer(token)).json();
    return { user, token, code: offer.code as string };
  }

  test("/validate accepts the owner", async () => {
    const owner = await offerFor(10);
    const res = await post("/promo-codes/validate", { ...as(owner.token), json: { code: owner.code } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.valid).toBe(true);
    expect(body.discount_percent).toBe(POST_TRIAL_DISCOUNT);
  });

  test("/validate refuses anybody else", async () => {
    const owner = await offerFor(11);
    const stranger = await pupil(12);

    const res = await post("/promo-codes/validate", {
      ...as(stranger.token),
      json: { code: owner.code },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.valid).toBe(false);
    expect(body.discount_percent).toBe(0);
  });

  /**
   * The case the feature is not shippable without. /validate is a pure read that reserves
   * nothing, so a refusal there costs a thief only the courtesy of asking — this is the statement
   * that actually spends a code and turns it into money off.
   */
  test("checkout refuses anybody else, and does not consume the code", async () => {
    const owner = await offerFor(13);
    const stranger = await pupil(14);

    const res = await post("/payments/create", {
      ...as(stranger.token),
      json: { tier: "basic", promo_code: owner.code },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Promo kod yaroqsiz yoki muddati tugagan");

    const [row] = await ownedCodes(owner.user.id);
    expect(row!.used_by_user_id).toBeNull();
    expect(row!.used_at).toBeNull();
  });

  test("checkout halves the price for the owner", async () => {
    const owner = await offerFor(15);

    const full = await post("/payments/create", { ...as(owner.token), json: { tier: "basic" } });
    const listPrice = (await full.json()).amount_som;

    const res = await post("/payments/create", {
      ...as(owner.token),
      json: { tier: "basic", promo_code: owner.code },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).amount_som).toBe(Math.floor(listPrice / 2));

    const [row] = await ownedCodes(owner.user.id);
    expect(row!.used_by_user_id).toBe(owner.user.id);
  });

  test("a checkout the owner walked away from leaves the code theirs; paying spends it", async () => {
    const owner = await offerFor(16);
    const res = await post("/payments/create", {
      ...as(owner.token),
      json: { tier: "basic", promo_code: owner.code },
    });
    expect(res.status).toBe(200);
    const orderId = (await res.json()).order_id;

    // Spent on the row the moment the order was placed, but nothing has been paid, so the card
    // and the upgrade dialog both still offer it.
    const [row] = await ownedCodes(owner.user.id);
    expect(row!.used_by_user_id).toBe(owner.user.id);
    const check = () =>
      post("/promo-codes/validate", { ...as(owner.token), json: { code: owner.code, tier: "basic" } }).then((r) =>
        r.json(),
      );
    expect(await (await myOffer(owner.token)).json()).toMatchObject({ code: owner.code, used_at: null });
    expect((await check()).valid).toBe(true);

    await db.update(schema.payment_orders).set({ status: "paid" }).where(eq(schema.payment_orders.id, orderId));

    expect((await (await myOffer(owner.token)).json()).used_at).not.toBeNull();
    expect(await check()).toMatchObject({ valid: false, message: "Siz bu promo koddan allaqachon foydalangansiz" });
  });
});

// =============================================================================================
// Ending a week from the admin dashboard
// =============================================================================================

describe("POST /promo-codes/end-trial", () => {
  test("ends the week and hands over the code in one answer", async () => {
    const { user, token } = await pupil(20);
    await tookTheWeek(user.id, 1);
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      payment_provider: "trial",
      expires_at: new Date(Date.now() + 6 * DAY_MS).toISOString(),
    });

    const res = await endTrial(user.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user_id).toBe(user.id);
    expect(body.email).toBe(user.email);
    expect(body.subscription_ended).toBe(true);
    expect(body.offer).not.toBeNull();
    expect(body.offer.discount_percent).toBe(POST_TRIAL_DISCOUNT);

    const sub = await subscriptionOf(user.id);
    expect(new Date(sub!.expires_at!).getTime()).toBeLessThan(Date.now());
    // ACTIVE with a past date is exactly what every naturally lapsed trial looks like here —
    // nothing in this codebase ever flips the column, so inventing EXPIRED would test a state
    // production never produces.
    expect(sub!.status).toBe("ACTIVE");

    // And the pupil now sees the same code the admin was shown.
    const mine = await (await myOffer(token)).json();
    expect(mine.code).toBe(body.offer.code);
  });

  test("the free week is over for the pupil immediately", async () => {
    const { user, token } = await pupil(21);
    await tookTheWeek(user.id, 1);
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      payment_provider: "trial",
      expires_at: new Date(Date.now() + 6 * DAY_MS).toISOString(),
    });

    const before = await get("/users/me", as(token));
    expect((await before.json()).subscription.plan).toBe("basic");

    await endTrial(user.id);

    // `hasPremium` compares `expires_at >= now`, so a row stamped with this instant would still
    // read as live for the rest of the millisecond. It is stamped a second back for that reason.
    const sub = await subscriptionOf(user.id);
    expect(new Date(sub!.expires_at!).getTime()).toBeLessThanOrEqual(Date.now() - 1000);
  });

  test("it never hands out a second free week", async () => {
    const { user } = await pupil(22);
    const claimed = new Date(Date.now() - 40 * DAY_MS).toISOString();
    await db
      .update(schema.users)
      .set({ trial_redeemed_at: claimed })
      .where(eq(schema.users.id, user.id));

    const res = await endTrial(user.id);
    expect(res.status).toBe(200);

    // The stamp only ever moves earlier, so a pupil whose week ended a month ago keeps the date
    // they actually claimed on. Clearing it, or pushing it forward, would re-open the free week.
    const row = await userRow(user.id);
    expect(new Date(row!.trial_redeemed_at!).getTime()).toBe(new Date(claimed).getTime());
  });

  test("a purchase is never shortened to end a free week", async () => {
    const { user } = await pupil(23);
    await tookTheWeek(user.id, 1);
    const paidUntil = new Date(Date.now() + 30 * DAY_MS).toISOString();
    await setSubscription(user.id, {
      plan: "PREMIUM",
      status: "ACTIVE",
      payment_provider: "payme",
      expires_at: paidUntil,
    });

    const res = await endTrial(user.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    // The week is still ended — the stamp moves — but the subscription is not what ends it, and
    // the answer says so rather than claiming access was revoked.
    expect(body.subscription_ended).toBe(false);
    expect(body.offer).not.toBeNull();

    const sub = await subscriptionOf(user.id);
    expect(new Date(sub!.expires_at!).getTime()).toBe(new Date(paidUntil).getTime());
    expect(sub!.plan).toBe("PREMIUM");
    expect(sub!.payment_provider).toBe("payme");
  });

  test("an admin grant is left alone too", async () => {
    const { user } = await pupil(24);
    await tookTheWeek(user.id, 1);
    const grantedUntil = new Date(Date.now() + 90 * DAY_MS).toISOString();
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      payment_provider: "manual",
      expires_at: grantedUntil,
    });

    expect((await endTrial(user.id)).status).toBe(200);
    const sub = await subscriptionOf(user.id);
    expect(new Date(sub!.expires_at!).getTime()).toBe(new Date(grantedUntil).getTime());
  });

  test("pressing it twice changes nothing the second time", async () => {
    const { user } = await pupil(25);
    await tookTheWeek(user.id, 1);
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      payment_provider: "trial",
      expires_at: new Date(Date.now() + 6 * DAY_MS).toISOString(),
    });

    const first = await (await endTrial(user.id)).json();
    const stampAfterFirst = (await userRow(user.id))!.trial_redeemed_at;

    const second = await (await endTrial(user.id)).json();
    expect(second.offer.code).toBe(first.offer.code);
    // The subscription already ran out, so there is nothing left to end.
    expect(second.subscription_ended).toBe(false);
    expect((await userRow(user.id))!.trial_redeemed_at).toEqual(stampAfterFirst);
    expect(await ownedCodes(user.id)).toHaveLength(1);
  });

  /**
   * The button is how an admin sees the offer before switching Rule 2 on for everybody, so it
   * mints whether or not the rule is on, and at the percent the admin has just set rather than a
   * constant. The pupil is an outsider for the same reason: neither the rule nor the preview is
   * what this depends on. Once minted, the rule being Off still shows the pupil what they hold.
   */
  test("mints at the percent the rules name, with the rule Off, for a pupil outside the preview", async () => {
    await setRules({ post_trial_enabled: false, post_trial_percent: 30 });
    const { user, token } = await outsider(28);
    await tookTheWeek(user.id, 1);

    const res = await endTrial(user.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.offer).not.toBeNull();
    expect(body.offer.code).toStartWith("SAT30-");
    expect(body.offer.discount_percent).toBe(30);

    const [row] = await ownedCodes(user.id);
    expect(row!.discount_percent).toBe(30);

    const mine = await (await myOffer(token)).json();
    expect(mine.code).toBe(body.offer.code);
  });

  test("a pupil who never took the free week is refused", async () => {
    const { user } = await pupil(26);
    const res = await endTrial(user.id);
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "This account has never taken the free week, so there is no trial to end",
    );
    expect(await ownedCodes(user.id)).toHaveLength(0);
  });

  test("an unknown account is a 404", async () => {
    const res = await endTrial(99_999_999);
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("User not found");
  });

  test("admins only", async () => {
    const { user, token } = await pupil(27);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const res = await post("/promo-codes/end-trial", { ...as(token), json: { user_id: user.id } });
    expect(res.status).toBe(403);
  });
});

// =============================================================================================
// Where staff watch it
// =============================================================================================

describe("GET /promo-codes/trials", () => {
  test("lists the personal offers with the pupil named", async () => {
    const { user, token } = await pupil(30);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const offer = await (await myOffer(token)).json();

    const res = await get("/promo-codes/trials", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();

    const row = body.offers.find((o: { code: string }) => o.code === offer.code);
    expect(row).toBeDefined();
    expect(row.user_id).toBe(user.id);
    expect(row.email).toBe(user.email);
    expect(row.full_name).toBe(user.full_name);
    expect(row.discount_percent).toBe(POST_TRIAL_DISCOUNT);
    expect(row.status).toBe("unused");
    expect(row.paid).toBe(false);
    expect(body.offer_total).toBeGreaterThanOrEqual(1);
  });

  test("a spent offer reads as used", async () => {
    const { user, token } = await pupil(31);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const offer = await (await myOffer(token)).json();
    await post("/payments/create", {
      ...as(token),
      json: { tier: "basic", promo_code: offer.code },
    });

    const body = await (await get("/promo-codes/trials", asAdmin())).json();
    const row = body.offers.find((o: { code: string }) => o.code === offer.code);
    expect(row.status).toBe("used");
    // The order is still pending, so nobody has been paid yet — the pill must not say otherwise.
    expect(row.paid).toBe(false);
  });

  /**
   * The Codes tab is for the codes an admin can act on. A personal offer belongs to one pupil and
   * cannot be edited or handed to anybody else, so one row per pupil there would bury every
   * hand-made code — which is exactly why trial codes were excluded from it in the first place.
   */
  test("personal offers stay out of the admin codes list", async () => {
    const { user, token } = await pupil(32);
    await tookTheWeek(user.id, TRIAL_DURATION_DAYS + 1);
    const offer = await (await myOffer(token)).json();

    const list = await (await get("/promo-codes", asAdmin())).json();
    expect(list.some((c: { code: string }) => c.code === offer.code)).toBe(false);
  });

  test("admins only", async () => {
    const { token } = await pupil(33);
    expect((await get("/promo-codes/trials", as(token))).status).toBe(403);
  });
});
