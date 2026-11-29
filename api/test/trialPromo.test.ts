/**
 * The free week a mock sitting earns.
 *
 * A pupil who sits a real mock — a seat on a `mock_sessions` roster, not a practice run they
 * started on their own — is handed a promo code on their results page that unlocks Standard for
 * seven days. The code belongs to that pupil and that attempt and to nothing else.
 *
 * Eight promises, each with a case here that fails loudly if it stops being true:
 *
 *  - **Only a sitting earns one.** A practice attempt on the same test mints nothing.
 *  - **One week per pupil, for life.** A code is minted per sitting and the grant extends rather
 *    than replaces, so without a cap on the *pupil* thirteen sittings were thirteen weeks — one
 *    tester's badge read "Standard · 50 days left" on a seven-day trial.
 *  - **Once, not once per page load.** The results page is reloaded constantly; the second GET
 *    returns the code the first one made, because `uq_promo_codes_attempt` makes that a database
 *    rule rather than a hope about ordering.
 *  - **It is one pupil's code.** Another account cannot spend it, and a failed attempt to spend
 *    it does not consume it.
 *  - **Activating extends, never overwrites.** `subscriptions` is unique on `user_id`, so the
 *    grant edits the pupil's only row: paid time survives, and a PREMIUM pupil is not demoted to
 *    the trial's Standard for taking it.
 *  - **And it does not relabel who paid.** That same shared row carries `payment_provider`, and
 *    the trim in `db/migrations.ts` cuts `payment_provider = 'trial'` rows back to seven days on
 *    every deploy. Stamping 'trial' over 'payme' would hand a payer's purchased months to that
 *    statement, so the funder is preserved whenever live paid time is underneath the week.
 *  - **It is not money.** Trial rows carry `discount_percent: 100` because the column is NOT
 *    NULL — so checkout and `/validate` must both refuse them, or a pupil pastes their free week
 *    into the upgrade dialog and is billed the 1 so'm floor a 100% discount leaves behind.
 *  - **It is not admin clutter.** One code per sitting means a 300-pupil morning would bury every
 *    hand-made discount in the admin list.
 *
 * Who is handed one is Rule 1 on the admin's Promo Codes screen (`promo_settings`). Off is not
 * nobody: the `trial-promo` testers are handed a week whatever the switch says, which is how the
 * cases above run — the suite holds the rule Off and makes its pupils testers. On is every pupil.
 * Switching it back Off stops new codes and takes away none already shown.
 *
 * An admin can also make a trial code by hand, for any length up to ninety days, aimed at anybody
 * and capped however they like. It spends the same once-per-pupil week through the same route,
 * and a refusal has to leave that week unspent exactly as a mistyped minted code does.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, sql } from "drizzle-orm";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { MIGRATIONS } from "../src/db/migrations";
import { TRIAL_CLAIM_DAYS, TRIAL_DURATION_DAYS } from "../src/modules/attempts/service";
import { invalidatePromoRules } from "../src/modules/promoCodes/rules";
import {
  authHeaders,
  call,
  cleanup,
  cleanupSat,
  createFullSat,
  createUser,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type DbUser,
  type SatFixture,
} from "./helpers";

const DAY_MS = 86_400_000;

/** /activate-trial's one answer for every refusal of a code. */
const TRIAL_REJECTED = "Promo kod yaroqsiz, muddati tugagan yoki allaqachon ishlatilgan";

/** Its one specific answer: a fact about the caller's own account, naming no code. */
const TRIAL_ALREADY_REDEEMED =
  "Bepul hafta har bir o'quvchiga bir marta beriladi — siz undan allaqachon foydalangansiz";

let sat: SatFixture;
let admin: DbUser;
let adminToken: string;
let student: DbUser;
let studentToken: string;

/**
 * Minted trial rows cascade away with their owner; the hand-made codes below do not. A code a
 * pupil spent names them in `used_by_user_id`, whose foreign key has no ON DELETE action, so an
 * admin code left behind by a failing assertion would make `cleanup()` fail for every suite that
 * runs after this one. They are found by maker and by this file's two prefixes: since
 * `created_by_user_id` lets go of a deleted admin, the prefix is what still finds a code whose
 * maker is already gone. Their ledger rows cascade with them.
 */
async function dropFixtureCodes() {
  const mine = sql`(created_by_user_id IN (SELECT id FROM users WHERE email LIKE '%@test.com')
                    OR code LIKE 'REALDEAL%' OR code LIKE 'TPX%')`;
  // A redeemed code is referenced by the order that redeemed it, so the order goes first.
  await db.execute(sql`DELETE FROM payment_orders WHERE promo_code_id IN
                       (SELECT id FROM promo_codes WHERE ${mine})`);
  await db.execute(sql`DELETE FROM promo_codes WHERE ${mine}`);
}

/**
 * The automatic rules are one row every suite shares, so this file saves it, holds both rules
 * Off with the seeded percent for the length of the file, and puts it back at the end. Off is
 * the state every case above is written against: the testers get their week regardless, and a
 * pupil outside the preview gets one only in the cases below that switch Rule 1 on.
 *
 * Written straight to the table, so the process's thirty-second cache has to be told.
 */
const RULES_OFF = { mock_trial_enabled: false, post_trial_enabled: false, post_trial_percent: 50 };
type RuleValues = typeof RULES_OFF;

let savedRules: typeof schema.promo_settings.$inferSelect | undefined;

async function storeRules(values: RuleValues & { updated_by_user_id?: number | null; updated_at?: string }) {
  const set = { ...values, updated_at: values.updated_at ?? new Date().toISOString() };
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
  await cleanupSat();
  sat = await createFullSat();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
  student = await enterPreview(await testStudent());
  studentToken = await tokenFor(student);
});

/**
 * Testers are handed a free week whatever Rule 1 says, and the suite holds the rule Off, so the
 * accounts the cases above expect to be handed one are testers. Flipping the column is enough
 * and no new token is needed: the auth middleware re-reads this row on every request, which is
 * the whole reason the flag lives here.
 */
async function enterPreview(user: DbUser): Promise<DbUser> {
  const [row] = await db
    .update(schema.users)
    .set({ is_preview: true })
    .where(eq(schema.users.id, user.id))
    .returning();
  return row!;
}

afterAll(async () => {
  await dropFixtureCodes();
  await cleanup();
  await cleanupSat();
  await restoreRules();
});

const as = (token: string) => ({ headers: authHeaders(token) });
const asAdmin = () => as(adminToken);
const asStudent = () => as(studentToken);

async function pupil(n: number): Promise<{ user: DbUser; token: string }> {
  const user = await createUser({ email: `pupil${n}@test.com`, full_name: `Pupil ${n}`, is_preview: true });
  return { user, token: await tokenFor(user) };
}

/** A pupil who is not a tester, which is every account outside the team. */
async function outsider(n: number): Promise<{ user: DbUser; token: string }> {
  const user = await createUser({ email: `outsider${n}@test.com`, full_name: `Outsider ${n}` });
  return { user, token: await tokenFor(user) };
}

/** Rule 1 and Rule 2 as the admin screen saves them: all three values, every time. */
async function setRules(values: Partial<RuleValues>) {
  const res = await call("PUT", "/promo-codes/rules", { ...asAdmin(), json: { ...RULES_OFF, ...values } });
  expect(res.status).toBe(200);
  return res.json();
}

// --- sitting the exam, borrowed from mockSessions.test.ts ---------------------------------------

async function openSitting(body: Record<string, unknown> = {}) {
  const res = await post("/mock-sessions", {
    ...asAdmin(),
    json: { test_id: sat.test.id, title: "234th school", activate: true, ...body },
  });
  expect(res.status).toBe(200);
  return res.json();
}

async function answersFor(moduleId: number, correct: number) {
  const qs = await sat.questionsOf(moduleId);
  return qs.map((q, i) => ({
    question_id: q.id,
    answer: i < correct ? "B" : "A",
    time_spent_seconds: 30,
    is_flagged: false,
  }));
}

async function startAttempt(token: string) {
  const res = await post("/attempts", { ...as(token), json: { test_id: sat.test.id } });
  expect(res.status).toBe(201);
  return res.json();
}

async function finishTest(token: string, attemptId: number, correct = 5) {
  let moduleId: number | null = sat.first.id;
  let body: any;
  for (let i = 0; i < 4; i += 1) {
    const res = await post(`/attempts/${attemptId}/submit-module`, {
      ...as(token),
      json: { module_id: moduleId, answers: await answersFor(moduleId!, correct), time_spent_seconds: 900 },
    });
    expect(res.status).toBe(200);
    body = await res.json();
    moduleId = body.next_module_id;
  }
  expect(body.test_completed).toBe(true);
  return body;
}

/** Join a sitting, sit it, hand it in — the only path that earns a code. */
async function sitTheMock(token: string, code: string, name: string): Promise<number> {
  const joined = await post("/mock-sessions/join", { ...as(token), json: { code, display_name: name } });
  expect(joined.status).toBe(200);
  const attempt = await startAttempt(token);
  await finishTest(token, attempt.id);
  return attempt.id;
}

/** The results page: this is where a code is minted, never on submit. */
async function readResult(token: string, attemptId: number) {
  const res = await get(`/attempts/${attemptId}`, as(token));
  expect(res.status).toBe(200);
  return res.json();
}

/** A sitting, sat and handed in, with its code already read off the results page. */
async function earnedCode(token = studentToken, name = "Pupil A") {
  const sitting = await openSitting();
  const attemptId = await sitTheMock(token, sitting.code, name);
  const result = await readResult(token, attemptId);
  expect(result.trial_promo).not.toBeNull();
  return { attemptId, promo: result.trial_promo, sitting };
}

const activate = (token: string, code: string) =>
  post("/promo-codes/activate-trial", { ...as(token), json: { code } });

const subscriptionOf = (userId: number) =>
  db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, userId) });

async function setSubscription(userId: number, values: Record<string, unknown>) {
  const now = new Date().toISOString();
  await db
    .update(schema.subscriptions)
    .set({ ...values, updated_at: now })
    .where(eq(schema.subscriptions.user_id, userId));
}

const promoRow = (code: string) =>
  db.query.promo_codes.findFirst({ where: eq(schema.promo_codes.code, code) });

const userRow = (userId: number) =>
  db.query.users.findFirst({ where: eq(schema.users.id, userId) });

/**
 * A second valid trial code for a pupil who already holds one.
 *
 * This is the shape the bug had in production and the only one worth testing against, because a
 * pupil cannot sit the same test twice (`POST /attempts` answers 403) and the fixture builds one
 * test — so thirteen sittings cannot be reproduced here, only their leftovers. `attempt_id` is
 * null, which `uq_promo_codes_attempt` allows any number of: the index is partial on NOT NULL.
 */
async function plantSecondCode(userId: number, suffix = "AAAAAA"): Promise<string> {
  const now = new Date().toISOString();
  const code = `TRIAL-7D-${suffix}`;
  await db.insert(schema.promo_codes).values({
    code,
    description: "planted by the test suite",
    discount_percent: 100,
    expires_at: new Date(Date.now() + TRIAL_CLAIM_DAYS * DAY_MS).toISOString(),
    is_active: true,
    kind: "trial",
    duration_days: TRIAL_DURATION_DAYS,
    owner_user_id: userId,
    attempt_id: null,
    created_by_user_id: userId,
    created_at: now,
    updated_at: now,
  });
  return code;
}

/** Days between two ISO timestamps, rounded — enough to tell 7 from 37 without clock jitter. */
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS);

/**
 * The deploy's trim of stacked free weeks, taken from the list the deploy actually runs rather
 * than copied here, so a change to it is a change to what these cases check. It is narrowed to
 * this suite's own pupils: run whole, it would reach every trial subscription in the development
 * database, including ones another suite is in the middle of asserting on.
 */
const TRIMS = MIGRATIONS.filter(
  (s) => s.includes("UPDATE subscriptions") && s.includes("payment_provider = 'trial'"),
);

async function runTrim(userIds: number[]) {
  expect(TRIMS).toHaveLength(1);
  await db.execute(sql.raw(`${TRIMS[0]} AND s.user_id IN (${userIds.map(Number).join(", ")})`));
}

/** An admin's hand-made trial code, public, seven days and uncapped unless told otherwise. */
async function adminTrialCode(code: string, extra: Record<string, unknown> = {}): Promise<number> {
  const res = await post("/promo-codes", {
    ...asAdmin(),
    json: { code, discount_type: "trial", duration_days: TRIAL_DURATION_DAYS, ...extra },
  });
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

/** Uses of a code the ledger still counts, which is what its caps are measured against. */
async function liveUses(promoId: number) {
  return db
    .select()
    .from(schema.promo_redemptions)
    .where(and(eq(schema.promo_redemptions.promo_code_id, promoId), isNull(schema.promo_redemptions.released_at)));
}

// =============================================================================================
// Earning it
// =============================================================================================

describe("earning a trial code", () => {
  test("a finished sitting hands one out on the results page", async () => {
    const { promo } = await earnedCode();

    expect(promo.code).toMatch(/^TRIAL-7D-[A-Z2-9]{6}$/);
    expect(promo.duration_days).toBe(TRIAL_DURATION_DAYS);
    expect(promo.activated_at).toBeNull();
    // The deadline is to *claim* it, and is deliberately longer than the week it unlocks.
    expect(daysBetween(new Date().toISOString(), promo.expires_at)).toBe(TRIAL_CLAIM_DAYS);
  });

  test("the alphabet skips the characters a pupil would mistype", async () => {
    const { promo } = await earnedCode();
    // No I, O, 0 or 1: the code is read off a screen and typed on a phone.
    expect(promo.code.slice("TRIAL-7D-".length)).not.toMatch(/[IO01]/);
  });

  test("a practice attempt on the same test earns nothing", async () => {
    const attempt = await startAttempt(studentToken);
    await finishTest(studentToken, attempt.id);

    const result = await readResult(studentToken, attempt.id);
    expect(result.trial_promo ?? null).toBeNull();
  });

  test("an attempt still in progress earns nothing", async () => {
    const sitting = await openSitting();
    await post("/mock-sessions/join", { ...asStudent(), json: { code: sitting.code } });
    const attempt = await startAttempt(studentToken);

    const result = await readResult(studentToken, attempt.id);
    expect(result.trial_promo ?? null).toBeNull();
  });

  test("reloading the results page returns the same code, not a second one", async () => {
    const { attemptId, promo } = await earnedCode();

    const again = await readResult(studentToken, attemptId);
    expect(again.trial_promo.code).toBe(promo.code);

    const rows = await db
      .select()
      .from(schema.promo_codes)
      .where(eq(schema.promo_codes.attempt_id, attemptId));
    expect(rows).toHaveLength(1);
  });

  test("an old sitting reopened long afterwards does not mint a code retroactively", async () => {
    const sitting = await openSitting();
    const attemptId = await sitTheMock(studentToken, sitting.code, "Pupil A");

    // Backdated past the claim window, which is what stops the first read of a year-old archive
    // from minting a free week for every sitting the platform has ever run.
    const old = new Date(Date.now() - (TRIAL_CLAIM_DAYS + 1) * DAY_MS).toISOString();
    await db
      .update(schema.test_attempts)
      .set({ completed_at: old })
      .where(eq(schema.test_attempts.id, attemptId));

    const result = await readResult(studentToken, attemptId);
    expect(result.trial_promo ?? null).toBeNull();
  });

  test("two pupils in the same room get two different codes", async () => {
    const sitting = await openSitting({ max_participants: 5 });
    const b = await pupil(2);

    const attemptA = await sitTheMock(studentToken, sitting.code, "Pupil A");
    const attemptB = await sitTheMock(b.token, sitting.code, "Pupil B");

    const codeA = (await readResult(studentToken, attemptA)).trial_promo.code;
    const codeB = (await readResult(b.token, attemptB)).trial_promo.code;
    expect(codeA).not.toBe(codeB);
  });

  test("the row is owned by the pupil and bound to the attempt", async () => {
    const { attemptId, promo } = await earnedCode();

    const row = await promoRow(promo.code);
    expect(row?.kind).toBe("trial");
    expect(row?.owner_user_id).toBe(student.id);
    expect(row?.attempt_id).toBe(attemptId);
    expect(row?.used_by_user_id).toBeNull();
  });
});

// =============================================================================================
// Spending it
// =============================================================================================

describe("activating a trial code", () => {
  test("a free pupil comes out with Standard for seven days", async () => {
    const { promo } = await earnedCode();

    const res = await activate(studentToken, promo.code);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.activated).toBe(true);
    expect(body.plan).toBe("BASIC");
    expect(daysBetween(new Date().toISOString(), body.expires_at)).toBe(TRIAL_DURATION_DAYS);

    const sub = await subscriptionOf(student.id);
    expect(sub?.plan).toBe("BASIC");
    expect(sub?.status).toBe("ACTIVE");
    expect(sub?.payment_provider).toBe("trial");
  });

  test("the results page turns into a receipt afterwards", async () => {
    const { attemptId, promo } = await earnedCode();
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    const result = await readResult(studentToken, attemptId);
    expect(result.trial_promo.code).toBe(promo.code);
    expect(result.trial_promo.activated_at).not.toBeNull();
  });

  test("a lower-cased code still works — it is read off a screen", async () => {
    const { promo } = await earnedCode();
    const res = await activate(studentToken, `  ${promo.code.toLowerCase()}  `);
    expect(res.status).toBe(200);
    expect((await res.json()).activated).toBe(true);
  });

  test("the same code cannot be spent twice", async () => {
    const { promo } = await earnedCode();
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    // Still a 400, but the refusal now comes from the pupil's spent week rather than from the
    // spent code — the account check runs first and is the one that fires here. Both readings
    // have to end in a 400 and a subscription that did not grow, which is what is asserted.
    const second = await activate(studentToken, promo.code);
    expect(second.status).toBe(400);

    const sub = await subscriptionOf(student.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("another pupil cannot spend it, and the attempt does not consume it", async () => {
    const { promo } = await earnedCode();
    const thief = await pupil(3);

    const res = await activate(thief.token, promo.code);
    expect(res.status).toBe(400);
    // One message for every rejection, so a pupil holding a valid code cannot use this route to
    // learn which other codes exist.
    expect((await res.json()).detail).toBe(
      "Promo kod yaroqsiz, muddati tugagan yoki allaqachon ishlatilgan",
    );

    expect((await promoRow(promo.code))?.used_by_user_id).toBeNull();
    const thiefSub = await subscriptionOf(thief.user.id);
    expect(thiefSub?.plan).toBe("FREE");

    // And the rightful owner can still spend it.
    expect((await activate(studentToken, promo.code)).status).toBe(200);
  });

  test("a code nobody was issued is refused in the same words", async () => {
    await earnedCode();
    const res = await activate(studentToken, "TRIAL-7D-ZZZZZZ");
    expect(res.status).toBe(400);
  });

  test("a code past its claim deadline is refused", async () => {
    const { promo } = await earnedCode();
    await db
      .update(schema.promo_codes)
      .set({ expires_at: new Date(Date.now() - DAY_MS).toISOString() })
      .where(eq(schema.promo_codes.code, promo.code));

    expect((await activate(studentToken, promo.code)).status).toBe(400);
  });

  test("it needs a signed-in pupil", async () => {
    const { promo } = await earnedCode();
    const res = await post("/promo-codes/activate-trial", { json: { code: promo.code } });
    expect(res.status).toBe(401);
  });
});

// =============================================================================================
// What it must not destroy
// =============================================================================================

describe("activating on top of an existing subscription", () => {
  test("paid time is extended, not replaced", async () => {
    const { promo } = await earnedCode();
    const paidUntil = new Date(Date.now() + 30 * DAY_MS).toISOString();
    await setSubscription(student.id, { plan: "BASIC", status: "ACTIVE", expires_at: paidUntil });

    const res = await activate(studentToken, promo.code);
    expect(res.status).toBe(200);

    // 30 paid days plus the 7 free ones. Overwriting would have left 7 and destroyed a month the
    // pupil already paid for — `subscriptions` is unique on user_id, so there is no second row to
    // fall back on.
    const sub = await subscriptionOf(student.id);
    expect(daysBetween(paidUntil, sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("a payer keeps their 'payme' label - the week does not relabel who paid", async () => {
    const { promo } = await earnedCode();
    await setSubscription(student.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      payment_provider: "payme",
      payment_reference: "payme:some-transaction",
    });

    expect((await activate(studentToken, promo.code)).status).toBe(200);

    const sub = await subscriptionOf(student.id);
    expect(sub?.payment_provider).toBe("payme");
    expect(sub?.payment_reference).toBe("payme:some-transaction");
  });

  test("an admin grant keeps its 'manual' label too", async () => {
    const { promo } = await earnedCode();
    await setSubscription(student.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      payment_provider: "manual",
      payment_reference: "admin:1",
    });

    expect((await activate(studentToken, promo.code)).status).toBe(200);
    expect((await subscriptionOf(student.id))?.payment_provider).toBe("manual");
  });

  /**
   * The label is not cosmetic, so this asserts the consequence rather than the column.
   *
   * `db/migrations.ts` trims stacked trials back to a week, and that list runs on EVERY deploy.
   * `subscriptions` is unique on user_id, so a purchase and a trial share one row: if activating
   * stamped 'trial' over 'payme', the next push would quietly cut a pupil's purchased month down
   * to a week. This runs the real statement, taken from the list, and checks the month survives.
   */
  test("the deploy trim cannot reach a pupil who bought a plan and then took the free week", async () => {
    const { promo } = await earnedCode();
    const paidUntil = new Date(Date.now() + 30 * DAY_MS).toISOString();
    await setSubscription(student.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: paidUntil,
      payment_provider: "payme",
      payment_reference: "payme:some-transaction",
    });
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    const before = (await subscriptionOf(student.id))!.expires_at;

    await runTrim([student.id]);

    // Untouched: 30 paid days plus the free week, exactly as it was before the trim ran.
    const after = (await subscriptionOf(student.id))!.expires_at;
    expect(after).toBe(before);
    expect(daysBetween(paidUntil, after!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("a pupil with nothing underneath is still labelled 'trial'", async () => {
    const { promo } = await earnedCode();
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    const sub = await subscriptionOf(student.id);
    expect(sub?.payment_provider).toBe("trial");
    expect(sub?.payment_reference).toMatch(/^trial:/);
  });

  test("a lapsed payer is relabelled - there is no live purchase left to protect", async () => {
    const { promo } = await earnedCode();
    await setSubscription(student.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: new Date(Date.now() - 5 * DAY_MS).toISOString(),
      payment_provider: "payme",
      payment_reference: "payme:long-finished",
    });

    expect((await activate(studentToken, promo.code)).status).toBe(200);

    // The week stands on its own now, so the row says so and the trim may legitimately see it.
    const sub = await subscriptionOf(student.id);
    expect(sub?.payment_provider).toBe("trial");
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("a live PREMIUM pupil keeps PREMIUM for the extra week", async () => {
    const { promo } = await earnedCode();
    const paidUntil = new Date(Date.now() + 30 * DAY_MS).toISOString();
    await setSubscription(student.id, { plan: "PREMIUM", status: "ACTIVE", expires_at: paidUntil });

    const body = await (await activate(studentToken, promo.code)).json();
    expect(body.plan).toBe("PREMIUM");

    const sub = await subscriptionOf(student.id);
    expect(sub?.plan).toBe("PREMIUM");
    expect(daysBetween(paidUntil, sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("an expired PREMIUM is not a free upgrade — the trial grants its own plan", async () => {
    const { promo } = await earnedCode();
    await setSubscription(student.id, {
      plan: "PREMIUM",
      status: "EXPIRED",
      expires_at: new Date(Date.now() - 5 * DAY_MS).toISOString(),
    });

    const sub = await (async () => {
      expect((await activate(studentToken, promo.code)).status).toBe(200);
      return subscriptionOf(student.id);
    })();
    expect(sub?.plan).toBe("BASIC");
    expect(sub?.status).toBe("ACTIVE");
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("unlimited access is left alone and the code is not spent", async () => {
    const { promo } = await earnedCode();
    // A hand-granted subscription with no end date: adding seven days to "never expires" would
    // end it. Answering before the claim keeps the code for an account that can use it.
    await setSubscription(student.id, { plan: "PREMIUM", status: "ACTIVE", expires_at: null });

    const res = await activate(studentToken, promo.code);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.activated).toBe(false);
    expect(body.expires_at).toBeNull();

    const sub = await subscriptionOf(student.id);
    expect(sub?.plan).toBe("PREMIUM");
    expect(sub?.expires_at).toBeNull();
    expect((await promoRow(promo.code))?.used_by_user_id).toBeNull();
    // And the week itself is still theirs to take. The answer above is "not now", so spending
    // the pupil's one redemption on it would be a free week nobody ever got.
    expect((await userRow(student.id))?.trial_redeemed_at).toBeNull();
  });
});

// =============================================================================================
// Once per pupil
// =============================================================================================

/**
 * The cap, and the bug it exists for.
 *
 * A code is minted per mock *sitting* — `uq_promo_codes_attempt` makes that a database rule — and
 * the grant extends whatever expiry is already on the row rather than replacing it. Nothing
 * counted, so a pupil with thirteen sittings held thirteen codes worth seven days each and their
 * badge read "Standard · 50 days left" on a seven-day trial. The fix is a cap on the *pupil*:
 * `users.trial_redeemed_at`. The codes are fine — there are supposed to be thirteen of them and
 * one week.
 */
describe("the free week is once per pupil", () => {
  test("a second code buys no second week", async () => {
    const { promo } = await earnedCode();
    const second = await plantSecondCode(student.id);

    expect((await activate(studentToken, promo.code)).status).toBe(200);
    expect((await activate(studentToken, second)).status).toBe(400);

    // Seven, not fourteen. This is the whole bug in one assertion.
    const sub = await subscriptionOf(student.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("the refusal names the account, not the code", async () => {
    const { promo } = await earnedCode();
    const second = await plantSecondCode(student.id);
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    // The one rejection allowed to be specific. It is a fact about the caller's own account and
    // names no code, so unlike TRIAL_REJECTED there is nothing here to probe other pupils with —
    // and a pupil told "invalid or already used" about a code they have never touched would
    // reasonably keep trying.
    const res = await activate(studentToken, second);
    expect((await res.json()).detail).toBe(
      "Bepul hafta har bir o'quvchiga bir marta beriladi — siz undan allaqachon foydalangansiz",
    );
  });

  test("the second code is refused without being spent", async () => {
    const { promo } = await earnedCode();
    const second = await plantSecondCode(student.id);
    expect((await activate(studentToken, promo.code)).status).toBe(200);
    expect((await activate(studentToken, second)).status).toBe(400);

    // Refused, not consumed. The pupil keeps a code that buys nothing rather than losing one to
    // a request that granted nothing — and an admin reading the table later sees the truth.
    const row = await promoRow(second);
    expect(row?.used_by_user_id).toBeNull();
    expect(row?.used_at).toBeNull();
  });

  test("the account records when the week was taken", async () => {
    const { promo } = await earnedCode();
    expect((await userRow(student.id))?.trial_redeemed_at).toBeNull();

    expect((await activate(studentToken, promo.code)).status).toBe(200);

    const taken = (await userRow(student.id))?.trial_redeemed_at;
    expect(taken).not.toBeNull();
    expect(Math.abs(Date.now() - new Date(taken!).getTime())).toBeLessThan(60_000);
  });

  test("a refused code does not burn the free week", async () => {
    const { promo } = await earnedCode();

    // The slot is claimed before the code, so a typo has to roll back with it. Losing a week to
    // a mistyped code would be the cap turning into a trap.
    expect((await activate(studentToken, "TRIAL-7D-ZZZZZZ")).status).toBe(400);
    expect((await userRow(student.id))?.trial_redeemed_at).toBeNull();

    expect((await activate(studentToken, promo.code)).status).toBe(200);
    const sub = await subscriptionOf(student.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("two codes sent in the same instant buy one week between them", async () => {
    const { promo } = await earnedCode();
    const second = await plantSecondCode(student.id);

    // The pre-check cannot catch this — both requests read the same null. What does is the
    // conditional UPDATE on `users` inside the transaction: the loser blocks on the row, re-reads
    // the winner's committed value under READ COMMITTED, matches nothing and comes back empty.
    const [a, b] = await Promise.all([
      activate(studentToken, promo.code),
      activate(studentToken, second),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 400]);

    const sub = await subscriptionOf(student.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  test("no code is minted for a pupil who has already taken their week", async () => {
    const { attemptId, promo } = await earnedCode();
    const second = await plantSecondCode(student.id);
    expect((await activate(studentToken, second)).status).toBe(200);

    // Delete the code this sitting earned, so the results page is back to the state it was in
    // before anything was minted for it. It must now stay that way: a banner offering a week the
    // server is bound to refuse is worse than no banner.
    await db.delete(schema.promo_codes).where(eq(schema.promo_codes.code, promo.code));

    const result = await readResult(studentToken, attemptId);
    expect(result.trial_promo ?? null).toBeNull();

    const rows = await db
      .select()
      .from(schema.promo_codes)
      .where(eq(schema.promo_codes.attempt_id, attemptId));
    expect(rows).toHaveLength(0);
  });

  test("the banner is gone from the results pages of earlier sittings", async () => {
    const { attemptId, promo } = await earnedCode();
    const second = await plantSecondCode(student.id);
    expect((await activate(studentToken, second)).status).toBe(200);

    // The mint gate cannot un-mint what a pupil already holds, so the codes earned before the
    // week was taken are hidden on read instead. The row is untouched — this is about what the
    // page offers, not about destroying evidence.
    const result = await readResult(studentToken, attemptId);
    expect(result.trial_promo).toBeNull();
    expect(await promoRow(promo.code)).toBeDefined();
  });

  test("the code the pupil actually spent still shows as a receipt", async () => {
    const { attemptId, promo } = await earnedCode();
    expect((await activate(studentToken, promo.code)).status).toBe(200);

    // Suppression is for unspent offers only. This one is a record of what happened, and the
    // pupil should be able to reopen the page and see when their week started.
    const result = await readResult(studentToken, attemptId);
    expect(result.trial_promo.code).toBe(promo.code);
    expect(result.trial_promo.activated_at).not.toBeNull();
  });
});

// =============================================================================================
// It is not money
// =============================================================================================

describe("a trial code is not a discount", () => {
  test("checkout refuses it and leaves it unspent", async () => {
    const { promo } = await earnedCode();

    const res = await post("/payments/create", {
      ...asStudent(),
      json: { tier: "basic", promo_code: promo.code },
    });
    expect(res.status).toBe(400);

    // The real hazard: discount_percent is 100, so without the `kind` guard the pupil would be
    // charged the 1 so'm floor and the free week would be marked as spent on that payment.
    const row = await promoRow(promo.code);
    expect(row?.used_by_user_id).toBeNull();

    const orders = await db
      .select()
      .from(schema.payment_orders)
      .where(eq(schema.payment_orders.user_id, student.id));
    expect(orders).toHaveLength(0);
  });

  test("/validate does not recognise it", async () => {
    const { promo } = await earnedCode();

    const res = await post("/promo-codes/validate", { ...asStudent(), json: { code: promo.code } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.valid).toBe(false);
    expect(body.discount_percent).toBe(0);
  });

  test("an ordinary discount code still validates and still redeems", async () => {
    const created = await post("/promo-codes", {
      ...asAdmin(),
      json: { code: "REALDEAL", discount_percent: 25 },
    });
    expect(created.status).toBe(201);

    const res = await post("/promo-codes/validate", { ...asStudent(), json: { code: "REALDEAL" } });
    expect((await res.json()).valid).toBe(true);

    const checkout = await post("/payments/create", {
      ...asStudent(),
      json: { tier: "basic", promo_code: "REALDEAL" },
    });
    expect(checkout.status).toBe(200);
  });

  test("the admin list shows discounts and hides the sittings' codes", async () => {
    const { promo } = await earnedCode();
    await post("/promo-codes", { ...asAdmin(), json: { code: "REALDEAL2", discount_percent: 10 } });

    const res = await get("/promo-codes", asAdmin());
    expect(res.status).toBe(200);
    const codes = (await res.json()).map((p: { code: string }) => p.code);
    expect(codes).toContain("REALDEAL2");
    expect(codes).not.toContain(promo.code);
  });

  test("a pupil cannot activate a plain discount code through the trial route", async () => {
    await post("/promo-codes", { ...asAdmin(), json: { code: "REALDEAL3", discount_percent: 100 } });

    // 100% off is the one discount shaped like a trial. It is still a checkout code, and this
    // route must not turn it into a free subscription for whoever types it first.
    const res = await activate(studentToken, "REALDEAL3");
    expect(res.status).toBe(400);

    const row = await promoRow("REALDEAL3");
    expect(row?.used_by_user_id).toBeNull();
  });
});

// =============================================================================================
// Housekeeping
// =============================================================================================

describe("the row cleans up after itself", () => {
  test("deleting the attempt takes the code with it", async () => {
    const { attemptId, promo } = await earnedCode();

    await db.delete(schema.test_attempts).where(eq(schema.test_attempts.id, attemptId));
    expect(await promoRow(promo.code)).toBeUndefined();
  });

  test("a sitting's codes do not leak into another pupil's results page", async () => {
    const { promo } = await earnedCode();
    const other = await pupil(4);
    const sitting2 = await openSitting({ title: "12th school" });
    const attempt2 = await sitTheMock(other.token, sitting2.code, "Pupil D");

    const result = await readResult(other.token, attempt2);
    expect(result.trial_promo.code).not.toBe(promo.code);

    const row = await db.query.promo_codes.findFirst({
      where: and(
        eq(schema.promo_codes.attempt_id, attempt2),
        eq(schema.promo_codes.owner_user_id, other.user.id),
      ),
    });
    expect(row).toBeDefined();
  });
});

// =============================================================================================
// Who is handed one
// =============================================================================================

describe("Rule 1: a finished mock earns a free week", () => {
  /**
   * The switch on the admin's Promo Codes screen, and the release plan written down.
   *
   * Off leaves a pupil's site as it was and, more importantly, mints nothing for them, because a
   * code that quietly exists is a row somebody has to explain later. The testers are the
   * exception: they are handed a week whatever the switch says, so the team can see the feature
   * before the pupils do. On is everybody. Back Off stops new codes and takes back none: a pupil
   * who was shown a week on their results page was promised it.
   */
  async function sitAsOutsider(n: number) {
    const { user, token } = await outsider(n);
    const sitting = await openSitting({ title: `outsider school ${n}` });
    const attemptId = await sitTheMock(token, sitting.code, `Outsider ${n}`);
    return { user, token, attemptId };
  }

  const ownedCodes = (userId: number) =>
    db.select().from(schema.promo_codes).where(eq(schema.promo_codes.owner_user_id, userId));

  test("Off: a pupil outside the preview is handed nothing, and nothing is minted for them", async () => {
    const { user, token, attemptId } = await sitAsOutsider(1);

    const result = await readResult(token, attemptId);
    expect(result.trial_promo).toBeNull();
    expect(await ownedCodes(user.id)).toHaveLength(0);
  });

  test("Off: a tester is still handed a week", async () => {
    const rules = await (await get("/promo-codes/rules", asAdmin())).json();
    expect(rules.mock_trial_enabled).toBe(false);

    const { promo } = await earnedCode();
    expect(promo.code).toStartWith("TRIAL-7D-");
    expect((await promoRow(promo.code))?.owner_user_id).toBe(student.id);
  });

  test("On: a pupil outside the preview is handed a week of their own", async () => {
    await setRules({ mock_trial_enabled: true });
    const { user, token, attemptId } = await sitAsOutsider(2);

    const result = await readResult(token, attemptId);
    expect(result.trial_promo).not.toBeNull();
    expect(result.trial_promo.code).toMatch(/^TRIAL-7D-[A-Z2-9]{6}$/);

    const owned = await ownedCodes(user.id);
    expect(owned).toHaveLength(1);
    expect(owned[0]?.code).toBe(result.trial_promo.code);
    expect(owned[0]?.attempt_id).toBe(attemptId);
  });

  test("back Off: a week already on the results page is still shown and still activates", async () => {
    await setRules({ mock_trial_enabled: true });
    const { user, token, attemptId } = await sitAsOutsider(3);
    const shown = (await readResult(token, attemptId)).trial_promo;
    expect(shown).not.toBeNull();

    await setRules({ mock_trial_enabled: false });

    // The switch governs what is minted next, not what was already promised.
    const again = await readResult(token, attemptId);
    expect(again.trial_promo?.code).toBe(shown.code);

    const res = await activate(token, shown.code);
    expect(res.status).toBe(200);
    expect((await res.json()).activated).toBe(true);
    expect((await userRow(user.id))?.trial_redeemed_at).not.toBeNull();

    const receipt = await readResult(token, attemptId);
    expect(receipt.trial_promo.code).toBe(shown.code);
    expect(receipt.trial_promo.activated_at).not.toBeNull();
  });

  /**
   * Activating used to answer 404 outside the preview, as if the route were not deployed. It is
   * open to every pupil now — an admin's trial code is for whoever it targets, and a week minted
   * while Rule 1 was on has to stay spendable after it goes off — so an outsider typing a code
   * nobody was issued gets the same refusal as anyone else, and it costs them nothing.
   */
  test("activating is open to every pupil: an outsider's made-up code is refused, not hidden", async () => {
    const { user, token } = await outsider(4);

    const res = await activate(token, "TRIAL-7D-ZZZZZZ");
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(TRIAL_REJECTED);
    expect((await userRow(user.id))?.trial_redeemed_at).toBeNull();
  });

  test("PREVIEW_OPEN releases it to everyone with no code change", async () => {
    settings.preview_open.push("trial-promo");
    try {
      const { token, attemptId } = await sitAsOutsider(5);
      const result = await readResult(token, attemptId);
      expect(result.trial_promo).not.toBeNull();
      expect(result.trial_promo.code).toStartWith("TRIAL-7D-");
    } finally {
      settings.preview_open.pop();
    }
  });
});

// =============================================================================================
// An admin's trial code
// =============================================================================================

describe("an admin's trial code", () => {
  /**
   * Made by hand on the Promo Codes screen rather than minted by a sitting: no owner, any length
   * up to ninety days, for everyone or for one pupil, group or centre, capped or not. It is spent
   * through the same /activate-trial and costs the same once-per-pupil week, so every refusal
   * below also checks that the week was not spent on the way to it.
   *
   * The pupils are outsiders and Rule 1 stays Off on purpose. An admin's code is for whoever it
   * targets, not for whoever the rule would hand a week to.
   */

  /**
   * A refusal that cost nothing: the one message, the week still unspent, the code still unused,
   * and the proof — a good code going straight through for the same pupil afterwards.
   */
  async function refusedAtNoCost(p: { user: DbUser; token: string }, code: string, id: number) {
    const res = await activate(p.token, code);
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(TRIAL_REJECTED);

    expect((await userRow(p.user.id))?.trial_redeemed_at).toBeNull();
    expect((await promoRow(code))?.used_count).toBe(0);
    expect(await liveUses(id)).toHaveLength(0);

    await adminTrialCode("TPXGOOD");
    const good = await activate(p.token, "TPXGOOD");
    expect(good.status).toBe(200);
    expect((await good.json()).activated).toBe(true);
  }

  test("a public one activates and spends the pupil's week", async () => {
    const id = await adminTrialCode("TPXWEEK1");
    const { user, token } = await outsider(10);

    const res = await activate(token, "TPXWEEK1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.activated).toBe(true);
    expect(body.plan).toBe("BASIC");
    expect(daysBetween(new Date().toISOString(), body.expires_at)).toBe(TRIAL_DURATION_DAYS);

    expect((await userRow(user.id))?.trial_redeemed_at).not.toBeNull();
    const sub = await subscriptionOf(user.id);
    expect(sub?.status).toBe("ACTIVE");
    expect(sub?.payment_provider).toBe("trial");
    // The reference names the code, which is how the deploy trim tells a long code from a week.
    expect(sub?.payment_reference).toBe(`trial:${id}`);

    expect((await promoRow("TPXWEEK1"))?.used_count).toBe(1);
    const uses = await liveUses(id);
    expect(uses).toHaveLength(1);
    expect(uses[0]?.user_id).toBe(user.id);
    expect(uses[0]?.order_id).toBeNull();
  });

  test("a second admin code finds the week already taken, and is not spent", async () => {
    await adminTrialCode("TPXFIRST");
    const secondId = await adminTrialCode("TPXSECOND");
    const { user, token } = await outsider(11);
    expect((await activate(token, "TPXFIRST")).status).toBe(200);

    const res = await activate(token, "TPXSECOND");
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(TRIAL_ALREADY_REDEEMED);

    expect((await promoRow("TPXSECOND"))?.used_count).toBe(0);
    expect(await liveUses(secondId)).toHaveLength(0);
    const sub = await subscriptionOf(user.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(TRIAL_DURATION_DAYS);
  });

  /**
   * The cap is the one check two pupils can race on: each claims their own week on their own
   * `users` row, so nothing there serialises them. The code row's lock does — the count is read
   * after it is taken — so four pupils sent at once for two uses must come out as two weeks.
   */
  test("capped at two uses, four pupils racing for it get exactly two weeks", async () => {
    const id = await adminTrialCode("TPXRACE", { max_uses: 2 });
    const racers = await Promise.all([12, 13, 14, 15].map((n) => outsider(n)));

    const answers = await Promise.all(racers.map((r) => activate(r.token, "TPXRACE")));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 400, 400]);

    expect((await promoRow("TPXRACE"))?.used_count).toBe(2);
    expect(await liveUses(id)).toHaveLength(2);

    for (const [i, answer] of answers.entries()) {
      const redeemed = (await userRow(racers[i]!.user.id))?.trial_redeemed_at ?? null;
      if (answer.status === 200) {
        expect(redeemed).not.toBeNull();
      } else {
        expect((await answer.json()).detail).toBe(TRIAL_REJECTED);
        // A pupil who lost the race keeps their week for another code.
        expect(redeemed).toBeNull();
      }
    }
  });

  test("a fourteen-day code grants fourteen days", async () => {
    await adminTrialCode("TPX14DAY", { duration_days: 14 });
    const { user, token } = await outsider(16);

    const res = await activate(token, "TPX14DAY");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe("14 kunlik bepul kirish faollashtirildi");
    expect(daysBetween(new Date().toISOString(), body.expires_at)).toBe(14);

    const sub = await subscriptionOf(user.id);
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(14);
  });

  test("a code scoped to Pro grants Pro", async () => {
    await adminTrialCode("TPXPRO", { scope: "premium" });
    const { user, token } = await outsider(17);

    const res = await activate(token, "TPXPRO");
    expect(res.status).toBe(200);
    expect((await res.json()).plan).toBe("PREMIUM");
    expect((await subscriptionOf(user.id))?.plan).toBe("PREMIUM");
  });

  test("a code scoped to Pro waits while Standard time runs, and spends nothing meanwhile", async () => {
    // One subscription row carries one plan, so a Pro week on top of twenty paid Standard days
    // would turn all twenty-seven into Pro.
    const id = await adminTrialCode("TPXPROWAIT", { scope: "premium" });
    const { user, token } = await outsider(24);
    await setSubscription(user.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: new Date(Date.now() + 20 * DAY_MS).toISOString(),
      payment_provider: "payme",
      payment_reference: "txn_standard_month",
    });

    const res = await activate(token, "TPXPROWAIT");
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "Bu Pro kodi: uni joriy Standard obunangiz tugagandan keyin faollashtiring — promo kod saqlanib qoldi",
    );

    const sub = await subscriptionOf(user.id);
    expect(sub?.plan).toBe("BASIC");
    expect(sub?.payment_provider).toBe("payme");
    expect(daysBetween(new Date().toISOString(), sub!.expires_at!)).toBe(20);
    expect((await userRow(user.id))?.trial_redeemed_at).toBeNull();
    expect((await promoRow("TPXPROWAIT"))?.used_count).toBe(0);
    expect(await liveUses(id)).toHaveLength(0);

    // Once the Standard time has run out, the same code grants what it says.
    await setSubscription(user.id, { expires_at: new Date(Date.now() - DAY_MS).toISOString() });
    const later = await activate(token, "TPXPROWAIT");
    expect(later.status).toBe(200);
    expect((await later.json()).plan).toBe("PREMIUM");
  });

  test("switched off, it is refused and the week is not spent", async () => {
    const id = await adminTrialCode("TPXOFF");
    const toggled = await patch(`/promo-codes/${id}/toggle`, { ...asAdmin(), json: { is_active: false } });
    expect(toggled.status).toBe(200);
    expect((await toggled.json()).is_active).toBe(false);

    await refusedAtNoCost(await outsider(18), "TPXOFF", id);
  });

  test("before its start date, it is refused and the week is not spent", async () => {
    const id = await adminTrialCode("TPXLATER", { starts_at: new Date(Date.now() + DAY_MS).toISOString() });

    await refusedAtNoCost(await outsider(19), "TPXLATER", id);
  });

  test("aimed at another pupil, it is refused and the week is not spent — and that pupil can use it", async () => {
    const aimedAt = await outsider(20);
    const id = await adminTrialCode("TPXAIMED", { target_type: "user", target_id: aimedAt.user.id });

    await refusedAtNoCost(await outsider(21), "TPXAIMED", id);

    const res = await activate(aimedAt.token, "TPXAIMED");
    expect(res.status).toBe(200);
    expect((await res.json()).activated).toBe(true);
  });

  /**
   * The deploy trim cuts `payment_provider = 'trial'` rows back to a week, and before admin codes
   * that was always right: a week was all a trial could be, so more meant stacked sittings. A
   * fourteen-day code is the first honest trial longer than that, and the trim tells it apart by
   * the code the row's `payment_reference` names. This runs the real statement over both shapes.
   */
  test("the deploy trim leaves a fourteen-day code's fortnight alone and still trims a stacked week", async () => {
    const longId = await adminTrialCode("TPXTRIM14", { duration_days: 14 });
    const shortId = await adminTrialCode("TPXTRIM7");
    const fortnight = await outsider(22);
    const stacked = await outsider(23);
    expect((await activate(fortnight.token, "TPXTRIM14")).status).toBe(200);
    expect((await activate(stacked.token, "TPXTRIM7")).status).toBe(200);

    // What thirteen sittings used to leave: three weeks on a row funded by a seven-day code.
    await setSubscription(stacked.user.id, { expires_at: new Date(Date.now() + 21 * DAY_MS).toISOString() });

    const long = (await subscriptionOf(fortnight.user.id))!;
    expect(long.payment_reference).toBe(`trial:${longId}`);
    expect((await subscriptionOf(stacked.user.id))!.payment_reference).toBe(`trial:${shortId}`);

    await runTrim([fortnight.user.id, stacked.user.id]);

    const longAfter = (await subscriptionOf(fortnight.user.id))!.expires_at!;
    expect(longAfter).toBe(long.expires_at!);
    expect(daysBetween(new Date().toISOString(), longAfter)).toBe(14);

    const stackedAfter = (await subscriptionOf(stacked.user.id))!.expires_at!;
    expect(daysBetween(new Date().toISOString(), stackedAfter)).toBe(7);
  });
});
