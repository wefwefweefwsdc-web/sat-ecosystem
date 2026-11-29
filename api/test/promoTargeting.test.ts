/**
 * Who an admin code is for, and what a pupil outside its audience is told.
 *
 * Two routes answer the question — /promo-codes/validate while the pupil is choosing a plan, and
 * /payments/create when they pay — and both go through checkEligibility(), so they must agree:
 * a code the pupil may spend is valid on the one and spendable on the other, and a code they may
 * not is refused by both.
 *
 * The refusals are most of this file. A code aimed at one group must not tell a pupil outside it
 * that it exists, who it is for, or why they were turned away, so every refusal is compared byte
 * for byte with what the same pupil is told about a code that was never made. The one exception
 * is the plan: a pupil who passes every other check and holds a Pro-only code on the Standard
 * page is told which plan it is for, and only then.
 *
 * Groups, enrolments, classes and their members are inserted directly. The routes that make
 * them are not what is under test, and each case needs one precise shape — an enrolment switched
 * off, a group archived but still active — that is quicker to write than to reach.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { invalidatePromoRules } from "../src/modules/promoCodes/rules";
import {
  type ApiResponse,
  type DbUser,
  authHeaders,
  cleanup,
  createUser,
  patch,
  post,
  tokenFor,
} from "./helpers";

const {
  counselor_class_members,
  counselor_classes,
  group_enrollments,
  payment_orders,
  promo_codes,
  promo_redemptions,
  promo_settings,
  teacher_groups,
  users,
} = schema;

/** Every code this file makes starts with this, and nothing outside it does. */
const PREFIX = "BUNTGT";
const NO_SUCH_CODE = `${PREFIX}NOSUCHCODE`;
const DAY_MS = 86_400_000;

/** /validate's answer for every refusal but the plan. */
const INVALID = {
  valid: false,
  discount_percent: 0,
  message: "Promo kod yaroqsiz yoki muddati tugagan",
  discount_type: null,
  discount_amount_som: null,
  duration_days: null,
  scope: null,
};

/** The checkout's answer for every refusal, the plan included. */
const REFUSED = { detail: "Promo kod yaroqsiz yoki muddati tugagan" };

/** /validate's answer for the 20% public code most cases below plant. */
const TWENTY_OFF = {
  valid: true,
  discount_percent: 20,
  message: "20% chegirma qo'llaniladi",
  discount_type: "percent",
  discount_amount_som: null,
  duration_days: null,
  scope: "all",
};

// ---------------------------------------------------------------------------------------------
// the rules switches
// ---------------------------------------------------------------------------------------------

/*
 * Neither route here reads these switches today. They are pinned anyway, as every promo suite
 * pins them, so that the day one does — the post-trial offer is the obvious candidate — these
 * verdicts do not start depending on how the admin screen was last left. What was there is put
 * back afterwards, because the development database is shared with whoever is using the app.
 */
let savedRules: typeof promo_settings.$inferSelect | undefined;

beforeAll(async () => {
  [savedRules] = await db.select().from(promo_settings).where(eq(promo_settings.id, 1));
  const off = { mock_trial_enabled: false, post_trial_enabled: false, post_trial_percent: 50 };
  await db
    .insert(promo_settings)
    .values({ id: 1, ...off })
    .onConflictDoUpdate({ target: promo_settings.id, set: off });
  invalidatePromoRules();
});

afterAll(async () => {
  await reset();
  if (savedRules) {
    const saved = savedRules;
    await db
      .update(promo_settings)
      .set({
        mock_trial_enabled: saved.mock_trial_enabled,
        post_trial_enabled: saved.post_trial_enabled,
        post_trial_percent: saved.post_trial_percent,
        // Through a subquery: if the account that last saved the rules was a test account, it
        // has been deleted since, and writing its id back would break the foreign key.
        updated_by_user_id: sql`(SELECT id FROM users WHERE id = ${saved.updated_by_user_id})`,
        updated_at: saved.updated_at,
      })
      .where(eq(promo_settings.id, 1));
  } else {
    await db.delete(promo_settings).where(eq(promo_settings.id, 1));
  }
  invalidatePromoRules();
});

// ---------------------------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------------------------

/**
 * Orders first, because they point at a code with no ON DELETE; then the codes, which takes
 * their ledger rows with them; then the users, which takes the groups and classes with them.
 */
async function reset(): Promise<void> {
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
  await db.delete(promo_codes).where(like(promo_codes.code, `${PREFIX}%`));
  await cleanup();
}

beforeEach(reset);
afterEach(reset);

interface Pupil {
  user: DbUser;
  headers: Record<string, string>;
}

let seq = 0;

async function pupil(name: string): Promise<Pupil> {
  const user = await createUser({ email: `tgt-${name}@test.com`, full_name: "Target Pupil" });
  return { user, headers: authHeaders(await tokenFor(user)) };
}

/** An admin code: no owner, 20% off, public unless the overrides aim it somewhere. */
async function plant(suffix: string, overrides: Partial<typeof promo_codes.$inferInsert> = {}) {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(promo_codes)
    .values({
      code: `${PREFIX}${suffix}`,
      discount_percent: 20,
      is_active: true,
      created_at: now,
      updated_at: now,
      ...overrides,
    })
    .returning();
  return row!;
}

async function teacherGroup(opts: { archived?: boolean } = {}) {
  const teacher = await createUser({
    email: `tgt-teacher-${++seq}@test.com`,
    role: "TEACHER",
    subscription: false,
  });
  const [group] = await db
    .insert(teacher_groups)
    .values({
      teacher_id: teacher.id,
      name: "Targeting group",
      archived_at: opts.archived ? new Date(Date.now() - DAY_MS).toISOString() : null,
    })
    .returning();
  return group!;
}

async function enrol(groupId: number, who: Pupil, is_active = true): Promise<void> {
  await db.insert(group_enrollments).values({ group_id: groupId, student_id: who.user.id, is_active });
}

async function counselorClass(opts: { is_active?: boolean } = {}) {
  const counselor = await createUser({
    email: `tgt-counselor-${++seq}@test.com`,
    role: "HEAD_COUNSELOR",
    subscription: false,
  });
  const [klass] = await db
    .insert(counselor_classes)
    .values({
      counselor_id: counselor.id,
      name: "Targeting class",
      // Unique across the table, and the table is shared with whatever else is in it.
      join_code: `BT${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      is_active: opts.is_active ?? true,
    })
    .returning();
  return { counselor, klass: klass! };
}

async function join(classId: number, who: Pupil): Promise<void> {
  await db.insert(counselor_class_members).values({ class_id: classId, student_id: who.user.id });
}

function validate(who: Pupil, code: string, tier?: "basic" | "premium" | null): Promise<ApiResponse> {
  return post("/promo-codes/validate", {
    json: tier === undefined ? { code } : { code, tier },
    headers: who.headers,
  });
}

function checkout(who: Pupil, code: string, tier: "basic" | "premium" = "basic"): Promise<ApiResponse> {
  return post("/payments/create", { json: { tier, promo_code: code }, headers: who.headers });
}

async function validateBody(who: Pupil, code: string, tier?: "basic" | "premium" | null) {
  const res = await validate(who, code, tier);
  expect(res.status).toBe(200);
  return res.json();
}

/** Valid on /validate for Standard, then spent at the Standard checkout for 20% off. */
async function expectSpendable(who: Pupil, code: string): Promise<void> {
  expect(await validateBody(who, code, "basic")).toEqual(TWENTY_OFF);

  const res = await checkout(who, code);
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.amount_som).toBe(287_200);

  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.code, code));
  expect(row!.used_count).toBe(1);
  const ledger = await db
    .select()
    .from(promo_redemptions)
    .where(eq(promo_redemptions.promo_code_id, row!.id));
  expect(ledger).toHaveLength(1);
  expect(ledger[0]!.user_id).toBe(who.user.id);
  expect(ledger[0]!.order_id).toBe(body.order_id);
}

/**
 * Refused by both routes, in words that cannot be told apart from a code that was never made.
 * The baseline is asked of the server each time rather than written down once, so this compares
 * against what it really says for nothing at all, byte for byte, key order included.
 */
async function expectRefused(who: Pupil, code: string): Promise<void> {
  const nothingValidate = await validate(who, NO_SUCH_CODE, "basic");
  const nothingCheckout = await checkout(who, NO_SUCH_CODE);

  const v = await validate(who, code, "basic");
  expect(v.status).toBe(200);
  const vText = await v.text();
  expect(vText).toBe(await nothingValidate.text());
  expect(JSON.parse(vText)).toEqual(INVALID);

  const c = await checkout(who, code);
  expect(c.status).toBe(400);
  expect(nothingCheckout.status).toBe(400);
  const cText = await c.text();
  expect(cText).toBe(await nothingCheckout.text());
  expect(JSON.parse(cText)).toEqual(REFUSED);

  // Refused means nothing was spent, not merely that the pupil was told no.
  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.code, code));
  expect(row!.used_count).toBe(0);
  expect(row!.used_by_user_id).toBeNull();
  expect(
    await db.select().from(promo_redemptions).where(eq(promo_redemptions.promo_code_id, row!.id)),
  ).toHaveLength(0);
  expect(
    await db.select().from(payment_orders).where(eq(payment_orders.promo_code_id, row!.id)),
  ).toHaveLength(0);
}

// ---------------------------------------------------------------------------------------------

describe("a pupil the code is for", () => {
  test("a public code", async () => {
    const me = await pupil("public");
    await plant("PUBLIC");
    await expectSpendable(me, `${PREFIX}PUBLIC`);
  });

  test("a code for this one pupil", async () => {
    const me = await pupil("user-me");
    await plant("USERME", { target_type: "user", target_user_id: me.user.id });
    await expectSpendable(me, `${PREFIX}USERME`);
  });

  test("a code for a group, as an active member of an active, unarchived group", async () => {
    const me = await pupil("group-me");
    const group = await teacherGroup();
    await enrol(group.id, me);
    await plant("GROUP", { target_type: "group", target_group_id: group.id });
    await expectSpendable(me, `${PREFIX}GROUP`);
  });

  test("a code for a centre, as a member of one of that head counselor's active classes", async () => {
    const me = await pupil("centre-me");
    const { counselor, klass } = await counselorClass();
    await join(klass.id, me);
    await plant("CENTRE", { target_type: "centre", target_counselor_id: counselor.id });
    await expectSpendable(me, `${PREFIX}CENTRE`);
  });
});

describe("a pupil the code is not for is told no more than for a code that does not exist", () => {
  test("a code for another pupil", async () => {
    const me = await pupil("user-other-me");
    const them = await pupil("user-other-them");
    await plant("USEROTHER", { target_type: "user", target_user_id: them.user.id });

    await expectRefused(me, `${PREFIX}USEROTHER`);
    // The code itself is fine; it is the audience that refused. Asked by its own pupil,
    // /validate says so, and reserves nothing in doing it.
    expect(await validateBody(them, `${PREFIX}USEROTHER`, "basic")).toEqual(TWENTY_OFF);
  });

  test("a group code, with the pupil's enrolment switched off", async () => {
    const me = await pupil("enrol-off");
    const group = await teacherGroup();
    await enrol(group.id, me, false);
    await plant("ENROLOFF", { target_type: "group", target_group_id: group.id });
    await expectRefused(me, `${PREFIX}ENROLOFF`);
  });

  test("a group code, for a group that has been archived", async () => {
    // Archived but never switched off, which is what the archive action leaves: is_active is
    // still true, so archived_at is the only column that can refuse this pupil.
    const me = await pupil("archived");
    const group = await teacherGroup({ archived: true });
    expect(group.is_active).toBe(true);
    await enrol(group.id, me);
    await plant("ARCHIVED", { target_type: "group", target_group_id: group.id });
    await expectRefused(me, `${PREFIX}ARCHIVED`);
  });

  test("a centre code, as a member of a class that has been switched off", async () => {
    const me = await pupil("class-off");
    const { counselor, klass } = await counselorClass({ is_active: false });
    await join(klass.id, me);
    await plant("CLASSOFF", { target_type: "centre", target_counselor_id: counselor.id });
    await expectRefused(me, `${PREFIX}CLASSOFF`);
  });

  test("a code whose target pupil has been deleted does not fall open to everyone", async () => {
    // ON DELETE SET NULL leaves a 'user' code with no user. Read as "no restriction", a code
    // made for one pupil would become a public one the moment that pupil closed their account.
    const me = await pupil("user-gone-me");
    const doomed = await pupil("user-gone-target");
    const promo = await plant("USERGONE", { target_type: "user", target_user_id: doomed.user.id });

    await db.delete(users).where(eq(users.id, doomed.user.id));
    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo.id));
    expect(after!.target_type).toBe("user");
    expect(after!.target_user_id).toBeNull();

    await expectRefused(me, `${PREFIX}USERGONE`);
  });

  test("a code whose target group has been deleted refuses its former members", async () => {
    const me = await pupil("group-gone");
    const group = await teacherGroup();
    await enrol(group.id, me);
    const promo = await plant("GROUPGONE", { target_type: "group", target_group_id: group.id });
    expect(await validateBody(me, `${PREFIX}GROUPGONE`, "basic")).toEqual(TWENTY_OFF);

    await db.delete(teacher_groups).where(eq(teacher_groups.id, group.id));
    const [after] = await db.select().from(promo_codes).where(eq(promo_codes.id, promo.id));
    expect(after!.target_type).toBe("group");
    expect(after!.target_group_id).toBeNull();

    await expectRefused(me, `${PREFIX}GROUPGONE`);
  });

  test("a code whose window has not opened yet", async () => {
    const me = await pupil("not-started");
    await plant("NOTYET", { starts_at: new Date(Date.now() + DAY_MS).toISOString() });
    await expectRefused(me, `${PREFIX}NOTYET`);
  });

  test("a code that has expired", async () => {
    const me = await pupil("expired");
    await plant("EXPIRED", { expires_at: new Date(Date.now() - DAY_MS).toISOString() });
    await expectRefused(me, `${PREFIX}EXPIRED`);
  });

  test("a code an admin has switched off", async () => {
    const me = await pupil("toggled");
    const admin = await createUser({
      email: "tgt-admin@test.com",
      role: "ADMIN",
      subscription: false,
    });
    const promo = await plant("TOGGLED");
    expect(await validateBody(me, `${PREFIX}TOGGLED`, "basic")).toEqual(TWENTY_OFF);

    const res = await patch(`/promo-codes/${promo.id}/toggle`, {
      json: { is_active: false },
      headers: authHeaders(await tokenFor(admin)),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).is_active).toBe(false);

    await expectRefused(me, `${PREFIX}TOGGLED`);
  });
});

/**
 * A client too old to send `tier` cannot price a fixed amount or activate free days, so for it
 * only a percentage is valid; showing it anything else would promise a discount it cannot show.
 */
describe("asking /validate without a plan", () => {
  test("a percentage code is still valid", async () => {
    const me = await pupil("no-tier-pct");
    await plant("NOTIERPCT");
    expect(await validateBody(me, `${PREFIX}NOTIERPCT`)).toEqual(TWENTY_OFF);
    expect(await validateBody(me, `${PREFIX}NOTIERPCT`, null)).toEqual(TWENTY_OFF);
  });

  test("a fixed amount is not, though it is with a plan", async () => {
    const me = await pupil("no-tier-fixed");
    await plant("NOTIERFIX", { discount_percent: 0, discount_amount_tiyin: 5_000_000 });
    const nothing = await (await validate(me, NO_SUCH_CODE)).text();

    expect(await (await validate(me, `${PREFIX}NOTIERFIX`)).text()).toBe(nothing);
    expect(await (await validate(me, `${PREFIX}NOTIERFIX`, null)).text()).toBe(nothing);
    expect(JSON.parse(nothing)).toEqual(INVALID);

    expect(await validateBody(me, `${PREFIX}NOTIERFIX`, "basic")).toEqual({
      valid: true,
      discount_percent: 0,
      message: "50,000 UZS chegirma qo'llaniladi",
      discount_type: "fixed",
      discount_amount_som: 50_000,
      duration_days: null,
      scope: "all",
    });
  });

  test("a trial code is not, though it is with a plan", async () => {
    const me = await pupil("no-tier-trial");
    await plant("NOTIERTRIAL", { kind: "trial", discount_percent: 100, duration_days: 7 });
    const nothing = await (await validate(me, NO_SUCH_CODE)).text();

    expect(await (await validate(me, `${PREFIX}NOTIERTRIAL`)).text()).toBe(nothing);
    expect(await (await validate(me, `${PREFIX}NOTIERTRIAL`, null)).text()).toBe(nothing);

    expect(await validateBody(me, `${PREFIX}NOTIERTRIAL`, "basic")).toEqual({
      valid: true,
      discount_percent: 100,
      message: "100% (7 kun Trial)",
      discount_type: "trial",
      discount_amount_som: null,
      duration_days: 7,
      scope: "all",
    });
  });
});

describe("a code for the other plan", () => {
  test("a Pro-only code on the Standard page names Pro, and the checkout still says only no", async () => {
    const me = await pupil("scope-pro");
    const promo = await plant("PROONLY", { scope: "premium" });

    expect(await validateBody(me, `${PREFIX}PROONLY`, "basic")).toEqual({
      ...INVALID,
      message: "This code only applies to the Pro plan",
    });
    const res = await checkout(me, `${PREFIX}PROONLY`, "basic");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(REFUSED);
    expect(
      await db.select().from(promo_redemptions).where(eq(promo_redemptions.promo_code_id, promo.id)),
    ).toHaveLength(0);

    expect(await validateBody(me, `${PREFIX}PROONLY`, "premium")).toEqual({
      ...TWENTY_OFF,
      scope: "premium",
    });
  });

  test("a Standard-only code on the Pro page names Standard", async () => {
    const me = await pupil("scope-standard");
    await plant("STDONLY", { scope: "basic" });
    expect(await validateBody(me, `${PREFIX}STDONLY`, "premium")).toEqual({
      ...INVALID,
      message: "This code only applies to the Standard plan",
    });
  });

  test("the plan is named only once every other check has passed", async () => {
    // Scope is checked last so that naming the plan gives nothing away. A Pro-only code aimed
    // at somebody else, or out of its window, must read like any other refusal; otherwise the
    // plan message would confirm to a stranger that the code exists.
    const me = await pupil("scope-last-me");
    const them = await pupil("scope-last-them");
    await plant("PROTHEIRS", { scope: "premium", target_type: "user", target_user_id: them.user.id });
    await plant("PROOLD", { scope: "premium", expires_at: new Date(Date.now() - DAY_MS).toISOString() });
    const nothing = await (await validate(me, NO_SUCH_CODE, "basic")).text();

    expect(await (await validate(me, `${PREFIX}PROTHEIRS`, "basic")).text()).toBe(nothing);
    expect(await (await validate(me, `${PREFIX}PROOLD`, "basic")).text()).toBe(nothing);
  });
});
