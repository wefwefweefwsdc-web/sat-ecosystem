/**
 * The free-week reminder email (modules/promoCodes/reminders.ts).
 *
 * What each promise here is guarding:
 *
 *  - **The right pupils.** One email per pupil, about their newest unclaimed code, and only to
 *    an active student who never had a free week, has no paid plan running and has an inbox.
 *  - **Once, ever.** However many times Send is pressed, and by however many admins at once.
 *  - **The code works when they click.** A lapsed code is reopened for at least seven days, and
 *    a deadline is only ever moved later.
 *  - **A refusal costs nothing.** A pupil the provider refused is given back for the next run;
 *    "slow down" and "out of quota" stop the run instead of burning through the list.
 *  - **Nothing pretends.** With no mail key the server refuses outright rather than marking
 *    pupils as emailed that were never sent anything.
 *
 * No request leaves the machine: the cases that send replace `fetch` and set a fake key for
 * their own duration, the way test/email.test.ts does.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like, sql } from "drizzle-orm";
import { GENERATED_ACCOUNT_DEFAULT_DOMAIN } from "@sat/contracts";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { endOfTashkentDay, firstName, uzbekDate } from "../src/lib/trialReminderEmail";
import { REMINDER_CLAIM_DAYS, claimUntilFor } from "../src/modules/promoCodes/reminders";
import { authHeaders, cleanup, createUser, get, post, testAdmin, tokenFor, type DbUser } from "./helpers";

const DAY_MS = 86_400_000;
const GEN_EMAIL_LIKE = `rem-%@${GENERATED_ACCOUNT_DEFAULT_DOMAIN}`;

const { promo_codes, subscriptions, trial_reminders, users } = schema;

let admin: DbUser;
let adminToken: string;
const asAdmin = () => ({ headers: authHeaders(adminToken) });

/**
 * An activated code is pinned by `used_by_user_id`, which has no ON DELETE action, so the codes
 * go before their owners. Their reminders and redemptions cascade with them.
 */
async function wipe() {
  await db.execute(sql`DELETE FROM promo_codes WHERE owner_user_id IN
                       (SELECT id FROM users WHERE email LIKE '%@test.com' OR email LIKE ${GEN_EMAIL_LIKE})`);
  await db.delete(users).where(like(users.email, GEN_EMAIL_LIKE));
  await cleanup();
}

beforeEach(async () => {
  await wipe();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
});
afterEach(wipe);

let seq = 0;

/** A minted free-week code for `user`, like issueTrialPromo makes, with the dates a case needs. */
async function trialCode(
  user: DbUser,
  o: { expiresInDays: number; createdDaysAgo?: number; is_active?: boolean } = { expiresInDays: 10 },
) {
  seq += 1;
  const now = Date.now();
  const [row] = await db
    .insert(promo_codes)
    .values({
      code: `TRIAL-7D-RM${user.id}X${seq}`,
      description: "reminder fixture",
      discount_percent: 100,
      expires_at: new Date(now + o.expiresInDays * DAY_MS).toISOString(),
      is_active: o.is_active ?? true,
      kind: "trial",
      duration_days: 7,
      owner_user_id: user.id,
      created_by_user_id: user.id,
      created_at: new Date(now - (o.createdDaysAgo ?? 0) * DAY_MS).toISOString(),
      updated_at: new Date(now).toISOString(),
    })
    .returning();
  return row!;
}

async function pupil(tag: string, fullName: string | null = `Pupil ${tag}`) {
  return createUser({ email: `rem-${tag}@test.com`, full_name: fullName });
}

async function codeRow(id: number) {
  return (await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, id) }))!;
}

async function remindersFor(userIds: number[]) {
  return db.select().from(trial_reminders).where(inArray(trial_reminders.user_id, userIds));
}

interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string | null;
}

type Responder = (mail: SentMail) => { status: number; body: unknown };

const accept: Responder = (mail) => ({ status: 200, body: { id: `msg-${mail.to}` } });

/** Runs `body` with a fake Resend key and a scripted `fetch`; restores both whatever happens. */
async function withFakeResend(respond: Responder, body: (mails: SentMail[]) => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  const realKey = settings.resend_api_key;
  const mails: SentMail[] = [];
  settings.resend_api_key = "re_fake_for_tests";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
    const payload = JSON.parse(String(init?.body)) as { to: string[]; subject: string; html: string; text: string };
    const headers = new Headers(init?.headers);
    const mail: SentMail = {
      to: payload.to[0]!,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      idempotencyKey: headers.get("Idempotency-Key"),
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

/** Every eligible pupil from `after` on, the way the admin screen drives a run. */
async function sendAll(after: number, limit = 20) {
  const results = [];
  let cursor = after;
  for (let i = 0; i < 20; i += 1) {
    const res = await post("/promo-codes/trial-reminders/send", { ...asAdmin(), json: { limit, after_user_id: cursor } });
    expect(res.status).toBe(200);
    const body = await res.json();
    results.push(body);
    cursor = body.next_after_user_id;
    if (body.remaining === 0 || body.stopped) break;
  }
  return results;
}

const summary = async () => (await get("/promo-codes/trial-reminders", asAdmin())).json();

// =============================================================================================
// The email itself
// =============================================================================================

describe("the email", () => {
  test("is Uzbek, names the code and deadline, and escapes what the pupil typed", async () => {
    const res = await get("/promo-codes/trial-reminders/preview", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subject).toContain("7 kunlik bepul Standard");
    expect(body.html).toContain("TRIAL-7D-K7M2QX");
    expect(body.html).toContain("Bepul haftani faollashtirish");
    expect(body.text).toContain("TRIAL-7D-K7M2QX");
    // The deadline is printed as the date the sample's code would carry.
    const deadline = uzbekDate(claimUntilFor(new Date().toISOString(), new Date())!);
    expect(body.html).toContain(`${deadline}gacha`);
  });

  test("a name with markup in it is shown, not run", async () => {
    const hostile = await createUser({
      email: "rem-hostile-admin@test.com",
      full_name: "<img src=x onerror=alert(1)> Karimov",
      role: "ADMIN",
      subscription: false,
    });
    const res = await get("/promo-codes/trial-reminders/preview", { headers: authHeaders(await tokenFor(hostile)) });
    const body = await res.json();
    expect(body.html).not.toContain("<img src=x");
    expect(body.html).toContain("&lt;img");
  });

  test("the lapsed wording says the code was reopened", async () => {
    const fresh = await (await get("/promo-codes/trial-reminders/preview", asAdmin())).json();
    const reopened = await (await get("/promo-codes/trial-reminders/preview?reopened=true", asAdmin())).json();
    expect(fresh.html).not.toContain("qayta ochdik");
    expect(reopened.html).toContain("qayta ochdik");
  });

  test("first name: one word, no control characters, null when there is nothing", () => {
    expect(firstName("Aziz Karimov")).toBe("Aziz");
    expect(firstName("  ")).toBeNull();
    expect(firstName(null)).toBeNull();
    expect(firstName("Bad\r\nBcc: x@y.z")).toBe("Bad");
  });

  test("a deadline is the end of a Tashkent day, and is printed as that day", () => {
    // 2026-10-04 20:30 UTC is already 5 October, 01:30, in Tashkent.
    const end = endOfTashkentDay(new Date("2026-10-04T20:30:00Z"));
    expect(end.toISOString()).toBe("2026-10-05T18:59:59.000Z");
    expect(uzbekDate(end.toISOString(), new Date("2026-10-01T00:00:00Z"))).toBe("5-oktabr");
    expect(uzbekDate("2027-01-03T10:00:00Z", new Date("2026-12-30T00:00:00Z"))).toBe("3-yanvar, 2027-yil");
  });

  test("claim deadline: at least seven days out, never earlier than the code's own", () => {
    const now = new Date("2026-10-05T12:00:00Z");
    const floor = endOfTashkentDay(new Date(now.getTime() + REMINDER_CLAIM_DAYS * DAY_MS)).toISOString();
    expect(claimUntilFor("2026-09-01T00:00:00Z", now)).toBe(floor); // lapsed: reopened
    expect(claimUntilFor("2026-10-07T00:00:00Z", now)).toBe(floor); // two days left: topped up
    expect(claimUntilFor("2026-10-20 08:00:00+00", now)).toBe("2026-10-20T18:59:59.000Z"); // later: kept
    expect(claimUntilFor(null, now)).toBeNull();
  });
});

// =============================================================================================
// Who is counted, and who is left out
// =============================================================================================

describe("GET /promo-codes/trial-reminders", () => {
  test("admin only", async () => {
    const student = await pupil("nosy");
    const res = await get("/promo-codes/trial-reminders", { headers: authHeaders(await tokenFor(student)) });
    expect(res.status).toBe(403);
    const send = await post("/promo-codes/trial-reminders/send", {
      headers: authHeaders(await tokenFor(student)),
      json: { limit: 1 },
    });
    expect(send.status).toBe(403);
  });

  test("one bucket per pupil: eligible, already paying, no inbox - and the rest not at all", async () => {
    const before = await summary();

    const valid = await pupil("valid");
    await trialCode(valid, { expiresInDays: 5 });

    const lapsed = await pupil("lapsed");
    await trialCode(lapsed, { expiresInDays: -3, createdDaysAgo: 17 });

    // Three mocks, three codes, one pupil.
    const many = await pupil("many");
    await trialCode(many, { expiresInDays: -10, createdDaysAgo: 24 });
    await trialCode(many, { expiresInDays: -1, createdDaysAgo: 15 });
    await trialCode(many, { expiresInDays: 12, createdDaysAgo: 2 });

    const paying = await pupil("paying");
    await trialCode(paying);
    await db
      .update(subscriptions)
      .set({ plan: "BASIC", status: "ACTIVE", expires_at: new Date(Date.now() + 20 * DAY_MS).toISOString() })
      .where(eq(subscriptions.user_id, paying.id));

    const generated = await createUser({ email: `rem-gen1@${GENERATED_ACCOUNT_DEFAULT_DOMAIN}`, full_name: "Gen" });
    await trialCode(generated);

    // Not counted at all: had their week, not a student, switched off, code switched off.
    const hadWeek = await pupil("hadweek");
    await trialCode(hadWeek);
    await db.update(users).set({ trial_redeemed_at: new Date().toISOString() }).where(eq(users.id, hadWeek.id));
    const teacher = await createUser({ email: "rem-teacher@test.com", role: "TEACHER" });
    await trialCode(teacher);
    const inactive = await createUser({ email: "rem-inactive@test.com", is_active: false });
    await trialCode(inactive);
    const killed = await pupil("killed");
    await trialCode(killed, { expiresInDays: 5, is_active: false });

    const after = await summary();
    expect(after.pupils_total - before.pupils_total).toBe(5);
    expect(after.eligible - before.eligible).toBe(3);
    expect(after.lapsed - before.lapsed).toBe(1);
    expect(after.excluded.paying - before.excluded.paying).toBe(1);
    expect(after.excluded.no_inbox - before.excluded.no_inbox).toBe(1);
    expect(after.excluded.already_emailed - before.excluded.already_emailed).toBe(0);
    expect(after.claim_days).toBe(REMINDER_CLAIM_DAYS);
  });
});

// =============================================================================================
// Sending
// =============================================================================================

describe("POST /promo-codes/trial-reminders/send", () => {
  test("refuses outright, claiming nobody, when the server cannot send mail", async () => {
    const p = await pupil("nokey");
    await trialCode(p);
    expect(settings.resend_api_key).toBe("");
    const res = await post("/promo-codes/trial-reminders/send", { ...asAdmin(), json: { limit: 5 } });
    expect(res.status).toBe(503);
    expect(await remindersFor([p.id])).toHaveLength(0);
  });

  test("mails each pupil once about their newest code, reopens a lapsed one, and records it", async () => {
    const start = admin.id;
    const valid = await pupil("s-valid", "Aziz Karimov");
    const validCode = await trialCode(valid, { expiresInDays: 10 });
    const lapsed = await pupil("s-lapsed", null);
    const lapsedCode = await trialCode(lapsed, { expiresInDays: -2, createdDaysAgo: 16 });
    const many = await pupil("s-many");
    const oldCode = await trialCode(many, { expiresInDays: -9, createdDaysAgo: 23 });
    const newest = await trialCode(many, { expiresInDays: 3, createdDaysAgo: 11 });
    const paying = await pupil("s-paying");
    await trialCode(paying);
    await db
      .update(subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: null })
      .where(eq(subscriptions.user_id, paying.id));

    await withFakeResend(accept, async (mails) => {
      const sentAt = Date.now();
      const runs = await sendAll(start);
      expect(runs.at(-1)!.stopped).toBeNull();

      const to = mails.map((m) => m.to);
      expect(to.filter((t) => t === valid.email)).toHaveLength(1);
      expect(to.filter((t) => t === lapsed.email)).toHaveLength(1);
      expect(to.filter((t) => t === many.email)).toHaveLength(1);
      expect(to).not.toContain(paying.email);

      const aziz = mails.find((m) => m.to === valid.email)!;
      expect(aziz.subject.startsWith("Aziz, ")).toBe(true);
      expect(aziz.html).toContain(validCode.code);
      expect(aziz.text).toContain(validCode.code);
      expect(aziz.idempotencyKey).toBe(`trial-reminder-${valid.id}-${validCode.id}`);
      expect(aziz.html).not.toContain("qayta ochdik");

      const anon = mails.find((m) => m.to === lapsed.email)!;
      expect(anon.subject.startsWith("7 kunlik")).toBe(true);
      expect(anon.html).toContain("qayta ochdik");

      const manyMail = mails.find((m) => m.to === many.email)!;
      expect(manyMail.html).toContain(newest.code);
      expect(manyMail.html).not.toContain(oldCode.code);

      // The ledger holds one accepted row per pupil, naming the code that was sent.
      const rows = await remindersFor([valid.id, lapsed.id, many.id, paying.id]);
      expect(rows).toHaveLength(3);
      expect(rows.every((r) => r.provider_message_id?.startsWith("msg-"))).toBe(true);
      expect(rows.find((r) => r.user_id === many.id)!.promo_code_id).toBe(newest.id);
      expect(rows.every((r) => r.sent_by_user_id === admin.id)).toBe(true);

      // Every emailed code is claimable for at least the promised week, and none moved earlier.
      const floor = sentAt + REMINDER_CLAIM_DAYS * DAY_MS;
      for (const [before, id] of [
        [validCode, validCode.id],
        [lapsedCode, lapsedCode.id],
        [newest, newest.id],
      ] as const) {
        const now = await codeRow(id);
        expect(Date.parse(now.expires_at!)).toBeGreaterThanOrEqual(floor);
        expect(Date.parse(now.expires_at!)).toBeGreaterThanOrEqual(Date.parse(before.expires_at!));
        expect(new Date(now.expires_at!).getUTCHours()).toBe(18); // 23:59:59 in Tashkent
      }
      // The code that was not emailed is left exactly as it was.
      expect((await codeRow(oldCode.id)).expires_at).toBe(oldCode.expires_at);

      // Pressing Send again mails none of them a second time.
      mails.length = 0;
      await sendAll(start);
      expect(mails.map((m) => m.to)).not.toContain(valid.email);
      expect(mails.map((m) => m.to)).not.toContain(lapsed.email);
      expect(mails.map((m) => m.to)).not.toContain(many.email);
    });

    const s = await summary();
    expect(s.excluded.already_emailed).toBeGreaterThanOrEqual(3);
    expect(s.sent_total).toBeGreaterThanOrEqual(3);

    // The free-week table says which code was emailed.
    const trials = await (await get("/promo-codes/trials", asAdmin())).json();
    const byCode = (code: string) => trials.trials.find((t: { code: string }) => t.code === code);
    expect(byCode(newest.code).reminded_at).not.toBeNull();
    expect(byCode(oldCode.code).reminded_at).toBeNull();
    expect(byCode(lapsedCode.code).status).toBe("unclaimed");
  });

  test("a reopened code can actually be activated, and that shows in the numbers", async () => {
    const p = await pupil("activate");
    const code = await trialCode(p, { expiresInDays: -4, createdDaysAgo: 18 });

    // Before the email the lapsed code is refused, as it always was.
    const token = await tokenFor(p);
    const early = await post("/promo-codes/activate-trial", { headers: authHeaders(token), json: { code: code.code } });
    expect(early.status).toBe(400);

    const before = await summary();
    await withFakeResend(accept, async () => {
      await sendAll(admin.id);
    });
    const res = await post("/promo-codes/activate-trial", { headers: authHeaders(token), json: { code: code.code } });
    expect(res.status).toBe(200);
    expect((await res.json()).activated).toBe(true);

    const after = await summary();
    expect(after.activated_after - before.activated_after).toBe(1);
  });

  test("two admins pressing Send at the same moment mail each pupil once", async () => {
    const pupils = await Promise.all(["c1", "c2", "c3", "c4"].map((t) => pupil(t)));
    for (const p of pupils) await trialCode(p);
    const second = await createUser({ email: "rem-admin2@test.com", role: "ADMIN", subscription: false });
    const secondToken = await tokenFor(second);

    await withFakeResend(accept, async (mails) => {
      const body = { limit: 10, after_user_id: admin.id };
      await Promise.all([
        post("/promo-codes/trial-reminders/send", { ...asAdmin(), json: body }),
        post("/promo-codes/trial-reminders/send", { headers: authHeaders(secondToken), json: body }),
      ]);
      for (const p of pupils) expect(mails.filter((m) => m.to === p.email)).toHaveLength(1);
    });
    expect(await remindersFor(pupils.map((p) => p.id))).toHaveLength(4);
  });

  test("a refused address is given back for a later run, and the run carries on past it", async () => {
    const bad = await pupil("refused");
    await trialCode(bad);
    const good = await pupil("accepted");
    await trialCode(good);

    const refuse: Responder = (mail) =>
      mail.to === bad.email
        ? { status: 422, body: { name: "validation_error", message: "Invalid `to` field." } }
        : accept(mail);

    await withFakeResend(refuse, async () => {
      const [run] = await sendAll(admin.id);
      expect(run.failed).toEqual([{ user_id: bad.id, email: bad.email, reason: "Invalid `to` field." }]);
      expect(run.sent).toBeGreaterThanOrEqual(1);
      expect(run.stopped).toBeNull();
    });
    const rows = await remindersFor([bad.id, good.id]);
    expect(rows.map((r) => r.user_id)).toEqual([good.id]);

    // A later run tries them again, and this time it goes.
    await withFakeResend(accept, async (mails) => {
      await sendAll(admin.id);
      expect(mails.filter((m) => m.to === bad.email)).toHaveLength(1);
    });
  });

  test("'slow down' stops the run before the pupil it refused, who is tried first next time", async () => {
    const p = await pupil("ratelimited");
    await trialCode(p);
    await withFakeResend(
      () => ({ status: 429, body: { name: "rate_limit_exceeded", message: "Too many requests." } }),
      async (mails) => {
        const res = await post("/promo-codes/trial-reminders/send", {
          ...asAdmin(),
          json: { limit: 5, after_user_id: admin.id },
        });
        const body = await res.json();
        expect(body.stopped).toBe("rate_limited");
        expect(body.sent).toBe(0);
        expect(body.next_after_user_id).toBe(admin.id);
        expect(body.remaining).toBeGreaterThanOrEqual(1);
        expect(mails).toHaveLength(1);
      },
    );
    expect(await remindersFor([p.id])).toHaveLength(0);
  });

  test("an exhausted quota or a refused account stops the run, and claims nobody", async () => {
    const p = await pupil("quota");
    await trialCode(p);
    for (const [status, name, stopped] of [
      [429, "daily_quota_exceeded", "quota"],
      [429, "monthly_quota_exceeded", "quota"],
      [403, "validation_error", "provider"],
    ] as const) {
      await withFakeResend(
        () => ({ status, body: { name, message: `refused: ${name}` } }),
        async () => {
          const res = await post("/promo-codes/trial-reminders/send", {
            ...asAdmin(),
            json: { limit: 5, after_user_id: admin.id },
          });
          const body = await res.json();
          expect(body.stopped).toBe(stopped);
          expect(body.stopped_message).toBe(`refused: ${name}`);
          expect(body.sent).toBe(0);
        },
      );
      expect(await remindersFor([p.id])).toHaveLength(0);
    }
  });

  test("a run goes a few pupils at a time, and the cursor carries it on", async () => {
    const pupils = await Promise.all(["k1", "k2", "k3"].map((t) => pupil(t)));
    for (const p of pupils) await trialCode(p);
    await withFakeResend(accept, async (mails) => {
      const first = await (
        await post("/promo-codes/trial-reminders/send", { ...asAdmin(), json: { limit: 2, after_user_id: admin.id } })
      ).json();
      expect(first.sent).toBe(2);
      expect(first.remaining).toBe(1);
      const second = await (
        await post("/promo-codes/trial-reminders/send", {
          ...asAdmin(),
          json: { limit: 2, after_user_id: first.next_after_user_id },
        })
      ).json();
      expect(second.sent).toBe(1);
      expect(second.remaining).toBe(0);
      expect(new Set(mails.map((m) => m.to))).toEqual(new Set(pupils.map((p) => p.email)));
    });
  });

  test("a pupil who activated after the list was read is not mailed", async () => {
    const p = await pupil("raced");
    const code = await trialCode(p);
    await withFakeResend(accept, async (mails) => {
      // Activate between the audience read and the send by doing it first, then sending with a
      // cursor that still includes them: the per-pupil re-check is what has to catch it.
      const res = await post("/promo-codes/activate-trial", {
        headers: authHeaders(await tokenFor(p)),
        json: { code: code.code },
      });
      expect(res.status).toBe(200);
      await sendAll(admin.id);
      expect(mails.map((m) => m.to)).not.toContain(p.email);
    });
    expect(await remindersFor([p.id])).toHaveLength(0);
  });

  test("deleting the account takes its reminder with it", async () => {
    const p = await pupil("deleted");
    await trialCode(p);
    await withFakeResend(accept, async () => {
      await sendAll(admin.id);
    });
    expect(await remindersFor([p.id])).toHaveLength(1);
    await db.delete(users).where(eq(users.id, p.id));
    expect(await remindersFor([p.id])).toHaveLength(0);
  });
});

describe("POST /promo-codes/trial-reminders/test", () => {
  test("sends the sample to the admin alone, and marks nobody as emailed", async () => {
    const p = await pupil("bystander");
    await trialCode(p);
    await withFakeResend(accept, async (mails) => {
      const res = await post("/promo-codes/trial-reminders/test", asAdmin());
      expect(res.status).toBe(200);
      expect((await res.json()).to).toBe(admin.email);
      expect(mails.map((m) => m.to)).toEqual([admin.email]);
      expect(mails[0]!.subject.startsWith("[TEST] ")).toBe(true);
    });
    expect(await remindersFor([p.id])).toHaveLength(0);
  });

  test("says so when the provider refuses", async () => {
    await withFakeResend(
      () => ({ status: 403, body: { name: "validation_error", message: "The sender domain is not verified." } }),
      async () => {
        const res = await post("/promo-codes/trial-reminders/test", asAdmin());
        expect(res.status).toBe(502);
        expect((await res.json()).detail).toContain("not verified");
      },
    );
  });

  test("503 with no mail key", async () => {
    const res = await post("/promo-codes/trial-reminders/test", asAdmin());
    expect(res.status).toBe(503);
  });
});

// =============================================================================================
// Sending to named pupils, to check before the big send
// =============================================================================================

describe("POST /promo-codes/trial-reminders/send-to", () => {
  const sendTo = (emails: string[], headers = asAdmin()) =>
    post("/promo-codes/trial-reminders/send-to", { ...headers, json: { emails } });

  test("admin only, and 503 with no mail key before anybody is claimed", async () => {
    const p = await pupil("st-nokey");
    await trialCode(p);
    expect((await sendTo([p.email], { headers: authHeaders(await tokenFor(p)) })).status).toBe(403);
    expect((await sendTo([p.email])).status).toBe(503);
    expect(await remindersFor([p.id])).toHaveLength(0);
  });

  test("no more than twenty addresses at once", async () => {
    await withFakeResend(accept, async (mails) => {
      const res = await sendTo(Array.from({ length: 21 }, (_, i) => `rem-many${i}@test.com`));
      expect(res.status).toBe(422);
      expect(mails).toHaveLength(0);
    });
  });

  test("sends the real email to the pupil named, and the big send then leaves them alone", async () => {
    const named = await pupil("st-named", "Dilnoza Rahimova");
    const code = await trialCode(named, { expiresInDays: -3, createdDaysAgo: 17 });
    const other = await pupil("st-other");
    await trialCode(other);

    await withFakeResend(accept, async (mails) => {
      // Any case, stray spaces, and the same address twice: one email.
      const res = await sendTo([` ${named.email.toUpperCase()} `, named.email]);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.results).toEqual([{ email: named.email, user_id: named.id, status: "sent", reason: null }]);
      expect(mails.map((m) => m.to)).toEqual([named.email]);
      expect(mails[0]!.subject.startsWith("Dilnoza, ")).toBe(true);
      expect(mails[0]!.html).toContain(code.code);
      expect(mails[0]!.html).toContain("qayta ochdik"); // it had lapsed, and was reopened
      expect(mails[0]!.html).toContain("/dashboard"); // the fixture code has no attempt to link to
      expect(Date.parse((await codeRow(code.id)).expires_at!)).toBeGreaterThan(Date.now());

      // Only the named pupil: nobody else heard anything.
      expect(mails.map((m) => m.to)).not.toContain(other.email);

      mails.length = 0;
      await sendAll(admin.id);
      expect(mails.map((m) => m.to)).not.toContain(named.email);
      expect(mails.map((m) => m.to)).toContain(other.email);
    });
    expect(await remindersFor([named.id])).toHaveLength(1);
  });

  test("every address that is not sent says why", async () => {
    const emailed = await pupil("st-emailed");
    await trialCode(emailed);
    const hadWeek = await pupil("st-hadweek");
    await trialCode(hadWeek);
    await db.update(users).set({ trial_redeemed_at: new Date().toISOString() }).where(eq(users.id, hadWeek.id));
    const noCode = await pupil("st-nocode");
    const paying = await pupil("st-paying");
    await trialCode(paying);
    await db
      .update(subscriptions)
      .set({ plan: "BASIC", status: "ACTIVE", expires_at: new Date(Date.now() + 20 * DAY_MS).toISOString() })
      .where(eq(subscriptions.user_id, paying.id));
    const off = await createUser({ email: "rem-st-off@test.com", is_active: false });
    await trialCode(off);
    const generated = await createUser({ email: `rem-gen2@${GENERATED_ACCOUNT_DEFAULT_DOMAIN}` });
    await trialCode(generated);

    await withFakeResend(accept, async (mails) => {
      await sendTo([emailed.email]);
      mails.length = 0;
      const body = await (
        await sendTo([
          emailed.email,
          hadWeek.email,
          noCode.email,
          paying.email,
          off.email,
          generated.email,
          "rem-nobody@test.com",
        ])
      ).json();
      expect(mails).toHaveLength(0);
      const reason = (e: string) => body.results.find((r: { email: string }) => r.email === e);
      expect(reason(emailed.email).reason).toStartWith("Already emailed on ");
      expect(reason(hadWeek.email).reason).toBe("Already had their free week");
      expect(reason(noCode.email).reason).toBe("Has no unclaimed free-week code");
      expect(reason(paying.email).reason).toBe("A paid plan is running");
      expect(reason(off.email).reason).toBe("The account is switched off");
      expect(reason(generated.email).reason).toBe("A generated login: there is no inbox behind it");
      expect(reason("rem-nobody@test.com")).toEqual({
        email: "rem-nobody@test.com",
        user_id: null,
        status: "not_sent",
        reason: "No account has this email",
      });
      expect(body.results.every((r: { status: string }) => r.status === "not_sent")).toBe(true);
    });
  });

  test("a staff account that holds a code can be used to check it", async () => {
    const tester = await createUser({ email: "rem-st-staff@test.com", role: "TEACHER", subscription: true });
    await trialCode(tester);
    await withFakeResend(accept, async (mails) => {
      const body = await (await sendTo([tester.email])).json();
      expect(body.results[0].status).toBe("sent");
      expect(mails.map((m) => m.to)).toEqual([tester.email]);
    });
    expect(await remindersFor([tester.id])).toHaveLength(1);
  });

  test("an exhausted quota fails that address and leaves the rest untried and unclaimed", async () => {
    const a = await pupil("st-q1");
    await trialCode(a);
    const b = await pupil("st-q2");
    await trialCode(b);
    await withFakeResend(
      () => ({ status: 429, body: { name: "daily_quota_exceeded", message: "Daily quota reached." } }),
      async (mails) => {
        const body = await (await sendTo([a.email, b.email])).json();
        expect(body.results[0]).toEqual({ email: a.email, user_id: a.id, status: "failed", reason: "Daily quota reached." });
        expect(body.results[1]).toEqual({
          email: b.email,
          user_id: b.id,
          status: "not_sent",
          reason: "Not tried: Daily quota reached.",
        });
        expect(mails).toHaveLength(1);
      },
    );
    expect(await remindersFor([a.id, b.id])).toHaveLength(0);
  });
});
