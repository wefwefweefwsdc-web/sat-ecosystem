/**
 * The 24-hour entry trial (modules/promoCodes/entryTrial.ts) and the discount email that goes
 * with it (modules/promoCodes/offerEmails.ts).
 *
 * What each promise here is guarding:
 *
 *  - **Once per pupil.** `users.entry_trial_at` is the cap: a pupil opening the platform twenty
 *    times, or in two tabs at once, gets one day.
 *  - **Never over somebody's access.** A pupil with a plan running is skipped without being
 *    stamped, so the day waits until that lapses rather than cutting a purchase short.
 *  - **Separate from the free week.** A pupil who spent the week still gets the day, and the day
 *    does not spend the week.
 *  - **Its end is Rule 2's cue.** When the day runs out the pupil is offered the discount.
 *  - **The email is sent once, to the right pupils, and promises only what is true.** Paying
 *    pupils, generated logins and pupils who spent a discount are left out; the free day is
 *    promised only while the switch is On and the pupil has not had it; the send refuses while
 *    Rule 2 is Off.
 *
 * No request leaves the machine: the cases that send replace `fetch` and set a fake key for
 * their own duration, as test/trialReminders.test.ts does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { formatSom, renderOfferEmail } from "../src/lib/offerEmail";
import { ENTRY_TRIAL_HOURS, invalidatePromoRules } from "../src/modules/promoCodes/rules";
import { authHeaders, call, cleanup, createUser, get, post, testAdmin, tokenFor, type DbUser } from "./helpers";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const { offer_emails, promo_codes, promo_settings, subscriptions, users } = schema;

let admin: DbUser;
let adminToken: string;
const asAdmin = () => ({ headers: authHeaders(adminToken) });
const as = (token: string) => ({ headers: authHeaders(token) });

const RULES_OFF = {
  mock_trial_enabled: false,
  post_trial_enabled: false,
  post_trial_percent: 50,
  entry_trial_enabled: false,
};

let savedRules: typeof promo_settings.$inferSelect | undefined;

async function storeRules(values: Partial<typeof RULES_OFF> & { updated_by_user_id?: number | null; updated_at?: string }) {
  const set = { ...RULES_OFF, ...values, updated_at: values.updated_at ?? new Date().toISOString() };
  await db.insert(promo_settings).values({ id: 1, ...set }).onConflictDoUpdate({ target: promo_settings.id, set });
  invalidatePromoRules();
}

/**
 * `offer_emails.user_id` has no foreign key, so a fixture's row outlives the fixture unless it
 * goes first. Personal codes pin their orders the other way round, as in postTrialOffer.test.ts.
 */
async function wipe() {
  const mine = sql`(SELECT id FROM users WHERE email LIKE '%@test.com')`;
  await db.execute(sql`DELETE FROM offer_emails WHERE user_id IN ${mine}`);
  await db.execute(sql`DELETE FROM payment_orders WHERE promo_code_id IN
                       (SELECT id FROM promo_codes WHERE owner_user_id IN ${mine})`);
  await db.execute(sql`DELETE FROM promo_codes WHERE owner_user_id IN ${mine}`);
  await cleanup();
}

beforeAll(async () => {
  savedRules = await db.query.promo_settings.findFirst({ where: eq(promo_settings.id, 1) });
});

beforeEach(async () => {
  await storeRules({});
  await wipe();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
});

afterAll(async () => {
  await wipe();
  if (!savedRules) {
    await db.delete(promo_settings).where(eq(promo_settings.id, 1));
    invalidatePromoRules();
    return;
  }
  const by = savedRules.updated_by_user_id;
  const stillThere = by === null ? undefined : await db.query.users.findFirst({ where: eq(users.id, by) });
  await storeRules({
    mock_trial_enabled: savedRules.mock_trial_enabled,
    post_trial_enabled: savedRules.post_trial_enabled,
    post_trial_percent: savedRules.post_trial_percent,
    entry_trial_enabled: savedRules.entry_trial_enabled,
    updated_by_user_id: stillThere?.id ?? null,
    updated_at: savedRules.updated_at,
  });
});

/** A pupil outside the preview: every account outside the team. */
async function outsider(tag: string, o: { full_name?: string | null; role?: "STUDENT" | "TEACHER" } = {}) {
  const user = await createUser({
    email: `entry-${tag}@test.com`,
    full_name: o.full_name === undefined ? `Entry ${tag}` : o.full_name,
    role: o.role,
    subscription: o.role !== "TEACHER",
  });
  return { user, token: await tokenFor(user) };
}

const me = (token: string) => get("/auth/me", as(token));
const subscriptionOf = (userId: number) => db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, userId) });
const userRow = async (userId: number) => (await db.query.users.findFirst({ where: eq(users.id, userId) }))!;

async function setSubscription(userId: number, values: Partial<typeof subscriptions.$inferInsert>) {
  await db.update(subscriptions).set({ ...values, updated_at: new Date().toISOString() }).where(eq(subscriptions.user_id, userId));
}

// =============================================================================================
// The day
// =============================================================================================

describe("the 24-hour entry trial", () => {
  test("Off: opening the platform grants nothing and stamps nothing", async () => {
    const { user, token } = await outsider("off");
    expect((await me(token)).status).toBe(200);
    expect((await userRow(user.id)).entry_trial_at).toBeNull();
    expect((await subscriptionOf(user.id))!.plan).toBe("FREE");
  });

  test("On: the first /me grants a day of Standard, and says so in the same answer", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("on");
    const before = Date.now();

    const res = await me(token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subscription_plan).toBe("basic");

    const sub = (await subscriptionOf(user.id))!;
    expect(sub.plan).toBe("BASIC");
    expect(sub.status).toBe("ACTIVE");
    expect(sub.payment_provider).toBe("trial");
    expect(sub.payment_reference).toBe("entry_trial");
    const length = new Date(sub.expires_at!).getTime() - new Date(sub.starts_at!).getTime();
    expect(length).toBe(ENTRY_TRIAL_HOURS * HOUR_MS);
    expect(new Date(sub.expires_at!).getTime()).toBeGreaterThanOrEqual(before + ENTRY_TRIAL_HOURS * HOUR_MS - 1000);

    const row = await userRow(user.id);
    expect(row.entry_trial_at).not.toBeNull();
    // The free week is a separate gift, and the day does not spend it.
    expect(row.trial_redeemed_at).toBeNull();
  });

  test("once per pupil: a later /me, or one after the day lapsed, gives nothing more", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("once");
    await me(token);
    const first = (await subscriptionOf(user.id))!;

    await me(token);
    expect((await subscriptionOf(user.id))!.expires_at).toBe(first.expires_at);

    const lapsed = new Date(Date.now() - HOUR_MS).toISOString();
    await setSubscription(user.id, { expires_at: lapsed });
    await me(token);
    expect(new Date((await subscriptionOf(user.id))!.expires_at!).getTime()).toBe(new Date(lapsed).getTime());
  });

  test("the website's /users/me grants the day too, and its answer carries it", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("web");

    const res = await get("/users/me", as(token));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subscription.plan).toBe("basic");
    expect(body.subscription.status).toBe("active");
    // The dashboard's "your free hours have started" popup keys off this, against starts_at.
    expect(body.entry_trial_at).not.toBeNull();
    expect(new Date(body.entry_trial_at).getTime()).toBe(new Date(body.subscription.starts_at).getTime());

    const sub = (await subscriptionOf(user.id))!;
    expect(sub.payment_reference).toBe("entry_trial");
    expect((await userRow(user.id)).entry_trial_at).not.toBeNull();

    // Once per pupil across both routes: the app's /auth/me afterwards gives nothing more.
    await me(token);
    expect((await subscriptionOf(user.id))!.expires_at).toBe(sub.expires_at);
  });

  test("two tabs opening at once produce one day between them", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("race");
    const answers = await Promise.all([me(token), me(token), me(token)]);
    for (const a of answers) expect(a.status).toBe(200);
    expect((await userRow(user.id)).entry_trial_at).not.toBeNull();
    expect((await subscriptionOf(user.id))!.plan).toBe("BASIC");
  });

  test("a pupil who spent the free week still gets the day", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("week");
    await db.update(users).set({ trial_redeemed_at: new Date(Date.now() - 30 * DAY_MS).toISOString() }).where(eq(users.id, user.id));
    await setSubscription(user.id, {
      plan: "BASIC",
      payment_provider: "trial",
      expires_at: new Date(Date.now() - 23 * DAY_MS).toISOString(),
    });

    await me(token);
    const sub = (await subscriptionOf(user.id))!;
    expect(new Date(sub.expires_at!).getTime()).toBeGreaterThan(Date.now());
    expect(sub.payment_reference).toBe("entry_trial");
  });

  test("a paid plan running is left alone, and the pupil is not stamped, so the day waits", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("paid");
    const paidUntil = new Date(Date.now() + 40 * DAY_MS).toISOString();
    await setSubscription(user.id, { plan: "PREMIUM", payment_provider: "payme", expires_at: paidUntil });

    await me(token);
    const sub = (await subscriptionOf(user.id))!;
    expect(sub.plan).toBe("PREMIUM");
    expect(new Date(sub.expires_at!).getTime()).toBe(new Date(paidUntil).getTime());
    expect((await userRow(user.id)).entry_trial_at).toBeNull();

    // Lapsed: now it comes.
    await setSubscription(user.id, { expires_at: new Date(Date.now() - DAY_MS).toISOString() });
    await me(token);
    expect((await subscriptionOf(user.id))!.payment_reference).toBe("entry_trial");
  });

  test("a plan with no end date is left alone too", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("forever");
    await setSubscription(user.id, { plan: "BASIC", payment_provider: "manual", expires_at: null });
    await me(token);
    expect((await subscriptionOf(user.id))!.expires_at).toBeNull();
    expect((await userRow(user.id)).entry_trial_at).toBeNull();
  });

  test("a pupil with no subscription row at all gets one", async () => {
    await storeRules({ entry_trial_enabled: true });
    const user = await createUser({ email: "entry-norow@test.com", subscription: false });
    await me(await tokenFor(user));
    expect((await subscriptionOf(user.id))!.payment_reference).toBe("entry_trial");
  });

  test("staff are never given it", async () => {
    await storeRules({ entry_trial_enabled: true });
    const { user, token } = await outsider("teacher", { role: "TEACHER" });
    await me(token);
    expect((await userRow(user.id)).entry_trial_at).toBeNull();
    expect(await subscriptionOf(user.id)).toBeUndefined();
  });

  test("a tester gets it with the switch Off", async () => {
    const user = await createUser({ email: "entry-tester@test.com", is_preview: true });
    await me(await tokenFor(user));
    expect((await subscriptionOf(user.id))!.payment_reference).toBe("entry_trial");
  });

  test("when the day is over the pupil is offered Rule 2's discount, for Standard", async () => {
    await storeRules({ entry_trial_enabled: true, post_trial_enabled: true, post_trial_percent: 95 });
    const { user, token } = await outsider("after");
    await me(token);

    // Still inside the day: nothing yet.
    expect(await (await get("/promo-codes/my-offer", as(token))).json()).toBeNull();

    const ended = new Date(Date.now() - HOUR_MS).toISOString();
    await db.update(users).set({ entry_trial_at: new Date(Date.now() - 25 * HOUR_MS).toISOString() }).where(eq(users.id, user.id));
    await setSubscription(user.id, { expires_at: ended });

    const offer = await (await get("/promo-codes/my-offer", as(token))).json();
    expect(offer).not.toBeNull();
    expect(offer.code).toStartWith("SAT95-");
    expect(offer.discount_percent).toBe(95);
    const [row] = await db.select().from(promo_codes).where(eq(promo_codes.owner_user_id, user.id));
    expect(row!.scope).toBe("basic");
  });
});

describe("the entry-trial switch", () => {
  test("is saved beside the other rules, and leaving it out of a save leaves it as it was", async () => {
    const put = (json: Record<string, unknown>) => call("PUT", "/promo-codes/rules", { ...asAdmin(), json });
    let res = await put({ ...RULES_OFF, entry_trial_enabled: true });
    expect(res.status).toBe(200);
    expect((await res.json()).entry_trial_enabled).toBe(true);

    const { entry_trial_enabled: _, ...withoutIt } = RULES_OFF;
    res = await put(withoutIt);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entry_trial_enabled).toBe(true);
    expect(body.entry_trial_hours).toBe(ENTRY_TRIAL_HOURS);
  });
});

// =============================================================================================
// The email
// =============================================================================================

interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string | null;
}

/** Runs `body` with a fake Resend key and a scripted `fetch`; restores both whatever happens. */
async function withFakeResend(
  respond: (mail: SentMail) => { status: number; body: unknown },
  body: (mails: SentMail[]) => Promise<void>,
): Promise<void> {
  const realFetch = globalThis.fetch;
  const realKey = settings.resend_api_key;
  const mails: SentMail[] = [];
  settings.resend_api_key = "re_fake_for_tests";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
    const payload = JSON.parse(String(init?.body)) as { to: string[]; subject: string; html: string; text: string };
    const mail: SentMail = {
      to: payload.to[0]!,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      idempotencyKey: new Headers(init?.headers).get("Idempotency-Key"),
    };
    mails.push(mail);
    const answer = respond(mail);
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as typeof fetch;
  try {
    await body(mails);
  } finally {
    globalThis.fetch = realFetch;
    settings.resend_api_key = realKey;
  }
}

const accept = (mail: SentMail) => ({ status: 200, body: { id: `msg-${mail.to}` } });

const ledger = (userIds: number[]) => db.select().from(offer_emails).where(inArray(offer_emails.user_id, userIds));

const offerInput = {
  full_name: "Aziz <b>Karimov</b>",
  email: "aziz@example.com",
  percent: 95,
  code: null as string | null,
  price_full_uzs: 359_000,
  price_offer_uzs: 17_950,
  offer_days: 30,
  cta_url: "https://example.com/courses",
  site_url: "https://example.com",
  unsubscribe_url: "https://example.com/unsubscribe?t=1.sig",
};

describe("the discount email", () => {
  test("states both prices and the percent, and escapes the name", () => {
    const email = renderOfferEmail({ ...offerInput, free_hours: 24 });
    expect(email.subject).toContain("95% chegirma berildi");
    expect(email.subject.startsWith("Aziz, ")).toBe(true);
    expect(email.html).toContain(formatSom(359_000));
    expect(email.html).toContain(formatSom(17_950));
    expect(email.html).toContain("24 soat");
    expect(email.html).not.toContain("<b>Karimov</b>");
    expect(email.text).toMatch(/17\s950/);
  });

  test("without the day it promises no free hours", () => {
    const email = renderOfferEmail({ ...offerInput, free_hours: null });
    expect(email.html).not.toContain("soat bepul");
    expect(email.text).not.toContain("soat bepul");
  });

  test("a shared code is printed, with its price", () => {
    const email = renderOfferEmail({ ...offerInput, code: "SAT9900", percent: 97, price_offer_uzs: 9_900, free_hours: 24 });
    expect(email.html).toContain("SAT9900");
    expect(email.html).toContain(formatSom(9_900));
    expect(email.text).toContain("Promo kod: SAT9900");
    expect(email.html).not.toContain("faqat sizning akkauntingizda");
  });

  test("the terms come from Rule 2: 95% of 359 000 is 17 950", async () => {
    await storeRules({ post_trial_enabled: true, post_trial_percent: 95, entry_trial_enabled: true });
    const res = await get("/promo-codes/offer-emails/preview", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.html).toContain(formatSom(17_950));
    expect(body.html).toContain(formatSom(359_000));
  });
});

describe("GET /promo-codes/offer-emails", () => {
  test("admin only", async () => {
    const { token } = await outsider("nosy");
    expect((await get("/promo-codes/offer-emails", as(token))).status).toBe(403);
  });

  test("states the terms and counts the pupils", async () => {
    await storeRules({ post_trial_enabled: true, post_trial_percent: 95 });
    await outsider("count-a");
    const res = await get("/promo-codes/offer-emails", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.percent).toBe(95);
    expect(body.price_full_uzs).toBe(359_000);
    expect(body.price_offer_uzs).toBe(17_950);
    expect(body.offer_enabled).toBe(true);
    expect(body.eligible).toBeGreaterThanOrEqual(1);
    const { already_emailed, paying, offer_used, no_inbox } = body.excluded;
    expect(body.eligible + already_emailed + paying + offer_used + no_inbox).toBe(body.pupils_total);
  });
});

describe("POST /promo-codes/offer-emails/send", () => {
  const send = (after: number, limit = 20) =>
    post("/promo-codes/offer-emails/send", { ...asAdmin(), json: { limit, after_user_id: after } });

  test("503 with no mail key, claiming nobody", async () => {
    await storeRules({ post_trial_enabled: true });
    const { user } = await outsider("nokey");
    expect(settings.resend_api_key).toBe("");
    expect((await send(admin.id)).status).toBe(503);
    expect(await ledger([user.id])).toHaveLength(0);
  });

  test("refused while Rule 2 is Off: the email would promise a discount nobody is minted", async () => {
    const { user } = await outsider("ruleoff");
    await withFakeResend(accept, async (mails) => {
      const res = await send(admin.id);
      expect(res.status).toBe(400);
      expect(mails).toHaveLength(0);
    });
    expect(await ledger([user.id])).toHaveLength(0);
  });

  test("mails each eligible pupil once, and leaves out the paying and the spent", async () => {
    await storeRules({ post_trial_enabled: true, post_trial_percent: 95, entry_trial_enabled: true });
    const fresh = await outsider("s-fresh", { full_name: "Aziz Karimov" });
    const hadDay = await outsider("s-hadday");
    await db.update(users).set({ entry_trial_at: new Date(Date.now() - 3 * DAY_MS).toISOString() }).where(eq(users.id, hadDay.user.id));
    const paying = await outsider("s-paying");
    await setSubscription(paying.user.id, { plan: "PREMIUM", payment_provider: "payme", expires_at: null });
    const onDay = await outsider("s-onday");
    await setSubscription(onDay.user.id, {
      plan: "BASIC",
      payment_provider: "trial",
      expires_at: new Date(Date.now() + 5 * HOUR_MS).toISOString(),
    });
    const spent = await outsider("s-spent");
    await db.insert(promo_codes).values({
      code: `SAT50-SPENT${spent.user.id}`,
      description: "spent fixture",
      discount_percent: 50,
      kind: "discount",
      is_active: true,
      owner_user_id: spent.user.id,
      created_by_user_id: spent.user.id,
      used_at: new Date().toISOString(),
      used_by_user_id: spent.user.id,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    await withFakeResend(accept, async (mails) => {
      const res = await send(admin.id);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.stopped).toBeNull();
      expect(body.remaining).toBe(0);

      const to = mails.map((m) => m.to);
      expect(to.filter((t) => t === fresh.user.email)).toHaveLength(1);
      expect(to.filter((t) => t === hadDay.user.email)).toHaveLength(1);
      // A pupil inside a trial is not paying, so they are told the price for when it ends.
      expect(to.filter((t) => t === onDay.user.email)).toHaveLength(1);
      expect(to).not.toContain(paying.user.email);
      expect(to).not.toContain(spent.user.email);

      const aziz = mails.find((m) => m.to === fresh.user.email)!;
      expect(aziz.subject.startsWith("Aziz, ")).toBe(true);
      expect(aziz.idempotencyKey).toBe(`offer-email-${fresh.user.id}`);
      expect(aziz.html).toContain("24 soat");
      // The day is promised only to a pupil who has not had it.
      expect(mails.find((m) => m.to === hadDay.user.email)!.html).not.toContain("soat bepul");

      // Pressing Send again mails nobody twice.
      const again = await (await send(admin.id)).json();
      expect(again.sent).toBe(0);
      expect(mails.filter((m) => m.to === fresh.user.email)).toHaveLength(1);
    });

    const rows = await ledger([fresh.user.id, hadDay.user.id, onDay.user.id, paying.user.id, spent.user.id]);
    expect(rows.map((r) => r.user_id).sort()).toEqual([fresh.user.id, hadDay.user.id, onDay.user.id].sort());
    for (const r of rows) expect(r.provider_message_id).not.toBeNull();
  });

  test("a refused address is given back for a later run", async () => {
    await storeRules({ post_trial_enabled: true });
    const { user } = await outsider("refused");
    await withFakeResend(
      () => ({ status: 422, body: { name: "validation_error", message: "Invalid `to` field." } }),
      async () => {
        const body = await (await send(admin.id)).json();
        expect(body.failed.map((f: { user_id: number }) => f.user_id)).toContain(user.id);
      },
    );
    expect(await ledger([user.id])).toHaveLength(0);
  });

  test("an exhausted quota stops the run and claims nobody", async () => {
    await storeRules({ post_trial_enabled: true });
    const { user } = await outsider("quota");
    await withFakeResend(
      () => ({ status: 429, body: { name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." } }),
      async () => {
        const body = await (await send(admin.id)).json();
        expect(body.stopped).toBe("quota");
        expect(body.sent).toBe(0);
      },
    );
    expect(await ledger([user.id])).toHaveLength(0);
  });
});

describe("POST /promo-codes/offer-emails/test and /send-to", () => {
  test("the test goes to the admin alone and marks nobody", async () => {
    const { user } = await outsider("bystander");
    await withFakeResend(accept, async (mails) => {
      const res = await post("/promo-codes/offer-emails/test", asAdmin());
      expect(res.status).toBe(200);
      expect(mails.map((m) => m.to)).toEqual([admin.email]);
      expect(mails[0]!.subject.startsWith("[TEST] ")).toBe(true);
    });
    expect(await ledger([user.id])).toHaveLength(0);
  });

  test("the test is a 503 with no mail key", async () => {
    expect((await post("/promo-codes/offer-emails/test", asAdmin())).status).toBe(503);
  });

  test("send-to mails the pupil named once, and the big send then leaves them alone", async () => {
    await storeRules({ post_trial_enabled: true });
    const { user } = await outsider("named");
    await withFakeResend(accept, async (mails) => {
      const res = await post("/promo-codes/offer-emails/send-to", { ...asAdmin(), json: { emails: [user.email, "nobody-here@test.com"] } });
      expect(res.status).toBe(200);
      const { results } = await res.json();
      expect(results[0].status).toBe("sent");
      expect(results[1].status).toBe("not_sent");

      const twice = await (await post("/promo-codes/offer-emails/send-to", { ...asAdmin(), json: { emails: [user.email] } })).json();
      expect(twice.results[0].status).toBe("not_sent");

      await post("/promo-codes/offer-emails/send", { ...asAdmin(), json: { limit: 20, after_user_id: admin.id } });
      expect(mails.filter((m) => m.to === user.email)).toHaveLength(1);
    });
  });

  test("send-to is refused while Rule 2 is Off", async () => {
    const { user } = await outsider("named-off");
    await withFakeResend(accept, async (mails) => {
      const res = await post("/promo-codes/offer-emails/send-to", { ...asAdmin(), json: { emails: [user.email] } });
      expect(res.status).toBe(400);
      expect(mails).toHaveLength(0);
    });
  });
});
