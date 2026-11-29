/**
 * Unsubscribing from the bulk emails: the signed link (lib/unsubscribe.ts), the four
 * `/api/v1/email/*` routes, and the three bulk sends that honour the list - the discount offer,
 * the free-week reminder and the admin broadcast.
 *
 * No real mail leaves: every send runs with a fake Resend key and a scripted `fetch`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { renderOfferEmail } from "../src/lib/offerEmail";
import { sendBroadcastEmail } from "../src/lib/email";
import { renderTrialReminderEmail } from "../src/lib/trialReminderEmail";
import {
  listUnsubscribeHeaders,
  oneClickUnsubscribeUrl,
  readUnsubscribeToken,
  unsubscribePageUrl,
  unsubscribeToken,
} from "../src/lib/unsubscribe";
import { resetRateLimit } from "../src/middleware/rateLimit";
import { emailHint } from "../src/modules/email/routes";
import { invalidatePromoRules } from "../src/modules/promoCodes/rules";
import { app, authHeaders, cleanup, createUser, get, post, testAdmin, tokenFor, type DbUser } from "./helpers";

const DAY_MS = 86_400_000;

const { email_unsubscribes, offer_emails, promo_codes, promo_settings, trial_reminders, users } = schema;

let admin: DbUser;
let adminToken: string;
const asAdmin = () => ({ headers: authHeaders(adminToken) });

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

/** `email_unsubscribes` and `offer_emails` have no foreign key, so their rows go first. */
async function wipe() {
  const mine = sql`(SELECT id FROM users WHERE email LIKE '%@test.com')`;
  await db.execute(sql`DELETE FROM email_unsubscribes WHERE user_id IN ${mine}`);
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

const pupil = (tag: string) => createUser({ email: `unsub-${tag}@test.com`, full_name: `Unsub ${tag}` });

const optOut = (userId: number, source = "page") => db.insert(email_unsubscribes).values({ user_id: userId, source });

const optOutRow = (userId: number) =>
  db.query.email_unsubscribes.findFirst({ where: eq(email_unsubscribes.user_id, userId) });

/** The query part of an address this file builds, as the routes see it. */
const tokenIn = (url: string) => new URL(url).searchParams.get("t")!;

let seq = 0;

/** A minted free-week code for `user`, like issueTrialPromo makes. */
async function trialCode(user: DbUser) {
  seq += 1;
  const now = Date.now();
  const [row] = await db
    .insert(promo_codes)
    .values({
      code: `TRIAL-7D-UN${user.id}X${seq}`,
      description: "unsubscribe fixture",
      discount_percent: 100,
      expires_at: new Date(now + 10 * DAY_MS).toISOString(),
      is_active: true,
      kind: "trial",
      duration_days: 7,
      owner_user_id: user.id,
      created_by_user_id: user.id,
      created_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
    })
    .returning();
  return row!;
}

interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string> | undefined;
}

/** Runs `body` with a fake Resend key and a scripted `fetch`; restores both whatever happens. */
async function withFakeResend(body: (mails: SentMail[]) => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  const realKey = settings.resend_api_key;
  const mails: SentMail[] = [];
  settings.resend_api_key = "re_fake_for_tests";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
    const payload = JSON.parse(String(init?.body)) as {
      to: string[];
      subject: string;
      html: string;
      text: string;
      headers?: Record<string, string>;
    };
    mails.push({ to: payload.to[0]!, subject: payload.subject, html: payload.html, text: payload.text, headers: payload.headers });
    return new Response(JSON.stringify({ id: `msg-${payload.to[0]}` }), { status: 200 });
  }) as typeof fetch;
  try {
    await body(mails);
  } finally {
    globalThis.fetch = realFetch;
    settings.resend_api_key = realKey;
  }
}

/** A raw request, for the bodies the JSON helpers cannot send. */
function request(method: "GET" | "POST", path: string, init: { body?: string; type?: string } = {}) {
  resetRateLimit();
  const headers: Record<string, string> = {};
  if (init.type) headers["content-type"] = init.type;
  return app.request(`/api/v1${path}`, { method, headers, body: init.body });
}

// =============================================================================================
// The link
// =============================================================================================

describe("the token", () => {
  test("names the account it was signed for", () => {
    expect(readUnsubscribeToken(unsubscribeToken(42))).toBe(42);
    expect(readUnsubscribeToken(` ${unsubscribeToken(7)} `)).toBe(7);
  });

  test("another number, a changed signature, or junk is nobody", () => {
    const [, sig] = unsubscribeToken(42).split(".");
    expect(readUnsubscribeToken(`43.${sig}`)).toBeNull();
    const flipped = sig!.slice(0, -1) + (sig!.endsWith("A") ? "B" : "A");
    expect(readUnsubscribeToken(`42.${flipped}`)).toBeNull();
    expect(readUnsubscribeToken(`42.${sig!.slice(0, -1)}`)).toBeNull();
    for (const junk of ["", "42", "42.", ".abc", "0.abc", "-1.abc", "99999999999.abc", null, undefined]) {
      expect(readUnsubscribeToken(junk)).toBeNull();
    }
  });

  test("a new JWT secret retires every link", () => {
    const token = unsubscribeToken(42);
    const real = settings.jwt_secret_key;
    settings.jwt_secret_key = `${real}-rotated`;
    try {
      expect(readUnsubscribeToken(token)).toBeNull();
    } finally {
      settings.jwt_secret_key = real;
    }
    expect(readUnsubscribeToken(token)).toBe(42);
  });

  test("the page link goes to the site, the header to the API, with the POST flag", () => {
    const site = settings.frontend_url.replace(/\/+$/, "");
    expect(unsubscribePageUrl(5)).toBe(`${site}/unsubscribe?t=${unsubscribeToken(5)}`);
    expect(oneClickUnsubscribeUrl(5)).toBe(`${site}/api/v1/email/unsubscribe?t=${unsubscribeToken(5)}`);
    expect(listUnsubscribeHeaders(5)).toEqual({
      "List-Unsubscribe": `<${oneClickUnsubscribeUrl(5)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  test("the hint shows enough to recognise the address and no more", () => {
    expect(emailHint("aziz@gmail.com")).toBe("a***z@gmail.com");
    expect(emailHint("ab@mail.uz")).toBe("a***@mail.uz");
    expect(emailHint("a@mail.uz")).toBe("a***@mail.uz");
    expect(emailHint("nonsense")).toBe("***");
  });
});

// =============================================================================================
// The routes
// =============================================================================================

describe("/email routes", () => {
  test("a mail client's one-click: form body, token in the address, no sign-in", async () => {
    const user = await pupil("oneclick");
    const t = encodeURIComponent(unsubscribeToken(user.id));
    const res = await request("POST", `/email/unsubscribe?t=${t}`, {
      type: "application/x-www-form-urlencoded",
      body: "List-Unsubscribe=One-Click",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email_hint: emailHint(user.email), unsubscribed: true });
    expect((await optOutRow(user.id))?.source).toBe("one_click");

    // Pressed again: still 200, still one row, first source kept.
    const again = await request("POST", `/email/unsubscribe?t=${t}`, {
      type: "application/x-www-form-urlencoded",
      body: "List-Unsubscribe=One-Click",
    });
    expect(again.status).toBe(200);
    expect((await optOutRow(user.id))?.source).toBe("one_click");
  });

  test("the site's page: token in a JSON body", async () => {
    const user = await pupil("page");
    const res = await post("/email/unsubscribe", { json: { token: unsubscribeToken(user.id) } });
    expect(res.status).toBe(200);
    expect((await res.json()).unsubscribed).toBe(true);
    expect((await optOutRow(user.id))?.source).toBe("page");
  });

  test("a bad token is a 400, a deleted account a 404, and neither writes anything", async () => {
    const user = await pupil("bad");
    const forged = `${user.id}.${"A".repeat(22)}`;
    expect((await post("/email/unsubscribe", { json: { token: forged } })).status).toBe(400);
    expect((await post("/email/unsubscribe")).status).toBe(400);
    expect((await request("POST", "/email/unsubscribe", { type: "text/plain", body: "x".repeat(5000) })).status).toBe(400);
    expect((await get(`/email/status?t=${forged}`)).status).toBe(400);
    expect(await optOutRow(user.id)).toBeUndefined();

    const gone = unsubscribeToken(2_147_483_000);
    expect((await post("/email/unsubscribe", { json: { token: gone } })).status).toBe(404);
  });

  test("opening the header's address in a browser only redirects to the page that asks", async () => {
    const user = await pupil("get");
    const token = unsubscribeToken(user.id);
    const res = await request("GET", `/email/unsubscribe?t=${encodeURIComponent(token)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(unsubscribePageUrl(user.id));
    expect(await optOutRow(user.id)).toBeUndefined();
  });

  test("status, then resubscribe takes the account off the list", async () => {
    const user = await pupil("status");
    const token = unsubscribeToken(user.id);
    expect(await (await get(`/email/status?t=${token}`)).json()).toEqual({
      email_hint: emailHint(user.email),
      unsubscribed: false,
    });
    await optOut(user.id);
    expect((await (await get(`/email/status?t=${token}`)).json()).unsubscribed).toBe(true);

    const res = await post("/email/resubscribe", { json: { token } });
    expect(res.status).toBe(200);
    expect((await res.json()).unsubscribed).toBe(false);
    expect(await optOutRow(user.id)).toBeUndefined();
    expect((await post("/email/resubscribe", { json: { token: "1.nope" } })).status).toBe(400);
  });
});

// =============================================================================================
// The emails
// =============================================================================================

describe("the emails carry the link", () => {
  test("the offer email, in both its HTML and its text", () => {
    const url = "https://example.com/unsubscribe?t=9.sig&x=<b>";
    const email = renderOfferEmail({
      full_name: "Aziz",
      email: "aziz@example.com",
      percent: 95,
      code: null,
      price_full_uzs: 359_000,
      price_offer_uzs: 17_950,
      offer_days: 30,
      cta_url: "https://example.com/courses",
      site_url: "https://example.com",
      free_hours: null,
      unsubscribe_url: url,
    });
    expect(email.html).toContain("https://example.com/unsubscribe?t=9.sig&amp;x=&lt;b&gt;");
    expect(email.html).not.toContain("x=<b>");
    expect(email.html).toContain("Obunadan chiqish");
    expect(email.text).toContain(`Obunadan chiqish: ${url}`);
  });

  test("the reminder email", () => {
    const reminder = renderTrialReminderEmail({
      full_name: "Dilnoza",
      email: "dilnoza@example.com",
      code: "TRIAL-7D-X",
      days: 7,
      claim_until: null,
      reopened: false,
      cta_url: "https://example.com/dashboard",
      site_url: "https://example.com",
      unsubscribe_url: unsubscribePageUrl(9),
    });
    expect(reminder.html).toContain("Obunadan chiqish");
    expect(reminder.html).toContain(unsubscribePageUrl(9));
    expect(reminder.text).toContain(`Obunadan chiqish: ${unsubscribePageUrl(9)}`);
  });

  test("a broadcast copy gets its own footer link and one-click header", async () => {
    const user = await pupil("broadcast");
    await withFakeResend(async (mails) => {
      await sendBroadcastEmail({ id: user.id, email: user.email }, "Hello", "line1<br>line2");
      expect(mails).toHaveLength(1);
      expect(mails[0]!.to).toBe(user.email);
      expect(mails[0]!.html.startsWith("line1<br>line2")).toBe(true);
      expect(mails[0]!.html).toContain(unsubscribePageUrl(user.id));
      expect(mails[0]!.headers).toEqual(listUnsubscribeHeaders(user.id));
    });
  });
});

// =============================================================================================
// The bulk sends leave the opted-out alone
// =============================================================================================

describe("the discount offer", () => {
  test("counts the opted-out on their own, apart from the eligible", async () => {
    await storeRules({ post_trial_enabled: true, post_trial_percent: 95 });
    await pupil("o-stays");
    const left = await pupil("o-left");
    const before = await (await get("/promo-codes/offer-emails", asAdmin())).json();
    await optOut(left.id);
    const after = await (await get("/promo-codes/offer-emails", asAdmin())).json();
    expect(after.excluded.unsubscribed).toBe(before.excluded.unsubscribed + 1);
    expect(after.eligible).toBe(before.eligible - 1);
    const { already_emailed, paying, offer_used, unsubscribed, no_inbox } = after.excluded;
    expect(after.eligible + already_emailed + paying + offer_used + unsubscribed + no_inbox).toBe(after.pupils_total);
  });

  test("the send skips them, and every copy it sends carries the pupil's own link", async () => {
    await storeRules({ post_trial_enabled: true, post_trial_percent: 95 });
    const stays = await pupil("os-stays");
    const left = await pupil("os-left");
    await optOut(left.id);
    await withFakeResend(async (mails) => {
      const res = await post("/promo-codes/offer-emails/send", { ...asAdmin(), json: { limit: 20, after_user_id: admin.id } });
      expect(res.status).toBe(200);
      expect(mails.map((m) => m.to)).toContain(stays.email);
      expect(mails.map((m) => m.to)).not.toContain(left.email);
      const copy = mails.find((m) => m.to === stays.email)!;
      expect(copy.headers).toEqual(listUnsubscribeHeaders(stays.id));
      expect(copy.html).toContain(unsubscribePageUrl(stays.id));
      expect(readUnsubscribeToken(tokenIn(copy.headers!["List-Unsubscribe"]!.slice(1, -1)))).toBe(stays.id);
    });
    const ledger = await db.select().from(offer_emails).where(inArray(offer_emails.user_id, [stays.id, left.id]));
    expect(ledger.map((r) => r.user_id)).toEqual([stays.id]);
  });

  test("send-to says why it will not mail an opted-out pupil", async () => {
    await storeRules({ post_trial_enabled: true });
    const left = await pupil("ot-left");
    await optOut(left.id);
    await withFakeResend(async (mails) => {
      const res = await post("/promo-codes/offer-emails/send-to", { ...asAdmin(), json: { emails: [left.email] } });
      expect(res.status).toBe(200);
      const { results } = await res.json();
      expect(results[0].status).toBe("not_sent");
      expect(results[0].reason).toBe("Unsubscribed from these emails");
      expect(mails).toHaveLength(0);
    });
  });

  test("the admin's test copy carries the one-click header too", async () => {
    await withFakeResend(async (mails) => {
      expect((await post("/promo-codes/offer-emails/test", asAdmin())).status).toBe(200);
      expect(mails.map((m) => m.to)).toEqual([admin.email]);
      expect(mails[0]!.headers).toEqual(listUnsubscribeHeaders(admin.id));
    });
  });
});

describe("the free-week reminder", () => {
  test("counts, skips and refuses the opted-out", async () => {
    const stays = await pupil("r-stays");
    await trialCode(stays);
    const left = await pupil("r-left");
    await trialCode(left);
    const before = await (await get("/promo-codes/trial-reminders", asAdmin())).json();
    await optOut(left.id);
    const after = await (await get("/promo-codes/trial-reminders", asAdmin())).json();
    expect(after.excluded.unsubscribed).toBe(before.excluded.unsubscribed + 1);
    expect(after.eligible).toBe(before.eligible - 1);

    await withFakeResend(async (mails) => {
      const res = await post("/promo-codes/trial-reminders/send", { ...asAdmin(), json: { limit: 20, after_user_id: admin.id } });
      expect(res.status).toBe(200);
      expect(mails.map((m) => m.to)).toContain(stays.email);
      expect(mails.map((m) => m.to)).not.toContain(left.email);
      const copy = mails.find((m) => m.to === stays.email)!;
      expect(copy.headers).toEqual(listUnsubscribeHeaders(stays.id));
      expect(copy.html).toContain(unsubscribePageUrl(stays.id));

      mails.length = 0;
      const named = await post("/promo-codes/trial-reminders/send-to", { ...asAdmin(), json: { emails: [left.email] } });
      expect(named.status).toBe(200);
      const { results } = await named.json();
      expect(results[0].status).toBe("not_sent");
      expect(results[0].reason).toBe("Unsubscribed from these emails");
      expect(mails).toHaveLength(0);
    });
    const reminded = await db.select().from(trial_reminders).where(inArray(trial_reminders.user_id, [stays.id, left.id]));
    expect(reminded.map((r) => r.user_id)).toEqual([stays.id]);
  });

  test("the admin's test copy carries the one-click header too", async () => {
    await withFakeResend(async (mails) => {
      expect((await post("/promo-codes/trial-reminders/test", asAdmin())).status).toBe(200);
      expect(mails[0]!.headers).toEqual(listUnsubscribeHeaders(admin.id));
    });
  });
});
