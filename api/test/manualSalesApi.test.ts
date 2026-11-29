/**
 * `/orders/manual`: an admin records a sale in the panel - the pupil, the ledger row and the
 * pupil's access in one transaction - and reads the ledger back.
 *
 * Every name, number and address in here is invented. Phones are random `77` numbers so a run
 * never collides with another account's; ledger rows are deleted before the accounts are, because
 * closing an account anonymises the rows that name it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { eq, sql as dsql } from "drizzle-orm";
import { MeResponse, passwordSchema } from "@sat/contracts";
import { db, schema, sql } from "../src/db/client";
import { MIGRATIONS } from "../src/db/migrations";
import { generateTemporaryPassword } from "../src/lib/password";
import { pgErrorOf } from "../src/lib/pgError";
import {
  authHeaders,
  cleanup,
  createUser,
  get,
  login,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type ApiResponse,
  type DbUser,
} from "./helpers";

const NO_STORE = "private, no-store, max-age=0";
/** 22021's answer: text Postgres cannot store. */
const BAD_CHARACTER = { detail: "Matnda yaroqsiz belgi bor: uni o'chirib, qayta kiriting" };
/** Written this way so no NUL byte sits in this file. */
const NUL = String.fromCharCode(0);

let seq = 0;
const mail = (tag: string) => `ms-${tag}-${process.pid}-${++seq}@test.com`;
const marker = (tag: string) => `bun-${tag}-${process.pid}-${++seq}`;

/** A Tashkent calendar day, `offset` days from today. */
const tDate = (offset: number) => new Date(Date.now() + 5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
const dayStart = (d: string) => `${d}T00:00:00+05:00`;
const dayEnd = (d: string) => `${d}T23:59:59+05:00`;
/** A timestamp as the API writes one: UTC, whole seconds without a fraction. */
const isoOf = (s: string) => new Date(s).toISOString().replace(".000Z", "Z");

const rand7 = () => String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
/** Nine digits, as an Uzbek number is dialled at home. `77` so no real operator's range is used. */
const randomPhone = () => `77${rand7()}`;
/** The same nine digits the way an operator types them. */
const spoken = (n: string) => `+998 ${n.slice(0, 2)} ${n.slice(2, 5)}-${n.slice(5, 7)}-${n.slice(7)}`;

const headersFor = async (u: DbUser) => authHeaders(await tokenFor(u));

function newSale(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request_id: crypto.randomUUID(),
    is_new_user: true,
    full_name: "Test Pupil",
    phone: spoken(randomPhone()),
    email: mail("new"),
    region: "Toshkent",
    district: "Chilonzor",
    school_or_center: "Test School 1",
    plan: "premium",
    amount_uzs: 450000,
    payment_method: "cash",
    receipt_or_transaction_id: "Test cheque 0001",
    start_date: tDate(0),
    end_date: tDate(30),
    ...over,
  };
}

function existingSale(userId: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request_id: crypto.randomUUID(),
    is_new_user: false,
    user_id: userId,
    full_name: "Test Pupil",
    plan: "basic",
    amount_uzs: 300000,
    payment_method: "card",
    start_date: tDate(0),
    end_date: tDate(30),
    ...over,
  };
}

async function sell(admin: DbUser, body: Record<string, unknown>): Promise<ApiResponse> {
  return post("/orders/manual", { headers: await headersFor(admin), json: body });
}

async function ledger(admin: DbUser, query: string): Promise<any> {
  const res = await get(`/orders/manual?${query}`, { headers: await headersFor(admin) });
  expect(res.status).toBe(200);
  return res.json();
}

let sheetSeq = 0;
/** A row as the sheet importer writes one, under a source of its own. */
async function sheetRow(cols: Record<string, unknown>): Promise<number> {
  const row: Record<string, unknown> = {
    source: `bun-test-api-${process.pid}-${++sheetSeq}`,
    sheet_row: 1,
    full_name: "Sheet Pupil",
    ...cols,
  };
  const keys = Object.keys(row);
  const [inserted] = await sql.unsafe(
    `INSERT INTO manual_sales (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(row) as never[],
  );
  return inserted!.id as number;
}

async function subscriptionOf(userId: number) {
  const [sub] = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.user_id, userId));
  return sub!;
}

async function userRow(userId: number) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  return user;
}

async function setSubscription(userId: number, set: Partial<typeof schema.subscriptions.$inferInsert>) {
  await db.update(schema.subscriptions).set(set).where(eq(schema.subscriptions.user_id, userId));
}

async function expect422(res: ApiResponse, field: string, type: string, msg?: string, where = "body") {
  expect(res.status).toBe(422);
  const body = await res.json();
  const hit = body.detail.find((d: any) => d.loc[0] === where && d.loc[1] === field);
  expect(hit).toBeDefined();
  expect(hit.type).toBe(type);
  if (msg !== undefined) expect(hit.msg).toBe(msg);
}

afterEach(async () => {
  await sql.unsafe(`
    DELETE FROM manual_sales
     WHERE source LIKE 'bun-test-%'
        OR operator_id IN (SELECT id FROM users WHERE email LIKE '%@test.com')
        OR user_id IN (SELECT id FROM users WHERE email LIKE '%@test.com')`);
  await cleanup();
});

// ---------------------------------------------------------------------------------------------

describe("who may reach /orders/manual", () => {
  const routes: Array<[string, (o: Parameters<typeof post>[1]) => Promise<ApiResponse>]> = [
    ["GET /orders/manual", (o) => get("/orders/manual", o)],
    ["POST /orders/manual", (o) => post("/orders/manual", { ...o, json: {} })],
    ["POST /orders/manual/1/reset-password", (o) => post("/orders/manual/1/reset-password", o)],
  ];

  for (const [name, send] of routes) {
    test(`${name} wants a token`, async () => {
      const res = await send({});
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "Not authenticated" });
    });

    test(`${name} refuses a pupil and a teacher before reading the body`, async () => {
      for (const user of [await testStudent(), await testTeacher()]) {
        const res = await send({ headers: await headersFor(user) });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
      }
    });
  }

  test("the public book-order form beside it still takes no token", async () => {
    const res = await post("/orders/book", { json: {} });
    expect(res.status).toBe(422);
  });
});

describe("a sale the contract refuses", () => {
  test("a missing name", async () => {
    const admin = await testAdmin();
    const body = newSale();
    delete body.full_name;
    await expect422(await sell(admin, body), "full_name", "missing", "Field required");
  });

  test("a new pupil without an email", async () => {
    const admin = await testAdmin();
    await expect422(await sell(admin, newSale({ email: "" })), "email", "missing", "Field required");
  });

  test("a new pupil without a phone", async () => {
    const admin = await testAdmin();
    await expect422(await sell(admin, newSale({ phone: null })), "phone", "missing", "Field required");
  });

  test("a phone number nobody could dial", async () => {
    const admin = await testAdmin();
    await expect422(
      await sell(admin, newSale({ phone: "12345" })),
      "phone",
      "value_error",
      "Value error, Telefon raqami noto'g'ri: 9 ta raqam, 998 bilan 12 ta yoki xalqaro raqam kiriting",
    );
  });

  test("an end before the start", async () => {
    const admin = await testAdmin();
    await expect422(
      await sell(admin, newSale({ start_date: tDate(5), end_date: tDate(4) })),
      "end_date",
      "value_error",
      "Value error, Tugash sanasi boshlanish sanasidan oldin bo'lishi mumkin emas",
    );
  });

  test("a window longer than 1100 days", async () => {
    const admin = await testAdmin();
    await expect422(
      await sell(admin, newSale({ start_date: tDate(0), end_date: tDate(1101) })),
      "end_date",
      "value_error",
      "Value error, Bir sotuv ko'pi bilan 1100 kunga ochiladi",
    );
  });

  test("a payment method off the list", async () => {
    const admin = await testAdmin();
    await expect422(await sell(admin, newSale({ payment_method: "cheque" })), "payment_method", "enum");
  });

  test("no request id", async () => {
    const admin = await testAdmin();
    const body = newSale();
    delete body.request_id;
    await expect422(await sell(admin, body), "request_id", "missing", "Field required");
  });

  test("an email longer than the column", async () => {
    const admin = await testAdmin();
    await expect422(await sell(admin, newSale({ email: `${"a".repeat(250)}@test.com` })), "email", "string_too_long");
  });

  test("a new pupil named by id", async () => {
    const admin = await testAdmin();
    await expect422(
      await sell(admin, newSale({ user_id: 5 })),
      "user_id",
      "value_error",
      "Value error, Yangi o'quvchi uchun user_id yuborilmaydi",
    );
  });

  test("an existing pupil not named", async () => {
    const admin = await testAdmin();
    const body = existingSale(1);
    delete body.user_id;
    await expect422(await sell(admin, body), "user_id", "missing", "Field required");
  });

  test("a pupil id past what the column holds", async () => {
    const admin = await testAdmin();
    await expect422(await sell(admin, existingSale(2_147_483_648)), "user_id", "less_than_equal");
  });

  test("a date in year 0, which the database has no calendar for", async () => {
    const admin = await testAdmin();
    await expect422(
      await sell(admin, newSale({ start_date: "0000-01-01", end_date: "0000-01-05" })),
      "start_date",
      "value_error",
      "Value error, Input should be a valid date, year 0 does not exist",
    );
  });

  test("a date given as a timestamp past year 9999", async () => {
    const admin = await testAdmin();
    // 10000-01-01 in milliseconds: a date `pyDate` accepts as `+010000-01`, and `::date` would not.
    const far = Date.UTC(10000, 0, 1);
    await expect422(
      await sell(admin, newSale({ start_date: far, end_date: far })),
      "start_date",
      "value_error",
      "Value error, Input should be a valid date, year must be 1 to 9999",
    );
  });

  test("a NUL byte in a field is refused, and nothing is written", async () => {
    const admin = await testAdmin();
    const email = mail("nul");
    const res = await sell(admin, newSale({ email, full_name: `Test${NUL}Pupil` }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(BAD_CHARACTER);
    const [row] = await sql.unsafe(`SELECT count(*)::int AS n FROM users WHERE lower(email) = $1`, [email]);
    expect(row?.["n"]).toBe(0);
  });

  test("nothing was written for any of them", async () => {
    const admin = await testAdmin();
    await sell(admin, newSale({ payment_method: "cheque" }));
    const [row] = await sql.unsafe(`SELECT count(*)::int AS n FROM manual_sales WHERE operator_id = $1`, [admin.id]);
    expect(row?.["n"]).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------

describe("a sale to a new pupil", () => {
  test("opens an account, records the sale and grants the plan in one answer", async () => {
    const admin = await testAdmin();
    const nine = randomPhone();
    const email = `Ms-Upper-${process.pid}-${++seq}@test.com`;
    const res = await sell(admin, newSale({ email, phone: spoken(nine) }));

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const body = await res.json();
    expect(body.replayed).toBe(false);

    // The login, shown this once.
    expect(body.credentials.email).toBe(email);
    const password: string = body.credentials.temporary_password;
    expect(passwordSchema.safeParse(password).success).toBe(true);

    // The access, from the sale's first morning to its last evening in Tashkent.
    expect(body.subscription).toEqual({
      plan: "premium",
      status: "active",
      starts_at: isoOf(dayStart(tDate(0))),
      expires_at: isoOf(dayEnd(tDate(30))),
    });

    const sale = body.sale;
    expect(sale.source).toBe("admin_panel");
    expect(sale.is_panel).toBe(true);
    expect(sale.label).toBe(`W-${sale.sheet_row}`);
    expect(sale.operator_id).toBe(admin.id);
    expect(sale.created_account).toBe(true);
    expect(sale.email).toBe(email.toLowerCase());
    expect(sale.phone).toBe(`998${nine}`);
    expect(sale.full_name).toBe("Test Pupil");
    expect(sale.region).toBe("Toshkent");
    expect(sale.district).toBe("Chilonzor");
    expect(sale.school).toBe("Test School 1");
    expect(sale.recorded_by_name).toBe("Test Admin");
    expect(sale.payment_method).toBe("Naqd");
    expect(sale.payment_method_code).toBe("cash");
    expect(sale.plan_name).toBe("Pro");
    expect(sale.plan_code).toBe("premium");
    expect(sale.payment_status).toBe("To'langan");
    expect(sale.amount_uzs).toBe(450000);
    expect(sale.receipt).toBe("Test cheque 0001");
    expect(sale.starts_on).toBe(tDate(0));
    expect(sale.ends_on).toBe(tDate(30));
    expect(sale.recorded_on).toBe(tDate(0));
    expect(sale.registered_on).toBe(tDate(0));
    expect(sale.personal_data_removed).toBe(false);

    const user = (await userRow(sale.user_id))!;
    expect(user.email).toBe(email);
    expect(user.role).toBe("STUDENT");
    expect(user.phone).toBe(`+998${nine}`);
    expect(user.region).toBe("Toshkent");
    expect(user.district).toBe("Chilonzor");
    expect(user.school_or_center).toBe("Test School 1");

    const sub = await subscriptionOf(user.id);
    expect(sub.payment_provider).toBe("manual");
    expect(sub.payment_reference).toBe(`manual_sale:${sale.id}`);

    // And the pupil can sign in with what the operator was shown.
    const signedIn = await login(email, password);
    expect(signedIn.status).toBe(200);
  });

  test("an email already taken, in any case, names the account it belongs to", async () => {
    const admin = await testAdmin();
    const taken = await createUser({ email: mail("dup") });
    const shouted = taken.email.replace(/^ms-dup/, "MS-DUP");
    const res = await sell(admin, newSale({ email: shouted }));

    expect(res.status).toBe(409);
    const { detail } = await res.json();
    expect(detail.code).toBe("EMAIL_TAKEN");
    expect(detail.message).toBe("Bu email bilan akkaunt allaqachon bor: sotuvni mavjud o'quvchiga yozing");
    expect(detail.existing_user_id).toBe(taken.id);
  });

  test("a phone already on another account, however it was written there", async () => {
    const admin = await testAdmin();
    const nine = randomPhone();
    const holder = await createUser({ email: mail("holder") });
    await db.update(schema.users).set({ phone: nine }).where(eq(schema.users.id, holder.id));

    const email = mail("new");
    const res = await sell(admin, newSale({ email, phone: spoken(nine) }));
    expect(res.status).toBe(409);
    const { detail } = await res.json();
    expect(detail.code).toBe("PHONE_TAKEN");
    expect(detail.message).toBe("Bu telefon raqami boshqa akkauntga yozilgan: sotuvni mavjud o'quvchiga yozing");
    expect(detail.existing_user_id).toBe(holder.id);

    // Refused whole: no account, no ledger row.
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
  });

  test("two operators selling to the same new email at once make one account", async () => {
    const admin = await testAdmin();
    const email = mail("race");
    const [a, b] = await Promise.all([
      sell(admin, newSale({ email })),
      sell(admin, newSale({ email: email.replace(/^ms-/, "MS-") })),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect((await loser.json()).detail.code).toBe("EMAIL_TAKEN");
  });
});

// ---------------------------------------------------------------------------------------------

describe("a sale to a pupil who already has an account", () => {
  test("fills in what it was told and never blanks what it was not", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("known"), full_name: "Real Name" });
    await db
      .update(schema.users)
      .set({ region: "Samarqand", district: "Urgut", school_or_center: "Old School" })
      .where(eq(schema.users.id, pupil.id));

    const res = await sell(
      admin,
      existingSale(pupil.id, {
        full_name: "Other Name",
        email: "someone-else@test.com",
        region: "",
        district: null,
        school_or_center: "New School",
      }),
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.credentials).toBeNull();
    expect(body.sale.created_account).toBe(false);
    // The ledger keeps what the operator typed; the account keeps the pupil's own.
    expect(body.sale.full_name).toBe("Other Name");
    expect(body.sale.email).toBe(pupil.email);

    const after = (await userRow(pupil.id))!;
    expect(after.full_name).toBe("Real Name");
    expect(after.email).toBe(pupil.email);
    expect(after.region).toBe("Samarqand");
    expect(after.district).toBe("Urgut");
    expect(after.school_or_center).toBe("New School");
    expect(after.password_hash).toBe(pupil.password_hash);
  });

  test("a pupil with no name on file gets the sale's", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("nameless"), full_name: null });
    const res = await sell(admin, existingSale(pupil.id, { full_name: "Backfilled Name" }));
    expect(res.status).toBe(201);
    expect((await userRow(pupil.id))!.full_name).toBe("Backfilled Name");
  });

  test("a sale without a phone records the one on file", async () => {
    const admin = await testAdmin();
    const nine = randomPhone();
    const pupil = await createUser({ email: mail("phoned") });
    await db.update(schema.users).set({ phone: `+998${nine}` }).where(eq(schema.users.id, pupil.id));
    const bare = await createUser({ email: mail("unphoned") });

    const withPhone = await sell(admin, existingSale(pupil.id));
    expect(withPhone.status).toBe(201);
    expect((await withPhone.json()).sale.phone).toBe(`998${nine}`);

    const without = await sell(admin, existingSale(bare.id));
    expect(without.status).toBe(201);
    expect((await without.json()).sale.phone).toBeNull();
    expect((await userRow(pupil.id))!.phone).toBe(`+998${nine}`);
  });

  test("a new phone is written to the account", async () => {
    const admin = await testAdmin();
    const nine = randomPhone();
    const pupil = await createUser({ email: mail("rephoned") });
    const res = await sell(admin, existingSale(pupil.id, { phone: spoken(nine) }));
    expect(res.status).toBe(201);
    expect((await userRow(pupil.id))!.phone).toBe(`+998${nine}`);
  });

  test("a phone that belongs to somebody else is refused", async () => {
    const admin = await testAdmin();
    const nine = randomPhone();
    const holder = await createUser({ email: mail("holder") });
    await db.update(schema.users).set({ phone: `0${nine}` }).where(eq(schema.users.id, holder.id));
    const pupil = await createUser({ email: mail("known") });

    const res = await sell(admin, existingSale(pupil.id, { phone: spoken(nine) }));
    expect(res.status).toBe(409);
    const { detail } = await res.json();
    expect(detail.code).toBe("PHONE_TAKEN");
    expect(detail.message).toBe("Bu telefon raqami boshqa akkauntga yozilgan");
    expect(detail.existing_user_id).toBe(holder.id);
    expect((await userRow(pupil.id))!.phone).toBeNull();
  });

  test("an unknown pupil, a teacher and a closed account are refused", async () => {
    const admin = await testAdmin();
    const teacher = await testTeacher();
    const closed = await createUser({ email: mail("closed"), is_active: false });

    const missing = await sell(admin, existingSale(2_000_000_000));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "O'quvchi topilmadi" });

    const toTeacher = await sell(admin, existingSale(teacher.id));
    expect(toTeacher.status).toBe(400);
    expect(await toTeacher.json()).toEqual({ detail: "Faqat o'quvchiga sotish mumkin" });

    const toClosed = await sell(admin, existingSale(closed.id));
    expect(toClosed.status).toBe(400);
    expect(await toClosed.json()).toEqual({ detail: "O'quvchining akkaunti faol emas" });
  });
});

// ---------------------------------------------------------------------------------------------

describe("what a sale does to the pupil's access", () => {
  test("a Standard sale on live Pro time is refused", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("pro") });
    const until = dayEnd(tDate(10));
    await setSubscription(pupil.id, { plan: "PREMIUM", status: "ACTIVE", expires_at: until, payment_provider: "payme" });

    const res = await sell(admin, existingSale(pupil.id, { plan: "basic" }));
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toEqual({
      code: "TIER_CONFLICT",
      message: "O'quvchida amaldagi Pro obuna bor: Standard sotuvi uni qisqartirib yuboradi",
      current_expires_at: isoOf(until),
    });
    expect((await subscriptionOf(pupil.id)).plan).toBe("PREMIUM");
  });

  test("a window that starts inside the current one is refused, with the day it could start", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("overlap") });
    const until = dayEnd(tDate(10));
    await setSubscription(pupil.id, { plan: "BASIC", status: "ACTIVE", expires_at: until, payment_provider: "payme" });

    const res = await sell(admin, existingSale(pupil.id, { plan: "basic" }));
    expect(res.status).toBe(409);
    const { detail } = await res.json();
    expect(detail).toEqual({
      code: "OVERLAP",
      message: `Joriy obuna ${tDate(10)} gacha amal qiladi: yangi muddat undan keyin boshlanishi kerak`,
      current_expires_at: isoOf(until),
      suggested_start: tDate(11),
    });

    // Taking the suggestion goes through, and the access matches the ledger.
    const retry = await sell(
      admin,
      existingSale(pupil.id, { plan: "basic", start_date: detail.suggested_start, end_date: tDate(41) }),
    );
    expect(retry.status).toBe(201);
    const body = await retry.json();
    expect(body.subscription).toEqual({
      plan: "basic",
      status: "active",
      starts_at: isoOf(dayStart(tDate(11))),
      expires_at: isoOf(dayEnd(tDate(41))),
    });
    expect(body.sale.starts_on).toBe(tDate(11));
    expect(body.sale.ends_on).toBe(tDate(41));
  });

  test("unlimited access has nothing to gain", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("unlimited") });
    await setSubscription(pupil.id, { plan: "PREMIUM", status: "ACTIVE", expires_at: null, payment_provider: "manual" });

    const res = await sell(admin, existingSale(pupil.id, { plan: "premium" }));
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toEqual({
      code: "ALREADY_UNLIMITED",
      message: "O'quvchining obunasi muddatsiz: bu sotuv hech narsa qo'shmaydi",
    });
  });

  test("a free week is replaced outright, even on the same plan", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("trial") });
    await setSubscription(pupil.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: dayEnd(tDate(5)),
      payment_provider: "trial",
      payment_reference: "trial:1",
    });

    const res = await sell(admin, existingSale(pupil.id, { plan: "basic" }));
    expect(res.status).toBe(201);
    const sub = await subscriptionOf(pupil.id);
    expect(sub.plan).toBe("BASIC");
    expect(sub.payment_provider).toBe("manual");
    expect(isoOf(sub.expires_at!)).toBe(isoOf(dayEnd(tDate(30))));
  });

  test("Pro on live Standard starts now and never shortens what was paid", async () => {
    const admin = await testAdmin();
    const longer = await createUser({ email: mail("long") });
    await setSubscription(longer.id, { plan: "BASIC", status: "ACTIVE", expires_at: dayEnd(tDate(60)), payment_provider: "payme" });
    const shorter = await createUser({ email: mail("short") });
    await setSubscription(shorter.id, { plan: "BASIC", status: "ACTIVE", expires_at: dayEnd(tDate(10)), payment_provider: "payme" });

    const a = await sell(admin, existingSale(longer.id, { plan: "premium" }));
    expect(a.status).toBe(201);
    const aBody = await a.json();
    expect(aBody.subscription.plan).toBe("premium");
    expect(aBody.subscription.expires_at).toBe(isoOf(dayEnd(tDate(60))));
    expect(aBody.sale.ends_on).toBe(tDate(30));

    const b = await sell(admin, existingSale(shorter.id, { plan: "premium" }));
    expect(b.status).toBe(201);
    expect((await b.json()).subscription.expires_at).toBe(isoOf(dayEnd(tDate(30))));
  });

  test("time that has run out is simply replaced", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("lapsed") });
    await setSubscription(pupil.id, { plan: "PREMIUM", status: "ACTIVE", expires_at: dayEnd(tDate(-1)), payment_provider: "payme" });

    const res = await sell(admin, existingSale(pupil.id, { plan: "basic" }));
    expect(res.status).toBe(201);
    expect((await res.json()).subscription.plan).toBe("basic");
  });

  test("the every-deploy trial trim leaves a sold subscription alone", async () => {
    const admin = await testAdmin();
    const res = await sell(admin, newSale({ start_date: tDate(0), end_date: tDate(30) }));
    expect(res.status).toBe(201);
    const sold = (await res.json()).sale.user_id as number;

    // The positive control: a thirty-day free week is cut back, so the statement really ran.
    const trialist = await createUser({ email: mail("trialist") });
    await setSubscription(trialist.id, {
      plan: "BASIC",
      status: "ACTIVE",
      expires_at: dayEnd(tDate(30)),
      payment_provider: "trial",
    });

    const TRIMS = MIGRATIONS.filter((s) => s.includes("UPDATE subscriptions") && s.includes("payment_provider = 'trial'"));
    expect(TRIMS).toHaveLength(1);
    await db.execute(dsql.raw(`${TRIMS[0]} AND s.user_id IN (${sold}, ${trialist.id})`));

    expect(isoOf((await subscriptionOf(sold)).expires_at!)).toBe(isoOf(dayEnd(tDate(30))));
    const trimmed = Date.parse((await subscriptionOf(trialist.id)).expires_at!);
    expect(trimmed).toBeLessThanOrEqual(Date.now() + 7 * 86400e3 + 60e3);
  });
});

// ---------------------------------------------------------------------------------------------

describe("the same sale sent again", () => {
  test("a retry finds the sale it already made", async () => {
    const admin = await testAdmin();
    const body = newSale();
    const first = await sell(admin, body);
    expect(first.status).toBe(201);
    const made = await first.json();

    const again = await sell(admin, body);
    expect(again.status).toBe(200);
    expect(again.headers.get("cache-control")).toBe(NO_STORE);
    const replay = await again.json();
    expect(replay.replayed).toBe(true);
    expect(replay.credentials).toBeNull();
    expect(replay.sale.id).toBe(made.sale.id);
    expect(replay.subscription).toEqual(made.subscription);

    expect(await db.select().from(schema.users).where(eq(schema.users.email, body.email as string))).toHaveLength(1);
    const [row] = await sql.unsafe(`SELECT count(*)::int AS n FROM manual_sales WHERE request_id = $1::uuid`, [
      body.request_id as string,
    ]);
    expect(row?.["n"]).toBe(1);
  });

  test("five at once make one sale and one account", async () => {
    const admin = await testAdmin();
    const body = newSale();
    const answers = await Promise.all(Array.from({ length: 5 }, () => sell(admin, body)));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);

    const bodies = await Promise.all(answers.map((r) => r.json()));
    expect(bodies.filter((b) => b.credentials !== null)).toHaveLength(1);
    expect(new Set(bodies.map((b) => b.sale.id)).size).toBe(1);
    expect(await db.select().from(schema.users).where(eq(schema.users.email, body.email as string))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------

describe("the ledger", () => {
  test("answers no-store, and refuses a sort, a method or a date it does not know", async () => {
    const admin = await testAdmin();
    const h = await headersFor(admin);

    const ok = await get("/orders/manual", { headers: h });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe(NO_STORE);

    await expect422(
      await get("/orders/manual?sort=phone", { headers: h }),
      "sort",
      "string_pattern_mismatch",
      "String should match pattern '^(recorded_on|starts_on|ends_on|amount_uzs|full_name|created_at)$'",
      "query",
    );
    await expect422(
      await get("/orders/manual?payment_method=cheque", { headers: h }),
      "payment_method",
      "string_pattern_mismatch",
      "String should match pattern '^(cash|card|bank|payme|other)$'",
      "query",
    );
    await expect422(
      await get("/orders/manual?date_from=2026-02-30", { headers: h }),
      "date_from",
      "date_parsing",
      "Input should be a valid date in the format YYYY-MM-DD",
      "query",
    );
  });

  test("refuses, rather than fails on, a number or a date the columns cannot hold", async () => {
    const admin = await testAdmin();
    const h = await headersFor(admin);

    for (const field of ["operator_id", "user_id", "amount_min", "amount_max"]) {
      await expect422(
        await get(`/orders/manual?${field}=2147483648`, { headers: h }),
        field,
        "less_than_equal",
        "Input should be less than or equal to 2147483647",
        "query",
      );
      expect((await get(`/orders/manual?${field}=2147483647`, { headers: h })).status).toBe(200);
    }
    // `page` too: unbounded, a page far enough out made an OFFSET postgres-js writes as `2.5e+21`.
    await expect422(
      await get("/orders/manual?page=2147483648", { headers: h }),
      "page",
      "less_than_equal",
      "Input should be less than or equal to 2147483647",
      "query",
    );
    const last = await get("/orders/manual?page=2147483647", { headers: h });
    expect(last.status).toBe(200);
    expect((await last.json()).items).toEqual([]);
    await expect422(
      await get("/orders/manual?date_to=0000-01-01", { headers: h }),
      "date_to",
      "date_parsing",
      "Input should be a valid date in the format YYYY-MM-DD",
      "query",
    );
  });

  test("a NUL byte in a search or a filter is refused, not a failure", async () => {
    const admin = await testAdmin();
    const h = await headersFor(admin);
    for (const q of ["search=a%00b", "region=%00", "school=x%00"]) {
      const res = await get(`/orders/manual?${q}`, { headers: h });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(BAD_CHARACTER);
    }
  });

  test("the sheet's own words file under the same method and plan as a panel sale", async () => {
    const admin = await testAdmin();
    const region = marker("reg");
    await sheetRow({ region, payment_method: "Naqd pul", plan_name: "Pro", amount_uzs: 100000 });
    await sheetRow({ region, payment_method: "Kartaga o'tkazma", plan_name: "Standart", amount_uzs: 200000 });
    await sheetRow({ region, payment_method: "Click", plan_name: "Premium", amount_uzs: 300000 });
    expect((await sell(admin, newSale({ region, payment_method: "cash" }))).status).toBe(201);

    const count = async (q: string) => (await ledger(admin, `region=${region}&${q}`)).total;
    expect(await count("payment_method=cash")).toBe(2);
    expect(await count("payment_method=card")).toBe(1);
    expect(await count("payment_method=other")).toBe(1);
    expect(await count("payment_method=bank")).toBe(0);
    expect(await count("plan=premium")).toBe(3);
    expect(await count("plan=basic")).toBe(1);
    expect(await count("source=admin_panel")).toBe(1);
    expect(await count("source=sheet")).toBe(3);

    const all = await ledger(admin, `region=${region}`);
    expect(all.total).toBe(4);
    expect(all.totals).toEqual({ amount_uzs: 1050000, admin_panel_uzs: 450000, sheet_uzs: 600000 });
  });

  test("Russian and Uzbek Cyrillic words file where they belong, 'нал' inside a word included", async () => {
    const admin = await testAdmin();
    const region = marker("cyr");
    await sheetRow({ region, payment_method: "Терминал" });
    await sheetRow({ region, payment_method: "Безналичный расчёт" });
    await sheetRow({ region, payment_method: "Наличные" });
    await sheetRow({ region, payment_method: "Нақд" });
    await sheetRow({ region, payment_method: "Банк" });
    await sheetRow({ region, payment_method: "Перечисление", plan_name: "Премиум" });

    const count = async (q: string) => (await ledger(admin, `region=${region}&${q}`)).total;
    expect(await count("payment_method=cash")).toBe(2);
    expect(await count("payment_method=card")).toBe(1);
    expect(await count("payment_method=bank")).toBe(3);
    expect(await count("payment_method=other")).toBe(0);
    expect(await count("plan=premium")).toBe(1);

    const codes = (await ledger(admin, `region=${region}&sort=created_at&order=asc`)).items.map(
      (r: any) => r.payment_method_code,
    );
    expect(codes).toEqual(["card", "bank", "cash", "cash", "bank", "bank"]);
  });

  test("cashless words file under bank, though each one holds a cash word", async () => {
    const admin = await testAdmin();
    const region = marker("cashless");
    for (const method of ["б/нал", "Без нал", "Naqd pulsiz", "Нақд пулсиз", "Б/Н", "Naqd pul", "Plastik"]) {
      await sheetRow({ region, payment_method: method });
    }

    const count = async (q: string) => (await ledger(admin, `region=${region}&${q}`)).total;
    expect(await count("payment_method=bank")).toBe(5);
    expect(await count("payment_method=cash")).toBe(1);
    expect(await count("payment_method=card")).toBe(1);
    expect(await count("payment_method=other")).toBe(0);

    const codes = (await ledger(admin, `region=${region}&sort=created_at&order=asc`)).items.map(
      (r: any) => r.payment_method_code,
    );
    expect(codes).toEqual(["bank", "bank", "bank", "bank", "bank", "cash", "card"]);
  });

  test("a date range reads the chosen date", async () => {
    const admin = await testAdmin();
    const region = marker("dates");
    const january = await sheetRow({ region, starts_on: "2025-01-10", ends_on: "2025-02-10", recorded_on: "2024-12-01" });
    const march = await sheetRow({ region, starts_on: "2025-03-05", ends_on: "2025-04-05", recorded_on: "2025-03-01" });

    const ids = async (q: string) => (await ledger(admin, `region=${region}&${q}`)).items.map((r: any) => r.id);
    expect(await ids("date_field=starts_on&date_from=2025-01-01&date_to=2025-01-31")).toEqual([january]);
    expect(await ids("date_field=ends_on&date_from=2025-04-01")).toEqual([march]);
    expect(await ids("date_from=2024-12-01&date_to=2024-12-01")).toEqual([january]);
  });

  test("search finds a name, a phone by its digits and a row by its label", async () => {
    const admin = await testAdmin();
    const region = marker("search");
    const name = marker("Zarina");
    const named = await sheetRow({ region, full_name: `Zarina ${name}`, sheet_row: 4242 });
    const nine = randomPhone();
    const res = await sell(admin, newSale({ region, phone: spoken(nine) }));
    const sale = (await res.json()).sale;

    const ids = async (term: string) =>
      (await ledger(admin, `region=${region}&search=${encodeURIComponent(term)}`)).items.map((r: any) => r.id);
    expect(await ids(name)).toEqual([named]);
    expect(await ids(`${nine.slice(2, 5)}-${nine.slice(5, 7)}-${nine.slice(7)}`)).toEqual([sale.id]);
    expect(await ids(sale.label)).toEqual([sale.id]);
    expect(await ids(sale.label.replace("-", "").toLowerCase())).toEqual([sale.id]);
    expect(await ids("4242")).toContain(named);
    expect(await ids("Test cheque")).toEqual([sale.id]);
    // A wildcard is a character, not a wildcard.
    expect(await ids("%")).toEqual([]);
    expect(await ids("_")).toEqual([]);
  });

  test("pages through the rows with the totals of all of them", async () => {
    const admin = await testAdmin();
    const region = marker("pages");
    const small = await sheetRow({ region, amount_uzs: 1000 });
    const middle = await sheetRow({ region, amount_uzs: 2000 });
    const large = await sheetRow({ region, amount_uzs: 3000 });

    const first = await ledger(admin, `region=${region}&sort=amount_uzs&order=asc&page_size=2`);
    expect(first.items.map((r: any) => r.id)).toEqual([small, middle]);
    expect(first).toMatchObject({ total: 3, page: 1, page_size: 2, total_pages: 2 });
    expect(first.totals.amount_uzs).toBe(6000);

    const second = await ledger(admin, `region=${region}&sort=amount_uzs&order=asc&page_size=2&page=2`);
    expect(second.items.map((r: any) => r.id)).toEqual([large]);
  });

  test("a row whose person closed their account says so", async () => {
    const admin = await testAdmin();
    const region = marker("gone");
    await sheetRow({ region, full_name: null, personal_data_removed_at: new Date().toISOString() });

    const [row] = (await ledger(admin, `region=${region}`)).items;
    expect(row.personal_data_removed).toBe(true);
    expect(row.full_name).toBeNull();
    expect(row.is_panel).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------

describe("making a new temporary password", () => {
  test("works until the pupil first signs in", async () => {
    const admin = await testAdmin();
    const made = await (await sell(admin, newSale())).json();
    const h = await headersFor(admin);

    const res = await post(`/orders/manual/${made.sale.id}/reset-password`, { headers: h });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    const fresh = await res.json();
    expect(fresh.email).toBe(made.credentials.email);
    expect(fresh.temporary_password).not.toBe(made.credentials.temporary_password);
    expect(passwordSchema.safeParse(fresh.temporary_password).success).toBe(true);

    expect((await login(fresh.email, made.credentials.temporary_password)).status).toBe(401);
    expect((await login(fresh.email, fresh.temporary_password)).status).toBe(200);

    const late = await post(`/orders/manual/${made.sale.id}/reset-password`, { headers: h });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ detail: "O'quvchi allaqachon tizimga kirgan" });
  });

  test("is not for a sale that did not open the account", async () => {
    const admin = await testAdmin();
    const pupil = await createUser({ email: mail("known") });
    const made = await (await sell(admin, existingSale(pupil.id))).json();

    const res = await post(`/orders/manual/${made.sale.id}/reset-password`, { headers: await headersFor(admin) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ detail: "Bu sotuv yangi akkaunt ochmagan: parolni o'quvchi o'zi tiklaydi" });
  });

  test("is not for an account that has since been closed, and the ledger forgets the person", async () => {
    const admin = await testAdmin();
    const region = marker("closed");
    const made = await (await sell(admin, newSale({ region }))).json();
    await db.delete(schema.users).where(eq(schema.users.id, made.sale.user_id));

    const res = await post(`/orders/manual/${made.sale.id}/reset-password`, { headers: await headersFor(admin) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ detail: "O'quvchining akkaunti o'chirilgan" });

    const [row] = (await ledger(admin, `region=${region}`)).items;
    expect(row.id).toBe(made.sale.id);
    expect(row.personal_data_removed).toBe(true);
    expect(row.user_id).toBeNull();
    expect(row.full_name).toBeNull();
    expect(row.email).toBeNull();
    expect(row.phone).toBeNull();
    expect(row.receipt).toBeNull();
    // What the sale was, and who recorded it, stay.
    expect(row.operator_id).toBe(admin.id);
    expect(row.amount_uzs).toBe(450000);
    expect(row.region).toBe(region);
  });

  test("an unknown sale, an id past int4, a sheet row and an id that is not a number", async () => {
    const admin = await testAdmin();
    const h = await headersFor(admin);
    const sheet = await sheetRow({ region: marker("sheet") });

    // None of these can be a sale, and past int4 none reaches the database: there the WHERE would
    // refuse 99999999999 (22003), and postgres-js would write 10^21 as `1e+21` (22P02). Strings,
    // because `${1e21}` is itself "1e+21" - not an integer at all, so a 422.
    const ids = ["2000000000", "99999999999", "1000000000000000000000", "-1000000000000000000000", "-1", "0"];
    for (const id of [...ids, String(sheet)]) {
      const res = await post(`/orders/manual/${id}/reset-password`, { headers: h });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ detail: "Sotuv topilmadi" });
    }

    const bad = await post("/orders/manual/abc/reset-password", { headers: h });
    await expect422(
      bad,
      "sale_id",
      "int_parsing",
      "Input should be a valid integer, unable to parse string as an integer",
      "path",
    );
  });
});

// ---------------------------------------------------------------------------------------------

describe("the pupil's own profile", () => {
  test("/users/me carries where they live and study; /auth/me keeps its shape", async () => {
    const admin = await testAdmin();
    const made = await (await sell(admin, newSale())).json();
    const pupil = (await userRow(made.sale.user_id))!;
    const h = await headersFor(pupil);

    const me = await (await get("/users/me", { headers: h })).json();
    expect(me.region).toBe("Toshkent");
    expect(me.district).toBe("Chilonzor");
    expect(me.school_or_center).toBe("Test School 1");

    const authMe = await (await get("/auth/me", { headers: h })).json();
    expect(Object.keys(authMe).sort()).toEqual(Object.keys(MeResponse.shape).sort());
  });
});

// ---------------------------------------------------------------------------------------------

describe("pgErrorOf", () => {
  test("reads a driver error directly", () => {
    expect(pgErrorOf({ code: "23505", constraint_name: "ix_users_email" })).toEqual({
      code: "23505",
      constraint: "ix_users_email",
    });
  });

  test("reads one Drizzle wrapped in its cause", () => {
    const wrapped = new Error("Failed query: ...", { cause: { code: "40P01" } });
    expect(pgErrorOf(wrapped)).toEqual({ code: "40P01", constraint: null });
  });

  test("is null for anything that is not a SQLSTATE", () => {
    expect(pgErrorOf({ code: "ECONNREFUSED" })).toBeNull();
    expect(pgErrorOf(new Error("plain"))).toBeNull();
    expect(pgErrorOf(null)).toBeNull();
    expect(pgErrorOf(undefined)).toBeNull();
  });
});

describe("generateTemporaryPassword", () => {
  test("twelve unambiguous characters that pass the password rules, every time", () => {
    for (let i = 0; i < 1000; i++) {
      const password = generateTemporaryPassword();
      expect(password).toHaveLength(12);
      expect(password).not.toMatch(/[Il1O0]/);
      expect(passwordSchema.safeParse(password).success).toBe(true);
    }
  });
});
