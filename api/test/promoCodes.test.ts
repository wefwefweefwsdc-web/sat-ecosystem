/**
 * The admin side of a promo code: what `POST /promo-codes` stores, what an edit may and may not
 * change, the switch, the delete guard, the list and its statuses, the details dialog, the
 * numbers on /stats, and the two automatic rules.
 *
 * The delete guard is where getting it wrong costs a plain-text 500 rather than a 400: every
 * spend leaves a `payment_orders` row and a ledger row pointing at the code, so a code that merely
 * *looks* untouched takes an FK violation with it on the way out. The edit lock is the same
 * question asked earlier: once a pupil has paid on the strength of a code, what it *is* is frozen.
 *
 * Every code this file plants or creates starts with BUNPC, so `reset()` can find it again.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like, or } from "drizzle-orm";
import { TIER_PRICES } from "@sat/contracts";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { reportDay } from "../src/middleware/traffic";
import { TRIAL_DURATION_DAYS } from "../src/modules/attempts/service";
import { invalidatePromoRules } from "../src/modules/promoCodes/rules";
import {
  authHeaders,
  call,
  cleanup,
  createUser,
  del,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type DbUser,
} from "./helpers";

const { payment_orders, promo_codes, promo_redemptions, promo_settings, teacher_groups, users } = schema;

type PromoInsert = typeof promo_codes.$inferInsert;
type PromoRow = typeof promo_codes.$inferSelect;
type OrderInsert = typeof payment_orders.$inferInsert;
type RedemptionInsert = typeof promo_redemptions.$inferInsert;

const PREFIX = "BUNPC";
const DAY_MS = 86_400_000;

const DUPLICATE_CODE = "A promo code with this name already exists";
const TARGET_NOT_FOUND = "Target not found";
const LOCKED_WHEN_USED =
  "This code has already been used; only its description, dates, limits and active switch can change";
// The Python's words, unchanged by the rewrite.
const DELETE_REFUSED = "Cannot delete a used promo code — it is linked to a payment";
const INVALID_CODE = "Promo kod yaroqsiz yoki muddati tugagan";

const inDays = (n: number) => new Date(Date.now() + n * DAY_MS).toISOString();

/**
 * Orders first, then codes, then users. `payment_orders.promo_code_id` has no ON DELETE, so a
 * code with an order still pointing at it cannot go; `promo_codes.used_by_user_id` has none
 * either, so a spent code has to go before `cleanup()` can take its spender. Ledger rows cascade
 * with their code. Codes are found by prefix and also by creator, because a pupil's own offer
 * minted through /my-offer is named by the server and carries the pupil as its creator.
 */
async function reset(): Promise<void> {
  const testUserIds = (
    await db.select({ id: users.id }).from(users).where(like(users.email, "%@test.com"))
  ).map((u) => u.id);
  const mine = testUserIds.length
    ? or(like(promo_codes.code, `${PREFIX}%`), inArray(promo_codes.created_by_user_id, testUserIds))
    : like(promo_codes.code, `${PREFIX}%`);
  const codeIds = (await db.select({ id: promo_codes.id }).from(promo_codes).where(mine)).map((r) => r.id);
  if (codeIds.length) await db.delete(payment_orders).where(inArray(payment_orders.promo_code_id, codeIds));
  if (testUserIds.length) await db.delete(payment_orders).where(inArray(payment_orders.user_id, testUserIds));
  if (codeIds.length) await db.delete(promo_codes).where(inArray(promo_codes.id, codeIds));
  await cleanup();
}

beforeEach(reset);
afterEach(reset);

/**
 * The rules are held Off for the whole file, whatever the development database had, and put
 * back afterwards. Written straight to the table, so the process's thirty-second cache has to be
 * told each time.
 */
const RULES_OFF = { mock_trial_enabled: false, post_trial_enabled: false, post_trial_percent: 50 };
let savedRules: typeof promo_settings.$inferSelect | undefined;

async function storeRules(
  values: typeof RULES_OFF & { updated_by_user_id?: number | null; updated_at?: string },
): Promise<void> {
  const set = { ...values, updated_at: values.updated_at ?? new Date().toISOString() };
  await db
    .insert(promo_settings)
    .values({ id: 1, ...set })
    .onConflictDoUpdate({ target: promo_settings.id, set });
  invalidatePromoRules();
}

beforeAll(async () => {
  [savedRules] = await db.select().from(promo_settings).where(eq(promo_settings.id, 1));
  await storeRules(RULES_OFF);
});

afterAll(async () => {
  if (!savedRules) {
    await db.delete(promo_settings).where(eq(promo_settings.id, 1));
    invalidatePromoRules();
    return;
  }
  // Whoever last saved them may be a fixture account a cleanup has since removed, and the
  // foreign key would refuse their id back.
  const by = savedRules.updated_by_user_id;
  const [stillThere] = by === null ? [] : await db.select({ id: users.id }).from(users).where(eq(users.id, by));
  await storeRules({
    mock_trial_enabled: savedRules.mock_trial_enabled,
    post_trial_enabled: savedRules.post_trial_enabled,
    post_trial_percent: savedRules.post_trial_percent,
    updated_by_user_id: stillThere?.id ?? null,
    updated_at: savedRules.updated_at,
  });
});

async function adminHeaders() {
  return authHeaders(await tokenFor(await testAdmin()));
}

/**
 * The admin and the pupil most cases need. `testAdmin()` and `testStudent()` are plain inserts
 * at fixed addresses, so a case that calls this must not call either of them again.
 */
async function cast() {
  const admin = await testAdmin();
  const student = await testStudent();
  return {
    admin,
    student,
    adminH: authHeaders(await tokenFor(admin)),
    studentH: authHeaders(await tokenFor(student)),
  };
}

/** A code written straight to the table: a 20% public admin code unless told otherwise. */
async function plantCode(values: Partial<PromoInsert> & { code: string }): Promise<PromoRow> {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(promo_codes)
    .values({ discount_percent: 20, is_active: true, created_at: now, updated_at: now, ...values })
    .returning();
  return row!;
}

/** A Standard order, paid unless told otherwise. */
async function plantOrder(values: Partial<OrderInsert> & { user_id: number; amount_tiyin: number }) {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(payment_orders)
    .values({ plan: "BASIC", days: 30, status: "paid", discount_tiyin: 0, created_at: now, updated_at: now, ...values })
    .returning();
  return row!;
}

async function plantRedemption(values: Partial<RedemptionInsert> & { promo_code_id: number }) {
  const [row] = await db
    .insert(promo_redemptions)
    .values({ redeemed_at: new Date().toISOString(), ...values })
    .returning();
  return row!;
}

/** A code somebody has spent once: the counter, the spender and the ledger row all agree. */
async function plantUsed(code: string, spender: DbUser, values: Partial<PromoInsert> = {}): Promise<PromoRow> {
  const row = await plantCode({
    code,
    max_uses: 10,
    used_count: 1,
    used_by_user_id: spender.id,
    used_at: new Date().toISOString(),
    ...values,
  });
  await plantRedemption({ promo_code_id: row.id, user_id: spender.id });
  return row;
}

async function rowOf(id: number): Promise<PromoRow | undefined> {
  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.id, id));
  return row;
}

/** One entry of a FastAPI-shaped 422, found by where it points. */
function issueAt(detail: any[], ...loc: string[]): any {
  return detail.find((d) => JSON.stringify(d.loc) === JSON.stringify(loc));
}

/** A teacher's live group, an archived one, and a head counselor, for the audience cases. */
async function audiences() {
  const teacher = await testTeacher();
  const counselor = await createUser({
    email: "counselor@test.com",
    full_name: "Test Counselor",
    role: "HEAD_COUNSELOR",
    subscription: false,
  });
  const now = new Date().toISOString();
  const [group] = await db
    .insert(teacher_groups)
    .values({ teacher_id: teacher.id, name: "BUNPC Group", created_at: now, updated_at: now })
    .returning();
  const [archived] = await db
    .insert(teacher_groups)
    .values({ teacher_id: teacher.id, name: "BUNPC Archived", archived_at: now, created_at: now, updated_at: now })
    .returning();
  return { teacher, counselor, group: group!, archived: archived! };
}

describe("creating a promo code", () => {
  test("no cap asked for is stored as no cap, which is the old single-use code", async () => {
    const res = await post("/promo-codes", {
      json: { code: "BUNPCPLAIN", discount_percent: 20 },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.max_uses).toBeNull();
    expect(body.used_count).toBe(0);

    const [row] = await db.select().from(promo_codes).where(eq(promo_codes.id, body.id));
    expect(row!.max_uses).toBeNull();
    expect(row!.used_count).toBe(0);
  });

  test("the cap is stored and comes back on the wire", async () => {
    const res = await post("/promo-codes", {
      json: { code: "BUNPCCAP", discount_percent: 20, max_uses: 5 },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.max_uses).toBe(5);
    expect(body.used_count).toBe(0);
  });

  test("an explicit null is the same as saying nothing", async () => {
    const res = await post("/promo-codes", {
      json: { code: "BUNPCNULL", discount_percent: 20, max_uses: null },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    expect((await res.json()).max_uses).toBeNull();
  });

  test("a cap of nought, a negative one and a fraction are all refused", async () => {
    const headers = await adminHeaders();
    for (const max_uses of [0, -3, 2.5]) {
      const res = await post("/promo-codes", {
        json: { code: "BUNPCBAD", discount_percent: 20, max_uses },
        headers,
      });
      expect(res.status).toBe(422);
    }
  });

  test("a percentage code comes back as the list shows it, old fields first", async () => {
    const res = await post("/promo-codes", {
      json: { code: "  bunpcpct ", discount_percent: 15, description: "Autumn" },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    // The key order is the contract: a client that reads the old shape by position still finds
    // what it always did, and the new fields follow it.
    expect(Object.keys(body)).toEqual([
      "id",
      "code",
      "description",
      "discount_percent",
      "expires_at",
      "is_active",
      "used_by_user_id",
      "used_at",
      "max_uses",
      "used_count",
      "created_at",
      "discount_type",
      "discount_amount_som",
      "duration_days",
      "starts_at",
      "per_user_limit",
      "scope",
      "target_type",
      "target_id",
      "target_name",
      "status",
      "in_use",
    ]);
    expect(body).toMatchObject({
      code: "BUNPCPCT",
      description: "Autumn",
      discount_percent: 15,
      discount_type: "percent",
      discount_amount_som: null,
      duration_days: null,
      starts_at: null,
      expires_at: null,
      is_active: true,
      per_user_limit: 1,
      scope: "all",
      target_type: "public",
      target_id: null,
      target_name: null,
      status: "active",
      in_use: false,
    });
  });

  test("a fixed code is stored in tiyin with nought percent, and answered in so'm", async () => {
    const res = await post("/promo-codes", {
      json: { code: "BUNPCFIX", discount_type: "fixed", discount_amount_som: 50_000, scope: "basic" },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({
      discount_type: "fixed",
      discount_amount_som: 50_000,
      discount_percent: 0,
      duration_days: null,
      scope: "basic",
      status: "active",
      in_use: false,
    });

    const row = await rowOf(body.id);
    expect(row!.kind).toBe("discount");
    expect(row!.discount_amount_tiyin).toBe(5_000_000);
    expect(row!.discount_percent).toBe(0);
  });

  test("a trial code stores its days as kind trial at a hundred percent, whatever percent was sent", async () => {
    const res = await post("/promo-codes", {
      json: { code: "BUNPCTRIAL", discount_type: "trial", duration_days: 14, discount_percent: 30, scope: "premium" },
      headers: await adminHeaders(),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({
      discount_type: "trial",
      duration_days: 14,
      discount_percent: 100,
      discount_amount_som: null,
      scope: "premium",
      status: "active",
      in_use: false,
    });

    const row = await rowOf(body.id);
    expect(row!.kind).toBe("trial");
    expect(row!.discount_amount_tiyin).toBeNull();
  });

  test("a type with no value of its own, or an audience with nobody in it, is Field required", async () => {
    const headers = await adminHeaders();
    const cases = [
      { json: { code: "BUNPCMISS", discount_type: "percent" }, field: "discount_percent" },
      { json: { code: "BUNPCMISS", discount_type: "fixed", discount_percent: 10 }, field: "discount_amount_som" },
      { json: { code: "BUNPCMISS", discount_type: "trial" }, field: "duration_days" },
      { json: { code: "BUNPCMISS", discount_percent: 10, target_type: "group" }, field: "target_id" },
    ];
    for (const { json, field } of cases) {
      const res = await post("/promo-codes", { json, headers });
      expect(res.status).toBe(422);
      const issue = issueAt((await res.json()).detail, "body", field);
      expect(issue).toMatchObject({ type: "missing", msg: "Field required" });
    }
    expect(await db.select().from(promo_codes).where(eq(promo_codes.code, "BUNPCMISS"))).toHaveLength(0);
  });

  test("a per-pupil limit above the total cap is a 422, and no cap counts as one use", async () => {
    const headers = await adminHeaders();
    const tooHigh = "The per-pupil limit cannot be higher than the total number of uses";
    const cases = [
      { json: { discount_percent: 10, max_uses: 2, per_user_limit: 3 }, message: tooHigh },
      // No cap is the old single-use code, so even two per pupil is more than it has.
      { json: { discount_percent: 10, per_user_limit: 2 }, message: tooHigh },
      {
        json: { discount_type: "trial", duration_days: 7, max_uses: 5, per_user_limit: 2 },
        message: "A free-trial code can be used once per pupil",
      },
    ];
    for (const { json, message } of cases) {
      const res = await post("/promo-codes", { json: { code: "BUNPCLIMIT", ...json }, headers });
      expect(res.status).toBe(422);
      const issue = issueAt((await res.json()).detail, "body", "per_user_limit");
      expect(issue).toMatchObject({ type: "value_error", msg: `Value error, ${message}` });
    }
    expect(await db.select().from(promo_codes).where(eq(promo_codes.code, "BUNPCLIMIT"))).toHaveLength(0);
  });

  test("a start that is not before the end is a 422 rather than the table's CHECK", async () => {
    const headers = await adminHeaders();
    const windows = [
      ["2026-12-01T00:00:00Z", "2026-11-01T00:00:00Z"],
      ["2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"],
    ];
    for (const [starts_at, expires_at] of windows) {
      const res = await post("/promo-codes", {
        json: { code: "BUNPCWINDOW", discount_percent: 10, starts_at, expires_at },
        headers,
      });
      expect(res.status).toBe(422);
      const issue = issueAt((await res.json()).detail, "body", "starts_at");
      expect(issue).toMatchObject({
        type: "value_error",
        msg: "Value error, The start date must be before the end date",
      });
    }
  });

  test("a code aimed at a pupil, a group or a centre names who it is for", async () => {
    const { adminH, student } = await cast();
    const { group, counselor } = await audiences();
    const cases = [
      { code: "BUNPCFORUSER", target_type: "user", target_id: student.id, name: "Test Student" },
      { code: "BUNPCFORGROUP", target_type: "group", target_id: group.id, name: "BUNPC Group" },
      { code: "BUNPCFORCENTRE", target_type: "centre", target_id: counselor.id, name: "Test Counselor" },
    ];
    for (const { code, target_type, target_id, name } of cases) {
      const res = await post("/promo-codes", {
        json: { code, discount_percent: 10, target_type, target_id },
        headers: adminH,
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ target_type, target_id, target_name: name });
    }

    // A public code carries no id, whatever was sent, so the next save of the form without one
    // is not read as a change of audience.
    const res = await post("/promo-codes", {
      json: { code: "BUNPCFORALL", discount_percent: 10, target_type: "public", target_id: student.id },
      headers: adminH,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ target_type: "public", target_id: null, target_name: null });
  });

  test("a target that does not exist, is archived, or is not a head counselor is Target not found", async () => {
    const { adminH, student } = await cast();
    const { archived } = await audiences();
    const cases = [
      { target_type: "user", target_id: 99_999_999 },
      { target_type: "group", target_id: 99_999_999 },
      { target_type: "group", target_id: archived.id },
      { target_type: "centre", target_id: 99_999_999 },
      { target_type: "centre", target_id: student.id },
      // Past what an int4 column holds, or no id at all: nothing has one, so these are missing
      // targets too — not an out-of-range error from Postgres answered as a 500.
      { target_type: "user", target_id: 2_147_483_648 },
      { target_type: "group", target_id: 0 },
      { target_type: "centre", target_id: -5 },
    ];
    for (const target of cases) {
      const res = await post("/promo-codes", {
        json: { code: "BUNPCNOBODY", discount_percent: 10, ...target },
        headers: adminH,
      });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(TARGET_NOT_FOUND);
    }
    expect(await db.select().from(promo_codes).where(eq(promo_codes.code, "BUNPCNOBODY"))).toHaveLength(0);
  });

  test("a fixed amount must leave something to pay on the cheapest plan it can buy", async () => {
    const headers = await adminHeaders();
    const standard = TIER_PRICES.basic;
    const pro = TIER_PRICES.premium;
    const tooMuch = (som: number) =>
      `A fixed discount must be less than ${som.toLocaleString("en-US")} UZS, the cheapest plan it applies to`;

    const refused = [
      { scope: "all", amount: standard, cheapest: standard },
      { scope: "basic", amount: standard, cheapest: standard },
      { scope: "premium", amount: pro, cheapest: pro },
    ];
    for (const { scope, amount, cheapest } of refused) {
      const res = await post("/promo-codes", {
        json: { code: "BUNPCTOOMUCH", discount_type: "fixed", discount_amount_som: amount, scope },
        headers,
      });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(tooMuch(cheapest));
    }

    // A Pro-only code is measured against the Pro price, so it may take off more than the whole
    // of a Standard month.
    const accepted = [
      { code: "BUNPCFIXALL", scope: "all", amount: standard - 1 },
      { code: "BUNPCFIXPRO1", scope: "premium", amount: standard },
      { code: "BUNPCFIXPRO2", scope: "premium", amount: pro - 1 },
    ];
    for (const { code, scope, amount } of accepted) {
      const res = await post("/promo-codes", {
        json: { code, discount_type: "fixed", discount_amount_som: amount, scope },
        headers,
      });
      expect(res.status).toBe(201);
      expect((await res.json()).discount_amount_som).toBe(amount);
    }
  });

  test("a name already taken is a 400, compared after upper-casing", async () => {
    const headers = await adminHeaders();
    expect((await post("/promo-codes", { json: { code: "BUNPCDUP", discount_percent: 10 }, headers })).status).toBe(201);
    const res = await post("/promo-codes", { json: { code: "bunpcdup", discount_percent: 30 }, headers });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(DUPLICATE_CODE);
  });

  test("two saves of one name at the same instant make one code and one 400, never a 500", async () => {
    // Both can pass the pre-check before either inserts; the unique index then decides, and the
    // loser has to be told the same thing the pre-check would have said.
    const headers = await adminHeaders();
    const results = await Promise.all([
      post("/promo-codes", { json: { code: "BUNPCRACE", discount_percent: 10 }, headers }),
      post("/promo-codes", { json: { code: "BUNPCRACE", discount_percent: 20 }, headers }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    const loser = results.find((r) => r.status === 400)!;
    expect((await loser.json()).detail).toBe(DUPLICATE_CODE);
    expect(await db.select().from(promo_codes).where(eq(promo_codes.code, "BUNPCRACE"))).toHaveLength(1);
  });
});

describe("editing a promo code", () => {
  /** The whole form as a screen would resend it, built from what the server answered. */
  function formOf(code: any) {
    return {
      code: code.code,
      description: code.description,
      discount_type: code.discount_type,
      discount_percent: code.discount_type === "percent" ? code.discount_percent : null,
      discount_amount_som: code.discount_amount_som,
      duration_days: code.duration_days,
      starts_at: code.starts_at,
      expires_at: code.expires_at,
      max_uses: code.max_uses,
      per_user_limit: code.per_user_limit,
      scope: code.scope,
      target_type: code.target_type,
      target_id: code.target_id,
    };
  }

  test("an unused code can become anything, and a new type clears the old type's columns", async () => {
    const { adminH, student } = await cast();
    const row = await plantCode({
      code: "BUNPCEDIT",
      discount_percent: 0,
      discount_amount_tiyin: 5_000_000,
      scope: "basic",
    });

    let res = await patch(`/promo-codes/${row.id}`, {
      json: {
        code: " bunpcedit2 ",
        description: "Now a free fortnight",
        discount_type: "trial",
        duration_days: 14,
        scope: "premium",
        target_type: "user",
        target_id: student.id,
      },
      headers: adminH,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      code: "BUNPCEDIT2",
      description: "Now a free fortnight",
      discount_type: "trial",
      duration_days: 14,
      discount_percent: 100,
      discount_amount_som: null,
      scope: "premium",
      target_type: "user",
      target_id: student.id,
      target_name: "Test Student",
    });
    let stored = await rowOf(row.id);
    expect(stored!.kind).toBe("trial");
    expect(stored!.discount_amount_tiyin).toBeNull();
    expect(stored!.target_user_id).toBe(student.id);

    res = await patch(`/promo-codes/${row.id}`, {
      json: { discount_type: "percent", discount_percent: 25, target_type: "public" },
      headers: adminH,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      discount_type: "percent",
      discount_percent: 25,
      duration_days: null,
      target_type: "public",
      target_id: null,
      target_name: null,
    });
    stored = await rowOf(row.id);
    expect(stored!.kind).toBe("discount");
    expect(stored!.duration_days).toBeNull();
    expect(stored!.target_user_id).toBeNull();

    res = await patch(`/promo-codes/${row.id}`, {
      json: { discount_type: "fixed", discount_amount_som: 40_000 },
      headers: adminH,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ discount_type: "fixed", discount_percent: 0, discount_amount_som: 40_000 });
    expect((await rowOf(row.id))!.discount_amount_tiyin).toBe(4_000_000);
  });

  test("a used code refuses any change to its name, type, value, plan or audience", async () => {
    const { adminH, student } = await cast();
    const row = await plantUsed("BUNPCLOCK", student, { scope: "basic" });
    const changes = [
      { code: "BUNPCLOCK2" },
      { discount_type: "fixed", discount_amount_som: 10_000 },
      { discount_type: "trial", duration_days: 7 },
      { discount_percent: 30 },
      { scope: "premium" },
      { scope: "all" },
      { target_type: "user", target_id: student.id },
    ];
    for (const json of changes) {
      const res = await patch(`/promo-codes/${row.id}`, { json, headers: adminH });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(LOCKED_WHEN_USED);
    }
    expect(await rowOf(row.id)).toEqual(row);
  });

  test("any one trace of a spend is enough to lock a code", async () => {
    // A cancellation gives the use back and clears the spender while the order and the released
    // ledger row stay; an order from before the ledger has no ledger row. Each trace alone is a
    // pupil who paid, or tried to, on the strength of what the code said.
    const { adminH, student } = await cast();
    const byCounter = await plantCode({ code: "BUNPCTRACECOUNT", max_uses: 5, used_count: 1 });
    const bySpender = await plantCode({
      code: "BUNPCTRACEBY",
      used_by_user_id: student.id,
      used_at: new Date().toISOString(),
    });
    const byOrder = await plantCode({ code: "BUNPCTRACEORDER", max_uses: 5 });
    await plantOrder({
      user_id: student.id,
      promo_code_id: byOrder.id,
      status: "cancelled",
      amount_tiyin: 28_720_000,
      discount_tiyin: 7_180_000,
    });
    const byLedger = await plantCode({ code: "BUNPCTRACELEDGER", max_uses: 5 });
    await plantRedemption({
      promo_code_id: byLedger.id,
      user_id: student.id,
      released_at: new Date().toISOString(),
    });
    const untouched = await plantCode({ code: "BUNPCTRACENONE", max_uses: 5 });

    const list: any[] = await (await get("/promo-codes", { headers: adminH })).json();
    const inUse = (id: number) => list.find((c) => c.id === id)?.in_use;

    for (const row of [byCounter, bySpender, byOrder, byLedger]) {
      expect(inUse(row.id)).toBe(true);
      const res = await patch(`/promo-codes/${row.id}`, { json: { discount_percent: 30 }, headers: adminH });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(LOCKED_WHEN_USED);
    }

    expect(inUse(untouched.id)).toBe(false);
    const res = await patch(`/promo-codes/${untouched.id}`, { json: { discount_percent: 30 }, headers: adminH });
    expect(res.status).toBe(200);
    expect((await res.json()).discount_percent).toBe(30);
  });

  test("a used code still takes a new description, dates, cap and per-pupil limit", async () => {
    const { adminH, student } = await cast();
    const row = await plantUsed("BUNPCOPEN", student, { max_uses: 10, used_count: 2 });
    const starts = inDays(-1);
    const ends = inDays(60);

    const res = await patch(`/promo-codes/${row.id}`, {
      json: { description: "Spring intake", starts_at: starts, expires_at: ends, max_uses: 12, per_user_limit: 2 },
      headers: adminH,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      description: "Spring intake",
      max_uses: 12,
      per_user_limit: 2,
      used_count: 2,
      in_use: true,
    });
    expect(Date.parse(body.starts_at)).toBe(Date.parse(starts));
    expect(Date.parse(body.expires_at)).toBe(Date.parse(ends));
  });

  test("resending the whole unchanged form of a used code is not a change", async () => {
    // The screen sends its whole form on every save. A locked field sent back as it was must not
    // read as an attempt to change it, or a used code could never have its description fixed.
    const { adminH, student } = await cast();
    const codes = [
      await plantUsed("BUNPCFORMPCT", student, {
        discount_percent: 15,
        scope: "basic",
        target_type: "user",
        target_user_id: student.id,
        starts_at: inDays(-1),
        expires_at: inDays(30),
      }),
      await plantUsed("BUNPCFORMFIX", student, { discount_percent: 0, discount_amount_tiyin: 2_000_000 }),
      await plantUsed("BUNPCFORMTRL", student, { kind: "trial", discount_percent: 100, duration_days: 7 }),
    ];
    for (const row of codes) {
      const before = await (await get(`/promo-codes/${row.id}`, { headers: adminH })).json();
      const res = await patch(`/promo-codes/${row.id}`, {
        json: { ...formOf(before), description: "Resent" },
        headers: adminH,
      });
      expect(res.status).toBe(200);
      const after = await res.json();
      expect(after.description).toBe("Resent");
      expect(formOf(after)).toEqual({ ...formOf(before), description: "Resent" });
    }
  });

  test("the cap cannot go below the uses already spent", async () => {
    const { adminH, student } = await cast();
    const row = await plantUsed("BUNPCCAPLOW", student, { max_uses: 10, used_count: 3 });

    let res = await patch(`/promo-codes/${row.id}`, { json: { max_uses: 2 }, headers: adminH });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "This code has already been used 3 times, so its total number of uses cannot be set below 3",
    );
    expect((await rowOf(row.id))!.max_uses).toBe(10);

    // Clearing the cap is not a way round it: an uncapped code is single-use, so null is a cap of one.
    res = await patch(`/promo-codes/${row.id}`, { json: { max_uses: null }, headers: adminH });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "This code has already been used 3 times, so its total number of uses cannot be set below 3",
    );
    expect((await rowOf(row.id))!.max_uses).toBe(10);

    // Down to exactly what was spent is allowed, and leaves the code used up.
    res = await patch(`/promo-codes/${row.id}`, { json: { max_uses: 3 }, headers: adminH });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ max_uses: 3, status: "exhausted" });
  });

  test("an explicit null clears the end date, and leaving the key out keeps it", async () => {
    const { adminH } = await cast();
    const starts = inDays(-1);
    const ends = inDays(30);
    const row = await plantCode({ code: "BUNPCDATES", starts_at: starts, expires_at: ends });

    let res = await patch(`/promo-codes/${row.id}`, { json: { description: "Dates kept" }, headers: adminH });
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(Date.parse(body.expires_at)).toBe(Date.parse(ends));
    expect(Date.parse(body.starts_at)).toBe(Date.parse(starts));

    res = await patch(`/promo-codes/${row.id}`, { json: { expires_at: null }, headers: adminH });
    expect(res.status).toBe(200);
    body = await res.json();
    expect(body.expires_at).toBeNull();
    expect(Date.parse(body.starts_at)).toBe(Date.parse(starts));
    expect((await rowOf(row.id))!.expires_at).toBeNull();
  });

  test("an edit that breaks a rule is refused with the rule, and changes nothing", async () => {
    const { adminH } = await cast();
    await plantCode({ code: "BUNPCTAKEN" });
    const row = await plantCode({ code: "BUNPCRULES", max_uses: 5, expires_at: inDays(30) });
    const cases = [
      { json: { starts_at: inDays(40) }, detail: "The start date must be before the end date" },
      { json: { per_user_limit: 6 }, detail: "The per-pupil limit cannot be higher than the total number of uses" },
      { json: { discount_type: "fixed" }, detail: "A fixed discount needs discount_amount_som" },
      {
        json: { discount_type: "fixed", discount_amount_som: TIER_PRICES.basic },
        detail: `A fixed discount must be less than ${TIER_PRICES.basic.toLocaleString("en-US")} UZS, the cheapest plan it applies to`,
      },
      { json: { target_type: "group", target_id: 99_999_999 }, detail: TARGET_NOT_FOUND },
      { json: { code: "bunpctaken" }, detail: DUPLICATE_CODE },
    ];
    for (const { json, detail } of cases) {
      const res = await patch(`/promo-codes/${row.id}`, { json, headers: adminH });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(detail);
    }
    expect(await rowOf(row.id)).toEqual(row);
  });

  test("a pupil's own code, and one that does not exist, are both 404 to an edit", async () => {
    const { adminH, student } = await cast();
    const minted = await plantCode({
      code: "BUNPCEDITMINE",
      kind: "trial",
      discount_percent: 100,
      duration_days: 7,
      owner_user_id: student.id,
    });
    for (const id of [minted.id, 99_999_999]) {
      const res = await patch(`/promo-codes/${id}`, { json: { description: "Mine now" }, headers: adminH });
      expect(res.status).toBe(404);
      expect((await res.json()).detail).toBe("Promo code not found");
    }
    expect((await rowOf(minted.id))!.description).toBeNull();
  });
});

describe("switching a promo code on and off", () => {
  test("an explicit is_active sets the switch, so saying off twice leaves it off", async () => {
    const { adminH } = await cast();
    const row = await plantCode({ code: "BUNPCSWITCH" });
    const toggle = (json: unknown) => patch(`/promo-codes/${row.id}/toggle`, { json, headers: adminH });

    for (const expected of [false, false]) {
      const res = await toggle({ is_active: false });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ is_active: expected, status: "inactive" });
    }
    const res = await toggle({ is_active: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ is_active: true, status: "active" });
  });

  test("with no body the switch flips", async () => {
    const { adminH } = await cast();
    const row = await plantCode({ code: "BUNPCFLIP" });
    for (const expected of [false, true]) {
      const res = await patch(`/promo-codes/${row.id}/toggle`, { headers: adminH });
      expect(res.status).toBe(200);
      expect((await res.json()).is_active).toBe(expected);
      expect((await rowOf(row.id))!.is_active).toBe(expected);
    }
  });

  test("a pupil cannot switch a code", async () => {
    const { studentH } = await cast();
    const row = await plantCode({ code: "BUNPCPUPILSWITCH" });
    const res = await patch(`/promo-codes/${row.id}/toggle`, { json: { is_active: false }, headers: studentH });
    expect(res.status).toBe(403);
    expect((await rowOf(row.id))!.is_active).toBe(true);
  });

  test("a pupil's own minted code is not the admin's to switch", async () => {
    const { adminH, student } = await cast();
    const minted = await plantCode({
      code: "BUNPCMINTSWITCH",
      kind: "trial",
      discount_percent: 100,
      duration_days: 7,
      owner_user_id: student.id,
    });
    const res = await patch(`/promo-codes/${minted.id}/toggle`, { json: { is_active: false }, headers: adminH });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Promo code not found");
    expect((await rowOf(minted.id))!.is_active).toBe(true);
  });

  test("a code switched off is refused by /validate and at checkout, and works again once on", async () => {
    const { adminH, studentH } = await cast();
    const row = await plantCode({ code: "BUNPCOFF", discount_percent: 20 });
    const validate = async () =>
      (await post("/promo-codes/validate", { json: { code: "bunpcoff", tier: "basic" }, headers: studentH })).json();
    const checkout = () =>
      post("/payments/create", { json: { tier: "basic", promo_code: "BUNPCOFF" }, headers: studentH });

    expect(await validate()).toEqual({
      valid: true,
      discount_percent: 20,
      message: "20% chegirma qo'llaniladi",
      discount_type: "percent",
      discount_amount_som: null,
      duration_days: null,
      scope: "all",
    });

    expect((await patch(`/promo-codes/${row.id}/toggle`, { json: { is_active: false }, headers: adminH })).status).toBe(200);

    expect(await validate()).toEqual({
      valid: false,
      discount_percent: 0,
      message: INVALID_CODE,
      discount_type: null,
      discount_amount_som: null,
      duration_days: null,
      scope: null,
    });
    let res = await checkout();
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(INVALID_CODE);
    expect(await db.select().from(payment_orders).where(eq(payment_orders.promo_code_id, row.id))).toHaveLength(0);
    expect((await rowOf(row.id))!.used_count).toBe(0);

    expect((await patch(`/promo-codes/${row.id}/toggle`, { json: { is_active: true }, headers: adminH })).status).toBe(200);

    res = await checkout();
    expect(res.status).toBe(200);
    // 20% off a 359,000 so'm Standard month.
    expect((await res.json()).amount_som).toBe(287_200);
    const [order] = await db.select().from(payment_orders).where(eq(payment_orders.promo_code_id, row.id));
    expect(order!.amount_tiyin).toBe(28_720_000);
    expect(order!.discount_tiyin).toBe(7_180_000);
  });
});

describe("a code the pupil has not paid with", () => {
  /**
   * A use is spent when the order is placed, not when it is paid, so a pupil who opened Payme
   * and closed the tab is holding one. Their own next checkout cancels that order and takes the
   * use back before it asks, so /validate — which reserves nothing — answers the way that
   * checkout will, not the way the row stands. Once they have paid, the code is spent, and
   * /validate says they have used it rather than calling it invalid.
   */
  const ALREADY_USED = "Siz bu promo koddan allaqachon foydalangansiz";
  const TWENTY_OFF = {
    valid: true,
    discount_percent: 20,
    message: "20% chegirma qo'llaniladi",
    discount_type: "percent",
    discount_amount_som: null,
    duration_days: null,
    scope: "all",
  };
  const refusedWith = (message: string) => ({
    valid: false,
    discount_percent: 0,
    message,
    discount_type: null,
    discount_amount_som: null,
    duration_days: null,
    scope: null,
  });

  async function validate(headers: Record<string, string>, code: string) {
    const res = await post("/promo-codes/validate", { json: { code, tier: "basic" }, headers });
    expect(res.status).toBe(200);
    return res.json();
  }
  const checkout = (headers: Record<string, string>, code: string) =>
    post("/payments/create", { json: { tier: "basic", promo_code: code }, headers });
  const ordersOn = (promoId: number) =>
    db
      .select({ id: payment_orders.id, status: payment_orders.status })
      .from(payment_orders)
      .where(eq(payment_orders.promo_code_id, promoId))
      .orderBy(payment_orders.id);

  test("a checkout left unpaid does not spend it, and the next one replaces that order", async () => {
    const { studentH } = await cast();
    const row = await plantCode({ code: "BUNPCWALKED", max_uses: 100, per_user_limit: 1 });

    const first = await checkout(studentH, "BUNPCWALKED");
    expect(first.status).toBe(200);
    const firstId = (await first.json()).order_id;
    // The row holds the use while the order can still be paid, but the pupil is not told so.
    expect((await rowOf(row.id))!.used_count).toBe(1);
    expect(await validate(studentH, "bunpcwalked")).toEqual(TWENTY_OFF);

    const second = await checkout(studentH, "BUNPCWALKED");
    expect(second.status).toBe(200);
    const secondId = (await second.json()).order_id;
    expect(await ordersOn(row.id)).toEqual([
      { id: firstId, status: "cancelled" },
      { id: secondId, status: "pending" },
    ]);
    expect((await rowOf(row.id))!.used_count).toBe(1);
  });

  test("paid, /validate says it was used and the checkout refuses it", async () => {
    const { studentH } = await cast();
    const capped = await plantCode({ code: "BUNPCPAID", max_uses: 100, per_user_limit: 1 });
    // No cap: one use in all, guarded by used_by_user_id, which is the shape of a pupil's own offer.
    const single = await plantCode({ code: "BUNPCPAIDONE" });

    for (const row of [capped, single]) {
      const res = await checkout(studentH, row.code);
      expect(res.status).toBe(200);
      const orderId = (await res.json()).order_id;
      await db.update(payment_orders).set({ status: "paid" }).where(eq(payment_orders.id, orderId));

      expect(await validate(studentH, row.code)).toEqual(refusedWith(ALREADY_USED));
      const again = await checkout(studentH, row.code);
      expect(again.status).toBe(400);
      expect((await again.json()).detail).toBe(INVALID_CODE);
      expect(await ordersOn(row.id)).toEqual([{ id: orderId, status: "paid" }]);
    }
  });

  test("an order Payme holds a transaction for is not given back, so its use reads as spent", async () => {
    const { studentH } = await cast();
    const row = await plantCode({ code: "BUNPCINFLIGHT", max_uses: 100, per_user_limit: 1 });
    const orderId = (await (await checkout(studentH, "BUNPCINFLIGHT")).json()).order_id;
    await db
      .update(payment_orders)
      .set({ payme_transaction_id: "bunpc_in_flight" })
      .where(eq(payment_orders.id, orderId));

    expect(await validate(studentH, "BUNPCINFLIGHT")).toEqual(refusedWith(ALREADY_USED));
    expect((await checkout(studentH, "BUNPCINFLIGHT")).status).toBe(400);
    expect(await ordersOn(row.id)).toEqual([{ id: orderId, status: "pending" }]);
  });

  test("somebody else's unpaid order keeps a one-use code from this pupil for half an hour", async () => {
    const { studentH } = await cast();
    const other = await createUser({ email: "bunpc-other@test.com", full_name: "Other Pupil" });
    const row = await plantCode({ code: "BUNPCTHEIRS" });

    const theirs = await checkout(authHeaders(await tokenFor(other)), "BUNPCTHEIRS");
    expect(theirs.status).toBe(200);
    const theirId = (await theirs.json()).order_id;

    // Not this pupil's use, so the plain refusal rather than "you have used it".
    expect(await validate(studentH, "BUNPCTHEIRS")).toEqual(refusedWith(INVALID_CODE));

    // Past the half hour the next checkout takes it back, so /validate already says yes...
    const abandoned = new Date(Date.now() - 31 * 60_000).toISOString();
    await db.update(payment_orders).set({ created_at: abandoned }).where(eq(payment_orders.id, theirId));
    expect(await validate(studentH, "BUNPCTHEIRS")).toEqual(TWENTY_OFF);

    // ...and it does.
    const mine = await checkout(studentH, "BUNPCTHEIRS");
    expect(mine.status).toBe(200);
    const mineId = (await mine.json()).order_id;
    expect(await ordersOn(row.id)).toEqual([
      { id: theirId, status: "cancelled" },
      { id: mineId, status: "pending" },
    ]);
  });
});

describe("deleting a promo code", () => {
  /**
   * Overrides may be a function of the admin's id, because `testAdmin()` is a plain insert at a
   * fixed address rather than a get-or-create: calling it a second time inside one test is a
   * duplicate-key error on `ix_users_email`. A planted spender therefore has to be the admin
   * this helper already made, not one the caller fetches for itself.
   */
  async function plant(
    overrides:
      | Partial<typeof promo_codes.$inferInsert>
      | ((adminId: number) => Partial<typeof promo_codes.$inferInsert>),
  ) {
    const admin = await testAdmin();
    const extra = typeof overrides === "function" ? overrides(admin.id) : overrides;
    const now = new Date().toISOString();
    const [row] = await db
      .insert(promo_codes)
      .values({
        code: "BUNPCDEL",
        discount_percent: 20,
        is_active: true,
        created_by_user_id: admin.id,
        created_at: now,
        updated_at: now,
        ...extra,
      })
      .returning();
    return { row: row!, adminId: admin.id, headers: authHeaders(await tokenFor(admin)) };
  }

  test("an untouched code is deleted", async () => {
    const { row, headers } = await plant({ max_uses: 5 });
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(204);
    expect(await db.select().from(promo_codes).where(eq(promo_codes.id, row.id))).toHaveLength(0);
  });

  test("a capped code with uses left but spends behind it is refused", async () => {
    // The shape a Payme cancellation leaves: it nulls used_by_user_id and gives one use back,
    // so the old guard saw an unused code while two paid orders still pointed at this row.
    // Reading the counter as well is what turns that FK violation back into a 400.
    const { row, headers } = await plant({ max_uses: 5, used_count: 2, used_by_user_id: null });
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(DELETE_REFUSED);
    expect(await db.select().from(promo_codes).where(eq(promo_codes.id, row.id))).toHaveLength(1);
  });

  test("a spent single-use code is refused as it always was", async () => {
    const { row, headers } = await plant((adminId) => ({
      used_by_user_id: adminId,
      used_at: new Date().toISOString(),
    }));
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(DELETE_REFUSED);
  });

  test("a code an order still carries is refused, though every use was given back", async () => {
    const { row, adminId, headers } = await plant({ max_uses: 5, used_count: 0 });
    await plantOrder({
      user_id: adminId,
      promo_code_id: row.id,
      status: "cancelled",
      amount_tiyin: 28_720_000,
      discount_tiyin: 7_180_000,
    });
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(DELETE_REFUSED);
    expect(await rowOf(row.id)).toBeDefined();
  });

  test("a code whose only trace is a released ledger row is refused", async () => {
    // The ledger keeps a released spend on purpose; deleting the code would take that history
    // with it through the cascade.
    const { row, adminId, headers } = await plant({ max_uses: 5 });
    await plantRedemption({ promo_code_id: row.id, user_id: adminId, released_at: new Date().toISOString() });
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(DELETE_REFUSED);
    expect(await db.select().from(promo_redemptions).where(eq(promo_redemptions.promo_code_id, row.id))).toHaveLength(1);
  });

  test("a pupil's own minted code is a 404, not the admin's to delete", async () => {
    const { row, headers } = await plant((adminId) => ({
      kind: "trial",
      discount_percent: 100,
      duration_days: 7,
      owner_user_id: adminId,
    }));
    const res = await del(`/promo-codes/${row.id}`, { headers });
    expect(res.status).toBe(404);
    expect(await rowOf(row.id)).toBeDefined();
  });

  test("a code that does not exist is a 404, not the 400", async () => {
    const headers = await adminHeaders();
    expect((await del("/promo-codes/99999999", { headers })).status).toBe(404);
  });
});

describe("the codes list", () => {
  test("it has an admin's trial code, newest first, and none of the pupils' own codes", async () => {
    const { adminH, student } = await cast();
    const older = await plantCode({ code: "BUNPCLISTPCT", created_at: inDays(-1) });
    const trial = await plantCode({ code: "BUNPCLISTTRIAL", kind: "trial", discount_percent: 100, duration_days: 14 });
    const minted = await plantCode({
      code: "BUNPCLISTMINT",
      kind: "trial",
      discount_percent: 100,
      duration_days: 7,
      owner_user_id: student.id,
    });
    const offer = await plantCode({ code: "BUNPCLISTOFFER", discount_percent: 50, owner_user_id: student.id });

    const res = await get("/promo-codes", { headers: adminH });
    expect(res.status).toBe(200);
    const list: any[] = await res.json();
    const ids = list.map((c) => c.id);
    expect(ids).toContain(trial.id);
    expect(ids).toContain(older.id);
    expect(ids).not.toContain(minted.id);
    expect(ids).not.toContain(offer.id);
    expect(ids.indexOf(trial.id)).toBeLessThan(ids.indexOf(older.id));
    expect(list.find((c) => c.id === trial.id)).toMatchObject({
      code: "BUNPCLISTTRIAL",
      discount_type: "trial",
      duration_days: 14,
      discount_percent: 100,
    });
  });

  test("a pupil cannot read it", async () => {
    const { studentH } = await cast();
    expect((await get("/promo-codes", { headers: studentH })).status).toBe(403);
  });

  test("a status is the most final thing true of the code", async () => {
    // expired, then exhausted, then inactive, then scheduled. The table's CHECK keeps a code from
    // being both expired and scheduled, so those two are never compared.
    const { adminH, student } = await cast();
    const past = inDays(-1);
    const future = inDays(5);
    const cases: [Partial<PromoInsert> & { code: string }, string][] = [
      [{ code: "BUNPCSTEXPIRED", expires_at: past, max_uses: 1, used_count: 1, is_active: false }, "expired"],
      [{ code: "BUNPCSTSPENT", max_uses: 2, used_count: 2, is_active: false, starts_at: future }, "exhausted"],
      [{ code: "BUNPCSTOFF", is_active: false, starts_at: future }, "inactive"],
      [{ code: "BUNPCSTLATER", starts_at: future }, "scheduled"],
      [{ code: "BUNPCSTLIVE", starts_at: past, expires_at: future }, "active"],
      // No cap is single use: the spender alone uses it up.
      [{ code: "BUNPCSTSINGLE", used_by_user_id: student.id, used_at: past }, "exhausted"],
      // A cap with uses left is not used up because somebody has spent it.
      [{ code: "BUNPCSTCAPPED", max_uses: 5, used_count: 1, used_by_user_id: student.id, used_at: past }, "active"],
    ];
    for (const [values] of cases) await plantCode(values);

    const list: any[] = await (await get("/promo-codes", { headers: adminH })).json();
    for (const [values, status] of cases) {
      expect({ code: values.code, status: list.find((c) => c.code === values.code)?.status }).toEqual({
        code: values.code,
        status,
      });
    }
  });
});

describe("the fixed paths beside /:id", () => {
  test("/stats, /trials, /rules and /my-offer are answered by their own routes", async () => {
    // GET /:promo_id is registered last because it matches every one of these too. Added any
    // earlier, it would answer them with a 422 for a path that is not a number, or a 403 for a
    // pupil asking for their offer.
    const { adminH, studentH } = await cast();

    let res = await get("/promo-codes/stats", { headers: adminH });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("top_codes");

    res = await get("/promo-codes/trials", { headers: adminH });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("offer_total");

    res = await get("/promo-codes/rules", { headers: adminH });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("trial_days", TRIAL_DURATION_DAYS);

    res = await get("/promo-codes/my-offer", { headers: studentH });
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  test("an id that is not a number is a 422 on the path, and an unknown one a 404", async () => {
    const headers = await adminHeaders();
    let res = await get("/promo-codes/abc", { headers });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({ type: "int_parsing", loc: ["path", "promo_id"], input: "abc" });

    res = await get("/promo-codes/99999999", { headers });
    expect(res.status).toBe(404);
  });

  test("the details list every spend, newest first, released ones and their orders included", async () => {
    const { admin, adminH, student } = await cast();
    const row = await plantCode({
      code: "BUNPCDETAIL",
      max_uses: 5,
      used_count: 1,
      used_by_user_id: student.id,
      used_at: inDays(-2),
    });
    // 20% off a 1,399,000 so'm Pro month.
    const order = await plantOrder({
      user_id: student.id,
      promo_code_id: row.id,
      plan: "PREMIUM",
      amount_tiyin: 111_920_000,
      discount_tiyin: 27_980_000,
    });
    const older = await plantRedemption({
      promo_code_id: row.id,
      user_id: student.id,
      order_id: order.id,
      redeemed_at: inDays(-2),
    });
    const newer = await plantRedemption({
      promo_code_id: row.id,
      user_id: admin.id,
      redeemed_at: inDays(-1),
      released_at: inDays(-1),
    });

    const res = await get(`/promo-codes/${row.id}`, { headers: adminH });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ id: row.id, code: "BUNPCDETAIL", in_use: true, status: "active", redemption_total: 2 });
    expect(body.redemptions.map((r: any) => r.id)).toEqual([newer.id, older.id]);
    expect(body.redemptions[0]).toMatchObject({
      user_id: admin.id,
      full_name: "Test Admin",
      email: "admin@test.com",
      order_id: null,
      order_status: null,
      amount_tiyin: null,
      discount_tiyin: null,
      plan: null,
    });
    expect(body.redemptions[0].released_at).not.toBeNull();
    expect(body.redemptions[1]).toEqual({
      id: older.id,
      user_id: student.id,
      full_name: "Test Student",
      email: "student@test.com",
      redeemed_at: expect.any(String),
      released_at: null,
      order_id: order.id,
      order_status: "paid",
      amount_tiyin: 111_920_000,
      discount_tiyin: 27_980_000,
      plan: "premium",
    });
  });

  test("a pupil's own code has no details page", async () => {
    const { adminH, student } = await cast();
    const minted = await plantCode({ code: "BUNPCDETAILMINE", discount_percent: 50, owner_user_id: student.id });
    expect((await get(`/promo-codes/${minted.id}`, { headers: adminH })).status).toBe(404);
  });
});

describe("the numbers on /stats", () => {
  const stats = async (headers: Record<string, string>) => {
    const res = await get("/promo-codes/stats", { headers });
    expect(res.status).toBe(200);
    return res.json();
  };

  test("the leaderboard ranks admin codes by uses, then paid orders, and adds up what each earned", async () => {
    // The leaderboard is global and ten long, and the development database has codes of its own,
    // so these are given use counts nothing real will reach and read back by id.
    const { adminH, student } = await cast();
    const a = await plantCode({
      code: "BUNPCTOPA",
      kind: "trial",
      discount_percent: 100,
      duration_days: 7,
      used_count: 1_000_005,
    });
    const b = await plantCode({
      code: "BUNPCTOPB",
      discount_percent: 0,
      discount_amount_tiyin: 3_000_000,
      used_count: 1_000_003,
    });
    const c = await plantCode({ code: "BUNPCTOPC", discount_percent: 20, used_count: 1_000_003 });
    const owned = await plantCode({
      code: "BUNPCTOPOWNED",
      discount_percent: 50,
      owner_user_id: student.id,
      used_count: 2_000_000,
    });
    const idle = await plantCode({ code: "BUNPCTOPIDLE", discount_percent: 10 });

    // B: two paid months (one Standard, one Pro) and a checkout still pending, which is not money.
    await plantOrder({ user_id: student.id, promo_code_id: b.id, amount_tiyin: 32_900_000, discount_tiyin: 3_000_000 });
    await plantOrder({
      user_id: student.id,
      promo_code_id: b.id,
      plan: "PREMIUM",
      amount_tiyin: 136_900_000,
      discount_tiyin: 3_000_000,
    });
    await plantOrder({
      user_id: student.id,
      promo_code_id: b.id,
      status: "pending",
      amount_tiyin: 32_900_000,
      discount_tiyin: 3_000_000,
    });
    // C: one paid month, so it ties B on uses and loses on paid orders.
    await plantOrder({ user_id: student.id, promo_code_id: c.id, amount_tiyin: 28_720_000, discount_tiyin: 7_180_000 });
    await plantOrder({
      user_id: student.id,
      promo_code_id: idle.id,
      status: "pending",
      amount_tiyin: 32_310_000,
      discount_tiyin: 3_590_000,
    });

    const body = await stats(adminH);
    const ids: number[] = body.top_codes.map((t: any) => t.id);
    expect(ids.filter((id) => [a.id, b.id, c.id].includes(id))).toEqual([a.id, b.id, c.id]);
    expect(ids).not.toContain(owned.id);
    expect(ids).not.toContain(idle.id);

    const top = (id: number) => body.top_codes.find((t: any) => t.id === id);
    expect(top(a.id)).toEqual({
      id: a.id,
      code: "BUNPCTOPA",
      discount_type: "trial",
      discount_percent: 100,
      discount_amount_som: null,
      duration_days: 7,
      uses: 1_000_005,
      paid_orders: 0,
      revenue_tiyin: 0,
      discount_tiyin: 0,
    });
    expect(top(b.id)).toEqual({
      id: b.id,
      code: "BUNPCTOPB",
      discount_type: "fixed",
      discount_percent: 0,
      discount_amount_som: 30_000,
      duration_days: null,
      uses: 1_000_003,
      paid_orders: 2,
      revenue_tiyin: 32_900_000 + 136_900_000,
      discount_tiyin: 6_000_000,
    });
    expect(top(c.id)).toEqual({
      id: c.id,
      code: "BUNPCTOPC",
      discount_type: "percent",
      discount_percent: 20,
      discount_amount_som: null,
      duration_days: null,
      uses: 1_000_003,
      paid_orders: 1,
      revenue_tiyin: 28_720_000,
      discount_tiyin: 7_180_000,
    });
  });

  test("money counts every paid order with a code, and Payme's share is promo over all paid", async () => {
    // Read as differences, because the development database has orders of its own.
    const { adminH, student } = await cast();
    const before = await stats(adminH);

    const code = await plantCode({ code: "BUNPCMONEY", discount_percent: 20 });
    // A pupil's own half-price offer counts as money too; what discounting earned is the question.
    const offer = await plantCode({ code: "BUNPCMONEYOWN", discount_percent: 50, owner_user_id: student.id });
    await plantOrder({ user_id: student.id, promo_code_id: code.id, amount_tiyin: 28_720_000, discount_tiyin: 7_180_000 });
    await plantOrder({ user_id: student.id, promo_code_id: offer.id, amount_tiyin: 17_950_000, discount_tiyin: 17_950_000 });
    await plantOrder({ user_id: student.id, amount_tiyin: 35_900_000 });
    await plantOrder({
      user_id: student.id,
      promo_code_id: code.id,
      status: "pending",
      amount_tiyin: 28_720_000,
      discount_tiyin: 7_180_000,
    });
    await plantOrder({
      user_id: student.id,
      promo_code_id: code.id,
      status: "cancelled",
      amount_tiyin: 28_720_000,
      discount_tiyin: 7_180_000,
    });

    const after = await stats(adminH);
    expect(after.money.paid_orders - before.money.paid_orders).toBe(2);
    expect(after.money.revenue_tiyin - before.money.revenue_tiyin).toBe(28_720_000 + 17_950_000);
    expect(after.money.discount_tiyin - before.money.discount_tiyin).toBe(7_180_000 + 17_950_000);
    expect(after.payme.paid_orders - before.payme.paid_orders).toBe(3);
    expect(after.payme.promo_orders - before.payme.promo_orders).toBe(2);
    expect(after.payme.promo_orders).toBe(after.money.paid_orders);
    // A percentage to one decimal place; there is at least one paid order now, so never the
    // divide-by-nought answer.
    expect(after.payme.share_percent).toBe(
      Math.round((after.payme.promo_orders / after.payme.paid_orders) * 1000) / 10,
    );
    expect(after.payme.share_percent).toBeGreaterThan(0);
  });

  test("a spend at 20:00 UTC on the last day of a month counts in the next month, Tashkent's", async () => {
    // Tashkent is UTC+5 with no summer time, so its month turns over at 19:00 UTC on the last
    // day of the one before. The month is picked three back from today's, to sit inside the
    // twelve-month window whenever this runs; run in September 2026 it is exactly the case of a
    // spend at 2026-05-31T20:00:00Z counting in 2026-06.
    const { adminH, student } = await cast();
    const [year, month] = reportDay(new Date()).split("-").map(Number) as [number, number];
    const first = new Date(Date.UTC(year, month - 1 - 3, 1));
    const monthBefore = new Date(Date.UTC(year, month - 1 - 4, 1));
    const key = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const turnover = first.getTime() - 5 * 3_600_000;
    const lateEvening = new Date(turnover + 3_600_000).toISOString();
    const beforeMidnight = new Date(turnover - 3_600_000).toISOString();

    const before = await stats(adminH);
    const code = await plantCode({ code: "BUNPCMONTH", max_uses: 10, used_count: 2 });
    const owned = await plantCode({ code: "BUNPCMONTHOWN", discount_percent: 50, owner_user_id: student.id });
    await plantRedemption({ promo_code_id: code.id, redeemed_at: lateEvening });
    await plantRedemption({ promo_code_id: code.id, redeemed_at: beforeMidnight });
    // Neither of these is a use: one was given back, the other is a pupil's own code.
    await plantRedemption({ promo_code_id: code.id, redeemed_at: lateEvening, released_at: inDays(0) });
    await plantRedemption({ promo_code_id: owned.id, redeemed_at: lateEvening });
    const after = await stats(adminH);

    const used = (s: any, m: string) => s.monthly.find((r: any) => r.month === m)?.used;
    expect(used(before, key(first))).toBeDefined();
    expect(used(before, key(monthBefore))).toBeDefined();
    expect(used(after, key(first)) - used(before, key(first))).toBe(1);
    expect(used(after, key(monthBefore)) - used(before, key(monthBefore))).toBe(1);
  });
});

describe("the automatic rules", () => {
  afterEach(() => storeRules(RULES_OFF));

  test("reading and changing them is an admin's alone", async () => {
    const { studentH } = await cast();
    expect((await get("/promo-codes/rules", { headers: studentH })).status).toBe(403);
    const res = await call("PUT", "/promo-codes/rules", {
      json: { mock_trial_enabled: true, post_trial_enabled: true, post_trial_percent: 30 },
      headers: studentH,
    });
    expect(res.status).toBe(403);
    const [row] = await db.select().from(promo_settings).where(eq(promo_settings.id, 1));
    expect(row).toMatchObject(RULES_OFF);
  });

  test("a percent of nought, or of more than a hundred, is refused", async () => {
    const headers = await adminHeaders();
    for (const post_trial_percent of [0, 101]) {
      const res = await call("PUT", "/promo-codes/rules", {
        json: { mock_trial_enabled: false, post_trial_enabled: true, post_trial_percent },
        headers,
      });
      expect(res.status).toBe(422);
      expect(issueAt((await res.json()).detail, "body", "post_trial_percent")).toBeDefined();
    }
    const [row] = await db.select().from(promo_settings).where(eq(promo_settings.id, 1));
    expect(row).toMatchObject(RULES_OFF);
  });

  test("a saved rule applies from the very next request", async () => {
    // The offer after the free week is the rule a pupil can see: Off, a pupil whose week has run
    // out is offered nothing; On, the next page load mints the offer at the saved percent. The
    // preview lists are emptied for the length of it, so a tester's standing exemption cannot
    // answer in the rule's place.
    const { admin, adminH, student, studentH } = await cast();
    await db.update(users).set({ trial_redeemed_at: inDays(-8) }).where(eq(users.id, student.id));
    const open = settings.preview_open.splice(0);
    const emails = settings.preview_emails.splice(0);
    try {
      let res = await get("/promo-codes/my-offer", { headers: studentH });
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();

      res = await call("PUT", "/promo-codes/rules", {
        json: { mock_trial_enabled: false, post_trial_enabled: true, post_trial_percent: 35 },
        headers: adminH,
      });
      expect(res.status).toBe(200);
      const saved = await res.json();
      expect(saved).toMatchObject({
        mock_trial_enabled: false,
        post_trial_enabled: true,
        post_trial_percent: 35,
        trial_days: TRIAL_DURATION_DAYS,
        updated_by_user_id: admin.id,
      });
      expect(saved.updated_at).not.toBeNull();

      res = await get("/promo-codes/rules", { headers: adminH });
      expect(await res.json()).toEqual(saved);

      res = await get("/promo-codes/my-offer", { headers: studentH });
      expect(res.status).toBe(200);
      const offer = await res.json();
      expect(offer).toMatchObject({ discount_percent: 35, used_at: null });
      expect(offer.code.startsWith("SAT35-")).toBe(true);
    } finally {
      settings.preview_open.push(...open);
      settings.preview_emails.push(...emails);
    }
  });

  test("with no settings row at all, both rules read as Off at fifty percent", async () => {
    const headers = await adminHeaders();
    await db.delete(promo_settings).where(eq(promo_settings.id, 1));
    invalidatePromoRules();
    const res = await get("/promo-codes/rules", { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mock_trial_enabled: false,
      post_trial_enabled: false,
      post_trial_percent: 50,
      post_trial_code: null,
      post_trial_code_id: null,
      post_trial_price_uzs: 179_500,
      trial_days: TRIAL_DURATION_DAYS,
      entry_trial_enabled: false,
      entry_trial_hours: 24,
      updated_by_user_id: null,
      updated_at: null,
    });
  });
});
