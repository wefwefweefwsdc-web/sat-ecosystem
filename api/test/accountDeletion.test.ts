/**
 * DELETE /users/me — a pupil closing their own account.
 *
 * Half of these cases are about the password and the role guard. The other half are about
 * `promo_codes`, the only table that can refuse to let a user go: `used_by_user_id` has no
 * ON DELETE action, and `created_by_user_id` had none until a migration gave it SET NULL. Each
 * made a pupil undeletable — by themselves *and* by an admin, the latter as an unexplained 500.
 * A code the pupil owns is the third case: an order that spent it pins it against a delete of the
 * code on its own, which is why `deleteAccount.ts` removes the orders first. They are the reason
 * that file exists, so they are pinned here rather than left to be rediscovered the next time
 * somebody tries to close an account that has one.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like } from "drizzle-orm";
import { db, schema, sql } from "../src/db/client";
import {
  PASSWORD,
  authHeaders,
  cleanup,
  createUser,
  del,
  testAdmin,
  tokenFor,
  type DbUser,
} from "./helpers";

const { promo_codes, users } = schema;
const CODE_PREFIX = "DELTEST";

/**
 * Promo codes outlive their spender by design, so the suite has to sweep them up itself — orders
 * first, because an order that carried a code will not let the code go (that is the whole point of
 * the offer cases below, and a failing one would otherwise wedge every run after it).
 */
async function dropPlantedCodes() {
  const planted = db
    .select({ id: promo_codes.id })
    .from(promo_codes)
    .where(like(promo_codes.code, CODE_PREFIX + "%"));
  await db.delete(schema.payment_orders).where(inArray(schema.payment_orders.promo_code_id, planted));
  await db.delete(promo_codes).where(like(promo_codes.code, CODE_PREFIX + "%"));
}

async function plantCode(
  suffix: string,
  creatorId: number,
  extra: Partial<typeof promo_codes.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(promo_codes)
    .values({
      code: CODE_PREFIX + suffix,
      discount_percent: 20,
      is_active: true,
      kind: "discount",
      created_by_user_id: creatorId,
      created_at: now,
      updated_at: now,
      ...extra,
    })
    .returning();
  return row!;
}

const headersFor = async (u: DbUser) => authHeaders(await tokenFor(u));
const stillExists = async (id: number) =>
  (await db.query.users.findFirst({ where: eq(users.id, id) })) !== undefined;

beforeEach(async () => {
  await dropPlantedCodes();
  await cleanup();
});
afterEach(dropPlantedCodes);
afterAll(async () => {
  await dropPlantedCodes();
  await cleanup();
});

describe("a pupil closes their own account", () => {
  test("the row is gone, and the reply carries no body", async () => {
    const pupil = await createUser({ email: "student@test.com", full_name: "Test Student" });
    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await stillExists(pupil.id)).toBe(false);
  });

  test("the subscription goes with it", async () => {
    const pupil = await createUser({ email: "student@test.com" });
    await del("/users/me", { json: { password: PASSWORD }, headers: await headersFor(pupil) });

    const sub = await db.query.subscriptions.findFirst({
      where: eq(schema.subscriptions.user_id, pupil.id),
    });
    expect(sub).toBeUndefined();
  });

  test("the wrong password leaves the account standing", async () => {
    const pupil = await createUser({ email: "student@test.com" });
    const res = await del("/users/me", {
      json: { password: "not-the-password" },
      headers: await headersFor(pupil),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Incorrect password");
    expect(await stillExists(pupil.id)).toBe(true);
  });

  test("an empty password is rejected before it reaches the hash", async () => {
    const pupil = await createUser({ email: "student@test.com" });
    const res = await del("/users/me", { json: { password: "" }, headers: await headersFor(pupil) });

    expect(res.status).toBe(422);
    expect(await stillExists(pupil.id)).toBe(true);
  });

  test("a signed-out caller cannot delete anybody", async () => {
    const res = await del("/users/me", { json: { password: PASSWORD } });
    expect(res.status).toBe(401);
  });
});

describe("staff accounts are not closed from the app", () => {
  test("a teacher is refused, and the message says who to ask", async () => {
    const teacher = await createUser({
      email: "teacher@test.com",
      role: "TEACHER",
      subscription: false,
    });
    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(teacher),
    });

    expect(res.status).toBe(403);
    expect((await res.json()).detail).toContain("administrator");
    expect(await stillExists(teacher.id)).toBe(true);
  });

  test("an admin is refused too, before the password is even checked", async () => {
    const admin = await testAdmin();
    const res = await del("/users/me", {
      json: { password: "not-the-password" },
      headers: await headersFor(admin),
    });

    expect(res.status).toBe(403);
    expect(await stillExists(admin.id)).toBe(true);
  });
});

describe("the promo codes an account spent", () => {
  test("an uncapped code it redeemed does not block the delete", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    await plantCode("UNCAPPED", admin.id, {
      used_count: 1,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });

    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });
    expect(res.status).toBe(204);
    expect(await stillExists(pupil.id)).toBe(false);
  });

  test("and it stays spent, so deleting an account is not a way to mint free codes", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    // `used_count` left at 0, as on a code spent before the column existed: the rewrite below has
    // to hold whatever the uncapped code's unused counter happens to say.
    const code = await plantCode("STAYSPENT", admin.id, {
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });

    await del("/users/me", { json: { password: PASSWORD }, headers: await headersFor(pupil) });

    const after = await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) });
    expect(after).toBeDefined();
    expect(after!.used_by_user_id).toBeNull(); // the pupil's name is gone
    // ...but the spend is not. An uncapped code is guarded by nothing but that name, so it is
    // rewritten into the capped spelling of what it already was: one use, one spent.
    // `checkEligibility()` refuses it as exhausted.
    expect(after!.max_uses).toBe(1);
    expect(after!.used_count).toBe(1);
  });

  test("a capped code keeps its tally and the uses other pupils still have", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    const code = await plantCode("CAPPED", admin.id, {
      max_uses: 5,
      used_count: 2,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });

    await del("/users/me", { json: { password: PASSWORD }, headers: await headersFor(pupil) });

    const after = await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) });
    expect(after!.used_by_user_id).toBeNull();
    expect(after!.max_uses).toBe(5); // untouched
    expect(after!.used_count).toBe(2); // the spend still counted, the other three still available
    expect(after!.is_active).toBe(true); // and not retired over somebody else's deletion
  });

  test("a code the pupil owns goes with them, as it always did", async () => {
    const pupil = await createUser({ email: "student@test.com" });
    // The shape `issueTrialPromo` mints: the pupil is both owner and creator. `owner_user_id`
    // cascades and `created_by_user_id` sets null, so neither can refuse the delete.
    const code = await plantCode("OWNED", pupil.id, { owner_user_id: pupil.id, kind: "trial" });

    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });
    expect(res.status).toBe(204);
    expect(
      await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) }),
    ).toBeUndefined();
  });

  // The half-price offer is the one code a pupil both owns and pays with, so their order points at
  // a row that goes with them — through `payment_orders.promo_code_id`, which has no ON DELETE
  // action. Deleting the owned codes while that order still stands is refused, so these pin the
  // orders-first order of `deleteUserAccount`. Cancelled counts too: a cancel releases the code but
  // the order keeps its pointer.
  for (const status of ["paid", "cancelled"] as const) {
    test(`a ${status} order on the pupil's own offer does not block the delete`, async () => {
      const pupil = await createUser({ email: "student@test.com" });
      const code = await plantCode("OFFER" + status.toUpperCase(), pupil.id, {
        owner_user_id: pupil.id,
        discount_percent: 50,
        ...(status === "paid" ? { used_by_user_id: pupil.id, used_at: new Date().toISOString() } : {}),
      });
      const [order] = await db
        .insert(schema.payment_orders)
        .values({
          user_id: pupil.id,
          plan: "BASIC",
          days: 30,
          amount_tiyin: 100_000,
          discount_tiyin: 100_000,
          status,
          promo_code_id: code.id,
        })
        .returning();

      const res = await del("/users/me", {
        json: { password: PASSWORD },
        headers: await headersFor(pupil),
      });
      expect(res.status).toBe(204);
      expect(await stillExists(pupil.id)).toBe(false);
      expect(
        await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) }),
      ).toBeUndefined();
      expect(
        await db.query.payment_orders.findFirst({ where: eq(schema.payment_orders.id, order!.id) }),
      ).toBeUndefined();
    });
  }

  test("a shared code's ledger keeps the spend, so the pupil's use still counts", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    const code = await plantCode("LEDGER", admin.id, {
      max_uses: 3,
      used_count: 1,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });
    const [order] = await db
      .insert(schema.payment_orders)
      .values({
        user_id: pupil.id,
        plan: "BASIC",
        days: 30,
        amount_tiyin: 200_000,
        discount_tiyin: 40_000,
        status: "paid",
        promo_code_id: code.id,
      })
      .returning();
    const [redemption] = await db
      .insert(schema.promo_redemptions)
      .values({ promo_code_id: code.id, user_id: pupil.id, order_id: order!.id })
      .returning();

    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });
    expect(res.status).toBe(204);

    const row = await db.query.promo_redemptions.findFirst({
      where: eq(schema.promo_redemptions.id, redemption!.id),
    });
    expect(row).toBeDefined(); // the spend is still on the books...
    expect(row!.user_id).toBeNull(); // ...under nobody's name
    expect(row!.order_id).toBeNull();
    expect(row!.released_at).toBeNull(); // and still live, so it is not handed back
    const after = await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) });
    expect(after!.used_count).toBe(1);
  });

  // An unpaid checkout spent its use the moment it was made, and nobody will pay it now. The delete
  // gives that use back exactly as a cancel would, stamping the ledger row so the release is on
  // record — otherwise every pupil who closed their account mid-checkout would leave a code one
  // use more spent than it really is.
  async function pendingCheckout(pupil: DbUser, codeId: number) {
    const [order] = await db
      .insert(schema.payment_orders)
      .values({
        user_id: pupil.id,
        plan: "BASIC",
        days: 30,
        amount_tiyin: 200_000,
        discount_tiyin: 40_000,
        status: "pending",
        promo_code_id: codeId,
      })
      .returning();
    const [redemption] = await db
      .insert(schema.promo_redemptions)
      .values({ promo_code_id: codeId, user_id: pupil.id, order_id: order!.id })
      .returning();
    return redemption!;
  }

  test("a pending checkout on an uncapped code gives the use back", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    const code = await plantCode("PENDUNCAPPED", admin.id, {
      used_count: 1,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });
    const redemption = await pendingCheckout(pupil, code.id);

    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });
    expect(res.status).toBe(204);

    const after = await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) });
    expect(after!.used_by_user_id).toBeNull();
    expect(after!.used_at).toBeNull();
    expect(after!.used_count).toBe(0);
    // Released, so not rewritten into a spent single-use code: the next pupil may still use it.
    expect(after!.max_uses).toBeNull();
    const row = await db.query.promo_redemptions.findFirst({
      where: eq(schema.promo_redemptions.id, redemption.id),
    });
    expect(row!.released_at).not.toBeNull();
  });

  test("a pending checkout on a capped code gives its seat back", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    const code = await plantCode("PENDCAPPED", admin.id, {
      max_uses: 10,
      used_count: 1,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });
    const redemption = await pendingCheckout(pupil, code.id);

    await del("/users/me", { json: { password: PASSWORD }, headers: await headersFor(pupil) });

    const after = await db.query.promo_codes.findFirst({ where: eq(promo_codes.id, code.id) });
    expect(after!.max_uses).toBe(10);
    expect(after!.used_count).toBe(0);
    const row = await db.query.promo_redemptions.findFirst({
      where: eq(schema.promo_redemptions.id, redemption.id),
    });
    expect(row!.released_at).not.toBeNull();
  });

  test("the admin delete route survives one too — it used to answer 500", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: "student@test.com" });
    await plantCode("ADMINPATH", admin.id, {
      used_count: 1,
      used_by_user_id: pupil.id,
      used_at: new Date().toISOString(),
    });

    const res = await del("/users/" + pupil.id, { headers: await headersFor(admin) });
    expect(res.status).toBe(204);
    expect(await stillExists(pupil.id)).toBe(false);
  });
});

// The migration's own suite (manualSales.test.ts) pins what the trigger does with the mark; this
// pins that the route sets it. The contact details a pupil signs up with are nobody's to vouch
// for, so a delete they can run at will must not erase a stranger's name from the sales ledger
// just by claiming that stranger's number.
describe("closing your own account leaves other people's sales alone", () => {
  const SOURCE = `bun-test-deletion-${process.pid}`;
  const sales = () =>
    sql.unsafe("SELECT sheet_row, full_name, user_id FROM manual_sales WHERE source = $1 ORDER BY sheet_row", [
      SOURCE,
    ]);

  afterEach(async () => {
    await sql.unsafe("DELETE FROM manual_sales WHERE source = $1", [SOURCE]);
  });

  test("a sale that only shares the pupil's phone number keeps its name; a linked one is forgotten", async () => {
    const pupil = await createUser({ email: "student@test.com", is_verified: false });
    await db.update(users).set({ phone: "+998 90 000 00 07" }).where(eq(users.id, pupil.id));
    await sql.unsafe(
      `INSERT INTO manual_sales (source, sheet_row, full_name, phone, user_id)
       VALUES ($1, 1, 'Test Stranger', '998900000007', NULL),
              ($1, 2, 'Test Pupil',    NULL,           $2)`,
      [SOURCE, pupil.id],
    );

    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: await headersFor(pupil),
    });
    expect(res.status).toBe(204);

    const [stranger, linked] = await sales();
    expect(stranger).toMatchObject({ full_name: "Test Stranger" });
    expect(linked).toMatchObject({ full_name: null, user_id: null });
  });
});
