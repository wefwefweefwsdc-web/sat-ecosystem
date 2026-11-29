/**
 * /api/v1/crm - the CRM: who may use it, who sees whose money, the balance a top-up and a
 * purchase make, the access a purchase opens, prices that move the website's, and the import of
 * the old kassa journal.
 *
 * The suite shares the development database, so it never wipes a table: every pupil it makes has
 * RUN in the name, every product too, and it purges exactly those (and what this run imported).
 * The website's two prices are put back to what they were, whatever happens.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, schema, sql } from "../src/db/client";
import { invalidateTierPrices } from "../src/lib/tierPrices";
import {
  authHeaders,
  cleanup,
  createFullSat,
  createUser,
  del,
  get,
  login,
  patch,
  post,
  tokenFor,
  type ApiResponse,
} from "./helpers";

type Who = "managerA" | "managerB" | "head" | "cashier" | "admin" | "teacher" | "student";

const RUN = `c${process.pid}${Date.now()}`;
let seq = 0;
const mail = (tag: string) => `crm-${tag}-${process.pid}-${++seq}@test.com`;
const name = (tag: string) => `${tag} ${RUN}`;
/** A fresh Uzbek mobile number, as normalizePhone stores it. */
const phone = () => `99893${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const DAY = 86_400_000;

const H = {} as Record<Who, Record<string, string>>;
const ID = {} as Record<Who, number>;
let prices = { basic: 0, premium: 0 };
let standardId = 0;
let proId = 0;
let importedKassaIds: number[] = [];
const kassaIds: number[] = [];

const newStudent = async (who: Who, over: Record<string, unknown> = {}) => {
  const res = await post("/crm/students", {
    json: { request_id: crypto.randomUUID(), full_name: name("Pupil"), phone: phone(), ...over },
    headers: H[who],
  });
  if (res.status !== 201) throw new Error(`student ${res.status} ${await res.text()}`);
  return (await res.json()).student as { id: number; manager_id: number | null; phone: string };
};
const topup = (who: Who, id: number, over: Record<string, unknown> = {}) =>
  post(`/crm/students/${id}/topups`, {
    json: { request_id: crypto.randomUUID(), amount_uzs: 100_000, method: "cash", ...over },
    headers: H[who],
  });
const buy = (who: Who, id: number, over: Record<string, unknown> = {}) =>
  post(`/crm/students/${id}/purchases`, { json: { request_id: crypto.randomUUID(), ...over }, headers: H[who] });
const profile = async (who: Who, id: number) => (await get(`/crm/students/${id}`, { headers: H[who] })).json();
const subOf = async (userId: number) =>
  (
    await sql<{ plan: string; status: string; expires_at: string | null; payment_provider: string | null; payment_reference: string | null }[]>`
      SELECT plan::text, status::text, expires_at, payment_provider, payment_reference FROM subscriptions WHERE user_id = ${userId}`
  )[0];
const detailOf = async (res: ApiResponse) => (await res.json()).detail;

async function purge() {
  const students = sql`SELECT id FROM crm_students WHERE full_name LIKE ${`%${RUN}%`}`;
  await sql`DELETE FROM crm_ledger WHERE student_id IN (${students})`;
  await sql`DELETE FROM crm_trials WHERE student_id IN (${students})`;
  await sql`DELETE FROM crm_students WHERE full_name LIKE ${`%${RUN}%`}`;
  await sql`DELETE FROM crm_products WHERE name LIKE ${`%${RUN}%`}`;
}

beforeAll(async () => {
  await cleanup();
  const made = await Promise.all([
    createUser({ email: mail("ma"), full_name: name("Manager A"), role: "MANAGER", subscription: false }),
    createUser({ email: mail("mb"), full_name: name("Manager B"), role: "MANAGER", subscription: false }),
    createUser({ email: mail("head"), full_name: name("Head"), role: "HEAD_MANAGER", subscription: false }),
    createUser({ email: mail("cashier"), full_name: name("Cashier"), role: "CASHIER", subscription: false }),
    createUser({ email: mail("admin"), full_name: name("Admin"), role: "ADMIN", subscription: false }),
    createUser({ email: mail("teacher"), role: "TEACHER", subscription: false }),
    createUser({ email: mail("student") }),
  ]);
  const order: Who[] = ["managerA", "managerB", "head", "cashier", "admin", "teacher", "student"];
  for (const [i, who] of order.entries()) {
    H[who] = authHeaders(await tokenFor(made[i]!));
    ID[who] = made[i]!.id;
  }

  const tiers = await sql<{ id: number; tier: string; price: string }[]>`
    SELECT id, tier, price_uzs::text AS price FROM crm_products WHERE tier IS NOT NULL`;
  for (const t of tiers) {
    if (t.tier === "basic") (standardId = t.id), (prices.basic = Number(t.price));
    if (t.tier === "premium") (proId = t.id), (prices.premium = Number(t.price));
  }
  if (!standardId || !proId) throw new Error("the two tier products are not seeded: run migrate.ts");
});

afterAll(async () => {
  await sql`UPDATE crm_products SET price_uzs = ${prices.basic} WHERE tier = 'basic'`;
  await sql`UPDATE crm_products SET price_uzs = ${prices.premium} WHERE tier = 'premium'`;
  invalidateTierPrices();
  if (importedKassaIds.length) {
    const ids = importedKassaIds;
    const touched = await sql<{ student_id: number }[]>`
      SELECT DISTINCT student_id FROM crm_ledger WHERE legacy_kassa_id IN ${sql(ids)}`;
    await sql`DELETE FROM crm_ledger WHERE legacy_kassa_id IN ${sql(ids)}`;
    const studentIds = touched.map((t) => t.student_id);
    if (studentIds.length) {
      await sql`DELETE FROM crm_students WHERE id IN ${sql(studentIds)} AND source = 'kassa'
                  AND NOT EXISTS (SELECT 1 FROM crm_ledger l WHERE l.student_id = crm_students.id)
                  AND NOT EXISTS (SELECT 1 FROM crm_trials t WHERE t.student_id = crm_students.id)`;
    }
  }
  if (kassaIds.length) await sql`DELETE FROM kassa_payments WHERE id IN ${sql(kassaIds)}`;
  await purge();
  await cleanup();
});

describe("who gets in", () => {
  test("the four CRM roles open the dashboard; a teacher, a pupil and nobody do not", async () => {
    for (const who of ["managerA", "head", "cashier", "admin"] as Who[]) {
      expect((await get("/crm/dashboard", { headers: H[who] })).status).toBe(200);
    }
    expect((await get("/crm/dashboard", { headers: H.teacher })).status).toBe(403);
    expect((await get("/crm/dashboard", { headers: H.student })).status).toBe(403);
    expect((await get("/crm/dashboard")).status).toBe(401);
  });

  test("a manager's dashboard is scoped to them; the head manager's is everyone's", async () => {
    expect((await (await get("/crm/dashboard", { headers: H.managerA })).json()).scope).toBe("mine");
    expect((await (await get("/crm/dashboard", { headers: H.head })).json()).scope).toBe("all");
  });

  test("responses are never cached", async () => {
    const res = await get("/crm/students", { headers: H.managerA });
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
});

describe("pupils", () => {
  test("a manager's new pupil is theirs; a cashier's is nobody's", async () => {
    const a = await newStudent("managerA");
    expect(a.manager_id).toBe(ID.managerA);
    const c = await newStudent("cashier");
    expect(c.manager_id).toBeNull();
  });

  test("a retried save is the same pupil", async () => {
    const json = { request_id: crypto.randomUUID(), full_name: name("Retry"), phone: phone() };
    const first = await post("/crm/students", { json, headers: H.managerA });
    const again = await post("/crm/students", { json, headers: H.managerA });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const [x, y] = [await first.json(), await again.json()];
    expect(y.replayed).toBe(true);
    expect(y.student.id).toBe(x.student.id);
  });

  test("a phone already entered is a 409 that names the pupil who has it", async () => {
    const a = await newStudent("managerA");
    const res = await post("/crm/students", {
      json: { request_id: crypto.randomUUID(), full_name: name("Dup"), phone: `+${a.phone.slice(0, 3)} ${a.phone.slice(3)}` },
      headers: H.managerB,
    });
    expect(res.status).toBe(409);
    const d = await detailOf(res);
    expect(d.code).toBe("PHONE_TAKEN");
    expect(d.existing_student_id).toBe(a.id);
  });

  test("a manager cannot give a new pupil to someone else; the head manager can", async () => {
    const json = { request_id: crypto.randomUUID(), full_name: name("Given"), manager_id: ID.managerB };
    expect((await post("/crm/students", { json, headers: H.managerA })).status).toBe(403);
    const ok = await post("/crm/students", { json: { ...json, request_id: crypto.randomUUID() }, headers: H.head });
    expect(ok.status).toBe(201);
    expect((await ok.json()).student.manager_id).toBe(ID.managerB);
  });

  test("a bad phone is a 422", async () => {
    const res = await post("/crm/students", {
      json: { request_id: crypto.randomUUID(), full_name: name("Bad"), phone: "12" },
      headers: H.managerA,
    });
    expect(res.status).toBe(422);
  });

  test("another manager sees the pupil but not the money, and cannot touch either", async () => {
    const a = await newStudent("managerA");
    expect((await topup("managerA", a.id, { amount_uzs: 250_000 })).status).toBe(201);
    const list = await (await get(`/crm/students?search=${encodeURIComponent(a.phone.slice(-7))}`, { headers: H.managerB })).json();
    const seen = list.items.find((s: { id: number }) => s.id === a.id);
    expect(seen).toBeTruthy();
    expect(seen.money_visible).toBe(false);
    expect(seen.balance_uzs).toBe(0);
    const theirs = await profile("managerB", a.id);
    expect(theirs.ledger).toEqual([]);
    expect((await topup("managerB", a.id)).status).toBe(403);
    expect((await patch(`/crm/students/${a.id}`, { json: { note: "x" }, headers: H.managerB })).status).toBe(403);
    const mine = await profile("managerA", a.id);
    expect(mine.student.balance_uzs).toBe(250_000);
    expect((await profile("head", a.id)).student.money_visible).toBe(true);
  });

  test("an unassigned pupil becomes the manager's who takes money for them", async () => {
    const c = await newStudent("cashier");
    expect((await topup("managerB", c.id)).status).toBe(201);
    expect((await profile("head", c.id)).student.manager_id).toBe(ID.managerB);
  });

  test("a manager may take an unassigned pupil but not another manager's", async () => {
    const c = await newStudent("cashier");
    const took = await patch(`/crm/students/${c.id}`, { json: { manager_id: ID.managerA }, headers: H.managerA });
    expect(took.status).toBe(200);
    expect((await took.json()).manager_id).toBe(ID.managerA);
    const steal = await patch(`/crm/students/${c.id}`, { json: { manager_id: ID.managerB }, headers: H.managerA });
    expect(steal.status).toBe(403);
    const moved = await patch(`/crm/students/${c.id}`, { json: { manager_id: ID.managerB }, headers: H.head });
    expect((await moved.json()).manager_id).toBe(ID.managerB);
  });

  test("bulk reassignment is for the head manager and the cashier", async () => {
    const [x, y] = [await newStudent("managerA"), await newStudent("managerA")];
    const json = { student_ids: [x.id, y.id], manager_id: ID.managerB };
    expect((await post("/crm/managers/assign", { json, headers: H.managerA })).status).toBe(403);
    const res = await post("/crm/managers/assign", { json, headers: H.cashier });
    expect((await res.json()).updated).toBe(2);
    const off = await post("/crm/managers/assign", { json: { ...json, manager_id: ID.teacher }, headers: H.head });
    expect(off.status).toBe(400);
  });

  test("a pupil with money on them is not deleted; an empty one is, by an admin only", async () => {
    const a = await newStudent("managerA");
    await topup("managerA", a.id);
    expect((await del(`/crm/students/${a.id}`, { headers: H.head })).status).toBe(403);
    expect((await del(`/crm/students/${a.id}`, { headers: H.admin })).status).toBe(409);
    const empty = await newStudent("managerA");
    expect((await del(`/crm/students/${empty.id}`, { headers: H.admin })).status).toBe(204);
    expect((await get(`/crm/students/${empty.id}`, { headers: H.admin })).status).toBe(404);
  });
});

describe("money", () => {
  test("a top-up is income, retried once is still one row", async () => {
    const a = await newStudent("managerA");
    const json = { request_id: crypto.randomUUID(), amount_uzs: 300_000, method: "card" };
    const first = await post(`/crm/students/${a.id}/topups`, { json, headers: H.managerA });
    const again = await post(`/crm/students/${a.id}/topups`, { json, headers: H.managerA });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const r = await again.json();
    expect(r.replayed).toBe(true);
    expect(r.balance_uzs).toBe(300_000);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].is_income).toBe(true);
    expect(r.entries[0].manager_id).toBe(ID.managerA);
  });

  test("a bonus is the head manager's, spendable, and not income", async () => {
    const a = await newStudent("managerA");
    expect((await topup("managerA", a.id, { bonus: true })).status).toBe(403);
    const res = await topup("head", a.id, { bonus: true, amount_uzs: 50_000 });
    expect(res.status).toBe(201);
    const r = await res.json();
    expect(r.entries[0].is_income).toBe(false);
    expect(r.balance_uzs).toBe(50_000);
  });

  test("zero, fractions and a method that is not money are 422", async () => {
    const a = await newStudent("managerA");
    expect((await topup("managerA", a.id, { amount_uzs: 0 })).status).toBe(422);
    expect((await topup("managerA", a.id, { amount_uzs: 10.5 })).status).toBe(422);
    expect((await topup("managerA", a.id, { method: "balance" })).status).toBe(422);
  });

  test("a product that opens the website needs a linked account", async () => {
    const a = await newStudent("managerA");
    const res = await buy("managerA", a.id, { product_id: standardId, pay_method: "cash" });
    expect(res.status).toBe(400);
    expect(await sql`SELECT 1 FROM crm_ledger WHERE student_id = ${a.id}`).toHaveLength(0);
  });

  test("a group product sells off the balance and hands back the Telegram link", async () => {
    const made = await post("/crm/products", {
      json: { name: name("Group"), channel: "offline", price_uzs: 200_000, teacher_name: "Ustoz", telegram_link: "https://t.me/+abc" },
      headers: H.head,
    });
    expect(made.status).toBe(201);
    const product = await made.json();
    expect(product.tier).toBeNull();
    const a = await newStudent("managerA");
    await topup("managerA", a.id, { amount_uzs: 150_000 });
    const short = await buy("managerA", a.id, { product_id: product.id });
    expect(short.status).toBe(400);
    expect(await detailOf(short)).toContain("50 000");
    const paid = await buy("managerA", a.id, { product_id: product.id, pay_method: "cash" });
    expect(paid.status).toBe(201);
    const r = await paid.json();
    expect(r.entries.map((e: { kind: string; amount_uzs: number }) => [e.kind, e.amount_uzs])).toEqual([
      ["topup", 50_000],
      ["purchase", 200_000],
    ]);
    expect(r.balance_uzs).toBe(0);
    expect(r.telegram_link).toBe("https://t.me/+abc");
    expect(r.access).toBeNull();
  });

  test("a manager cannot change the price at the till; the head manager can", async () => {
    const a = await newStudent("managerA");
    const made = await post("/crm/products", { json: { name: name("Book"), channel: "books", price_uzs: 90_000 }, headers: H.head });
    const product = await made.json();
    await topup("managerA", a.id, { amount_uzs: 90_000 });
    expect((await buy("managerA", a.id, { product_id: product.id, price_uzs: 1_000 })).status).toBe(403);
    const cut = await buy("head", a.id, { product_id: product.id, price_uzs: 60_000 });
    expect(cut.status).toBe(201);
    const row = (await cut.json()).entries[0];
    expect(row.amount_uzs).toBe(60_000);
    expect(row.list_price_uzs).toBe(90_000);
  });

  test("an inactive product is not sold", async () => {
    const made = await post("/crm/products", {
      json: { name: name("Off"), price_uzs: 10_000, is_active: false },
      headers: H.head,
    });
    const a = await newStudent("managerA");
    const res = await buy("managerA", a.id, { product_id: (await made.json()).id, pay_method: "cash" });
    expect(res.status).toBe(400);
  });
});

describe("access", () => {
  let pupil = 0;
  let userId = 0;

  test("a new account is made from the pupil, with its login shown once", async () => {
    const a = await newStudent("managerA", { full_name: name("Learner") });
    pupil = a.id;
    const email = mail("learner");
    const res = await post(`/crm/students/${a.id}/account`, { json: { mode: "create", email }, headers: H.managerA });
    expect(res.status).toBe(200);
    const r = await res.json();
    expect(r.credentials.email).toBe(email);
    expect(r.credentials.temporary_password.length).toBeGreaterThan(6);
    expect(r.account.phone).toBe(`+${a.phone}`);
    userId = r.account.user_id;
    expect((await login(email, r.credentials.temporary_password)).status).toBe(200);
  });

  test("the same email again is EMAIL_TAKEN; a linked account cannot be linked twice", async () => {
    const b = await newStudent("managerA");
    const [u] = await sql<{ email: string }[]>`SELECT email FROM users WHERE id = ${userId}`;
    const taken = await post(`/crm/students/${b.id}/account`, { json: { mode: "create", email: u!.email }, headers: H.managerA });
    expect(taken.status).toBe(409);
    expect((await detailOf(taken)).code).toBe("EMAIL_TAKEN");
    const linked = await post(`/crm/students/${b.id}/account`, { json: { mode: "link", user_id: userId }, headers: H.managerA });
    expect(linked.status).toBe(409);
    expect((await detailOf(linked)).code).toBe("ACCOUNT_LINKED");
    const staff = await post(`/crm/students/${b.id}/account`, { json: { mode: "link", user_id: ID.teacher }, headers: H.managerA });
    expect(staff.status).toBe(400);
  });

  test("account search finds pupils and says which are linked", async () => {
    const [u] = await sql<{ email: string }[]>`SELECT email FROM users WHERE id = ${userId}`;
    const hits = await (await get(`/crm/accounts?search=${encodeURIComponent(u!.email)}`, { headers: H.managerB })).json();
    expect(hits).toHaveLength(1);
    expect(hits[0].linked_student_id).toBe(pupil);
  });

  test("pay and buy Standard: the balance covers part, the rest is paid, the plan opens for 30 days", async () => {
    await topup("managerA", pupil, { amount_uzs: 100_000 });
    const res = await buy("managerA", pupil, { product_id: standardId, pay_method: "payme" });
    expect(res.status).toBe(201);
    const r = await res.json();
    expect(r.entries).toHaveLength(2);
    expect(r.entries[0]).toMatchObject({ kind: "topup", amount_uzs: prices.basic - 100_000, method: "payme", is_income: true });
    expect(r.entries[1]).toMatchObject({ kind: "purchase", amount_uzs: prices.basic, method: "balance", access_plan: "basic" });
    expect(r.balance_uzs).toBe(0);
    expect(r.access.plan).toBe("basic");
    const sub = await subOf(userId);
    expect(sub).toMatchObject({ plan: "BASIC", status: "ACTIVE", payment_provider: "crm" });
    expect(sub!.payment_reference).toBe(`crm_ledger:${r.entries[1].id}`);
    expect(Math.abs(Date.parse(String(sub!.expires_at)) - (Date.now() + 30 * DAY))).toBeLessThan(60_000);
  });

  test("a retried pay-and-buy is the same two rows", async () => {
    const json = { request_id: crypto.randomUUID(), product_id: standardId, pay_method: "cash" };
    const first = await post(`/crm/students/${pupil}/purchases`, { json, headers: H.managerA });
    const again = await post(`/crm/students/${pupil}/purchases`, { json, headers: H.managerA });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const [x, y] = [await first.json(), await again.json()];
    expect(y.replayed).toBe(true);
    expect(y.entries.map((e: { id: number }) => e.id)).toEqual(x.entries.map((e: { id: number }) => e.id));
    // Two Standard months now: the second stacked on the first.
    const sub = await subOf(userId);
    expect(Math.abs(Date.parse(String(sub!.expires_at)) - (Date.now() + 60 * DAY))).toBeLessThan(60_000);
  });

  test("Pro on top of Standard is Pro now, never ending sooner", async () => {
    const res = await buy("head", pupil, { product_id: proId, pay_method: "cash" });
    expect(res.status).toBe(201);
    const sub = await subOf(userId);
    expect(sub!.plan).toBe("PREMIUM");
    expect(Math.abs(Date.parse(String(sub!.expires_at)) - (Date.now() + 60 * DAY))).toBeLessThan(60_000);
  });

  test("Standard on live Pro is refused, and nothing is written", async () => {
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM crm_ledger WHERE student_id = ${pupil}`;
    const res = await buy("managerA", pupil, { product_id: standardId, pay_method: "cash" });
    expect(res.status).toBe(409);
    const after = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM crm_ledger WHERE student_id = ${pupil}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  test("an unlimited plan is not sold over", async () => {
    await sql`UPDATE subscriptions SET expires_at = NULL, payment_provider = 'staff' WHERE user_id = ${userId}`;
    const res = await buy("head", pupil, { product_id: proId, pay_method: "cash" });
    expect(res.status).toBe(409);
  });

  test("the profile shows the account, its progress, and the history", async () => {
    const p = await profile("managerA", pupil);
    expect(p.account.user_id).toBe(userId);
    expect(p.account.progress.tests_completed).toBe(0);
    expect(p.ledger.length).toBeGreaterThanOrEqual(5);
    expect(p.student.access.plan).toBe("premium");
  });

  test("Tests counts each test once, however often it was sat", async () => {
    const [first, second] = [await createFullSat(1, 1), await createFullSat(1, 1)];
    const now = Date.now();
    const sitting = (testId: number, score: number, minutesAgo: number) => ({
      user_id: userId,
      test_id: testId,
      status: "COMPLETED" as const,
      started_at: new Date(now - (minutesAgo + 60) * 60_000).toISOString(),
      completed_at: new Date(now - minutesAgo * 60_000).toISOString(),
      current_question_number: 1,
      total_score: score,
    });
    await db.insert(schema.test_attempts).values([
      sitting(first.test.id, 1100, 300),
      sitting(first.test.id, 1250, 200),
      sitting(second.test.id, 1200, 100),
    ]);
    const { progress } = (await profile("managerA", pupil)).account;
    expect(progress.tests_completed).toBe(2);
    expect(progress.best_total_score).toBe(1250);
    expect(progress.last_total_score).toBe(1200);
  });

  test("only the head manager unlinks an account", async () => {
    expect((await del(`/crm/students/${pupil}/account`, { headers: H.managerA })).status).toBe(403);
    expect((await del(`/crm/students/${pupil}/account`, { headers: H.head })).status).toBe(204);
    expect((await profile("head", pupil)).account).toBeNull();
  });
});

describe("the ledger", () => {
  test("an admin deletes a purchase and the balance comes back; a top-up that would go negative stays", async () => {
    const a = await newStudent("managerA");
    const made = await post("/crm/products", { json: { name: name("Del"), price_uzs: 70_000 }, headers: H.head });
    const product = await made.json();
    const bought = await (await buy("managerA", a.id, { product_id: product.id, pay_method: "cash" })).json();
    const [up, sale] = bought.entries;
    expect((await del(`/crm/ledger/${sale.id}`, { headers: H.head })).status).toBe(403);
    expect((await del(`/crm/ledger/${up.id}`, { headers: H.admin })).status).toBe(409);
    expect((await del(`/crm/ledger/${sale.id}`, { headers: H.admin })).status).toBe(204);
    expect((await profile("managerA", a.id)).student.balance_uzs).toBe(70_000);
    expect((await del(`/crm/ledger/${up.id}`, { headers: H.admin })).status).toBe(204);
    expect((await profile("managerA", a.id)).student.balance_uzs).toBe(0);
    expect((await del(`/crm/ledger/${up.id}`, { headers: H.admin })).status).toBe(404);
  });

  test("a manager's ledger and export are their own rows, whatever they ask for", async () => {
    const b = await newStudent("managerB");
    await topup("managerB", b.id, { amount_uzs: 77_777 });
    const asked = await (await get(`/crm/ledger?manager_id=${ID.managerB}&page_size=500`, { headers: H.managerA })).json();
    expect(asked.items.every((r: { manager_id: number }) => r.manager_id === ID.managerA)).toBe(true);
    const all = await (await get(`/crm/ledger?manager_id=${ID.managerB}`, { headers: H.head })).json();
    expect(all.items.some((r: { amount_uzs: number }) => r.amount_uzs === 77_777)).toBe(true);
    const csv = await get(`/crm/ledger/export?search=${encodeURIComponent(RUN)}`, { headers: H.managerB });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    const text = await csv.text();
    expect(text.startsWith("﻿date;student;")).toBe(true);
    expect(text).toContain('"77777"');
  });

  test("a name that looks like a formula is defused in the export", async () => {
    const b = await newStudent("managerB", { full_name: `=HYPERLINK("x") ${RUN}` });
    await topup("managerB", b.id, { amount_uzs: 1_000 });
    const text = await (await get(`/crm/ledger/export?search=${encodeURIComponent("HYPERLINK")}`, { headers: H.managerB })).text();
    expect(text).toContain(`"'=HYPERLINK(""x"")`);
  });
});

describe("reports", () => {
  test("a manager's day is their income; bonuses are not income; the head manager sees each manager", async () => {
    const m = await (await get("/crm/reports", { headers: H.managerA })).json();
    expect(m.scope).toBe("mine");
    const rows = await sql<{ income: string; sales: string }[]>`
      SELECT COALESCE(sum(amount_uzs) FILTER (WHERE kind = 'topup' AND is_income), 0)::text AS income,
             COALESCE(sum(amount_uzs) FILTER (WHERE kind = 'purchase'), 0)::text AS sales
        FROM crm_ledger WHERE manager_id = ${ID.managerA} AND deleted_at IS NULL
         AND paid_on = (now() AT TIME ZONE 'Asia/Tashkent')::date`;
    expect(m.current.income_uzs).toBe(Number(rows[0]!.income));
    expect(m.current.sales_uzs).toBe(Number(rows[0]!.sales));
    expect(m.current.by_hour).toHaveLength(24);
    expect(m.current.by_method.map((x: { method: string }) => x.method)).toEqual(["cash", "card", "transfer", "payme"]);
    const all = await (await get("/crm/reports?compare=true", { headers: H.head })).json();
    expect(all.scope).toBe("all");
    expect(all.previous).not.toBeNull();
    const a = all.current.by_manager.find((x: { manager_id: number }) => x.manager_id === ID.managerA);
    expect(a.income_uzs).toBe(Number(rows[0]!.income));
  });

  test("the by-manager and by-product tables rank by the amount as a number, not as text", async () => {
    // Today, A at 9 000 000 and B at 12 000 000: as text "9…" would sort above "1…".
    const today = async () => (await (await get("/crm/reports", { headers: H.head })).json()).current;
    const incomeOf = (r: { by_manager: { manager_id: number; income_uzs: number }[] }, id: number) =>
      r.by_manager.find((x) => x.manager_id === id)?.income_uzs ?? 0;
    const before = await today();
    const a0 = incomeOf(before, ID.managerA);
    const b0 = incomeOf(before, ID.managerB);
    expect(a0).toBeLessThan(9_000_000);
    expect(b0).toBeLessThan(12_000_000);
    const a = await newStudent("managerA");
    const b = await newStudent("managerB");
    expect((await topup("managerA", a.id, { amount_uzs: 9_000_000 - a0 })).status).toBe(201);
    expect((await topup("managerB", b.id, { amount_uzs: 12_000_000 - b0 })).status).toBe(201);
    const r = await today();
    expect(incomeOf(r, ID.managerA)).toBe(9_000_000);
    expect(incomeOf(r, ID.managerB)).toBe(12_000_000);
    const income = r.by_manager.map((x: { income_uzs: number }) => x.income_uzs);
    expect(income).toEqual([...income].sort((x: number, y: number) => y - x));
    const sales = r.by_product.map((x: { sales_uzs: number }) => x.sales_uzs);
    expect(sales).toEqual([...sales].sort((x: number, y: number) => y - x));
    const ia = r.by_manager.findIndex((x: { manager_id: number }) => x.manager_id === ID.managerA);
    const ib = r.by_manager.findIndex((x: { manager_id: number }) => x.manager_id === ID.managerB);
    expect(ib).toBeLessThan(ia);
  });

  test("a month window lists every day; a reversed one is a 400", async () => {
    const r = await (await get("/crm/reports?from=2026-01-01&to=2026-01-31", { headers: H.head })).json();
    expect(r.current.by_day).toHaveLength(31);
    expect(r.current.by_hour).toEqual([]);
    expect((await get("/crm/reports?from=2026-02-01&to=2026-01-01", { headers: H.head })).status).toBe(400);
    expect((await get("/crm/reports?from=2026-02-30", { headers: H.head })).status).toBe(422);
  });
});

describe("trial lessons", () => {
  test("a time without an offset is Tashkent's; a manager moves one through its states", async () => {
    const a = await newStudent("managerA");
    const res = await post(`/crm/students/${a.id}/trials`, {
      json: { subject: "SAT Math", scheduled_at: "2026-12-01T15:00", teacher_name: "Ustoz" },
      headers: H.managerA,
    });
    expect(res.status).toBe(201);
    const trial = await res.json();
    expect(Date.parse(trial.scheduled_at)).toBe(Date.parse("2026-12-01T10:00:00Z"));
    expect(trial.manager_id).toBe(ID.managerA);
    const mine = await (await get("/crm/trials?mine=true&status=planned", { headers: H.managerA })).json();
    expect(mine.some((t: { id: number }) => t.id === trial.id)).toBe(true);
    expect((await patch(`/crm/trials/${trial.id}`, { json: { status: "done" }, headers: H.managerB })).status).toBe(403);
    const done = await patch(`/crm/trials/${trial.id}`, { json: { status: "done" }, headers: H.managerA });
    expect((await done.json()).status).toBe("done");
  });
});

describe("prices", () => {
  test("the head manager's price for Standard is the website's at once; a manager cannot change it", async () => {
    expect((await patch(`/crm/products/${standardId}`, { json: { price_uzs: 1 }, headers: H.managerA })).status).toBe(403);
    const next = prices.basic + 1_000;
    const res = await patch(`/crm/products/${standardId}`, { json: { price_uzs: next }, headers: H.head });
    expect(res.status).toBe(200);
    expect((await res.json()).updated_by_name).toBe(name("Head"));
    const site = await (await get("/payments/prices")).json();
    expect(site.basic).toBe(next);
    expect(site.premium).toBe(prices.premium);
    await patch(`/crm/products/${standardId}`, { json: { price_uzs: prices.basic }, headers: H.head });
    expect((await (await get("/payments/prices")).json()).basic).toBe(prices.basic);
  });

  test("a website plan keeps its plan and its one month", async () => {
    expect((await patch(`/crm/products/${proId}`, { json: { months: 3 }, headers: H.head })).status).toBe(400);
    expect((await patch(`/crm/products/${proId}`, { json: { grants_plan: "basic" }, headers: H.head })).status).toBe(400);
  });

  test("a Telegram link must be one", async () => {
    const res = await post("/crm/products", { json: { name: name("Bad link"), price_uzs: 1_000, telegram_link: "http://x.y" }, headers: H.head });
    expect(res.status).toBe(422);
  });
});

describe("managers", () => {
  test("a manager sees the list, and only their own money on it", async () => {
    const list = await (await get("/crm/managers", { headers: H.managerA })).json();
    const me = list.find((m: { id: number }) => m.id === ID.managerA);
    const other = list.find((m: { id: number }) => m.id === ID.managerB);
    expect(typeof me.month_income_uzs).toBe("number");
    expect(other.month_income_uzs).toBeNull();
    const asHead = await (await get("/crm/managers", { headers: H.head })).json();
    expect(typeof asHead.find((m: { id: number }) => m.id === ID.managerB).month_income_uzs).toBe("number");
  });

  test("the head manager opens a manager's account, and switching it off ends their sessions", async () => {
    const email = mail("newmgr");
    expect((await post("/crm/managers", { json: { full_name: name("New"), email }, headers: H.managerA })).status).toBe(403);
    const res = await post("/crm/managers", { json: { full_name: name("New"), email }, headers: H.head });
    expect(res.status).toBe(201);
    const r = await res.json();
    expect(r.manager.role).toBe("manager");
    expect((await login(email, r.credentials.temporary_password)).status).toBe(200);
    const dup = await post("/crm/managers", { json: { full_name: name("New"), email }, headers: H.head });
    expect((await detailOf(dup)).code).toBe("EMAIL_TAKEN");

    const off = await patch(`/crm/managers/${r.manager.id}`, { json: { is_active: false }, headers: H.head });
    expect((await off.json()).is_active).toBe(false);
    const live = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = ${r.manager.id} AND NOT revoked`;
    expect(live[0]!.n).toBe(0);
    expect((await login(email, r.credentials.temporary_password)).status).not.toBe(200);
  });

  test("the head manager cannot switch off themselves or another head manager; an admin can", async () => {
    expect((await patch(`/crm/managers/${ID.head}`, { json: { is_active: false }, headers: H.head })).status).toBe(400);
    const other = await createUser({ email: mail("head2"), full_name: name("Head 2"), role: "HEAD_MANAGER", subscription: false });
    expect((await patch(`/crm/managers/${other.id}`, { json: { is_active: false }, headers: H.head })).status).toBe(403);
    expect((await patch(`/crm/managers/${other.id}`, { json: { is_active: false }, headers: H.admin })).status).toBe(200);
    expect((await patch(`/crm/managers/${ID.teacher}`, { json: { is_active: false }, headers: H.admin })).status).toBe(404);
  });
});

describe("the old kassa journal", () => {
  test("so'm rows become a pupil with a top-up and a purchase; dollars stay; a second run adds nothing", async () => {
    const ph = phone();
    const inserted = await sql<{ id: number }[]>`
      INSERT INTO kassa_payments (channel, product, student_name, phone, manager_name, amount, currency, method, paid_on)
      VALUES ('offline', ${name("Legacy course")}, ${name("Legacy pupil")}, ${ph}, ${name("Manager A")}, 450000, 'UZS', 'card', '2026-10-05'),
             ('online', NULL, ${name("Legacy pupil")}, ${ph}, ${name("Manager A")}, 100000, 'UZS', 'cash', '2026-10-06'),
             ('books', NULL, ${name("Dollar pupil")}, NULL, 'X', 30, 'USD', 'cash', '2026-10-06')
      RETURNING id`;
    kassaIds.push(...inserted.map((r) => r.id));

    expect((await get("/crm/legacy", { headers: H.head })).status).toBe(403);
    const preview = await (await get("/crm/legacy", { headers: H.admin })).json();
    expect(preview.pending_rows).toBeGreaterThanOrEqual(2);
    expect(preview.usd_rows).toBeGreaterThanOrEqual(1);

    importedKassaIds = (
      await sql<{ id: number }[]>`SELECT id FROM kassa_payments kp WHERE kp.deleted_at IS NULL AND kp.currency = 'UZS'
        AND NOT EXISTS (SELECT 1 FROM crm_ledger l WHERE l.legacy_kassa_id = kp.id)`
    ).map((r) => r.id);
    const res = await post("/crm/legacy/import", { headers: H.admin });
    expect(res.status).toBe(200);
    expect((await res.json()).imported_rows).toBe(importedKassaIds.length);

    const [st] = await sql<{ id: number; manager_id: number | null; source: string }[]>`
      SELECT id, manager_id, source FROM crm_students WHERE phone = ${ph} AND deleted_at IS NULL`;
    expect(st!.source).toBe("kassa");
    expect(st!.manager_id).toBe(ID.managerA);
    const p = await profile("admin", st!.id);
    expect(p.student.balance_uzs).toBe(0);
    expect(p.student.spent_uzs).toBe(550_000);
    expect(p.ledger.every((r: { legacy: boolean }) => r.legacy)).toBe(true);
    expect(p.ledger.map((r: { product_name: string | null }) => r.product_name)).toContain("Online");
    expect(p.ledger.map((r: { paid_on: string }) => r.paid_on)).toContain("2026-10-05");

    const again = await (await post("/crm/legacy/import", { headers: H.admin })).json();
    expect(again.imported_rows).toBe(0);
  });
});

describe("linked by email", () => {
  const me = async (u: Parameters<typeof tokenFor>[0]) =>
    (await get("/crm/me", { headers: authHeaders(await tokenFor(u)) })).json();

  test("a pupil entered with a student's email is that account's at once, whatever its case", async () => {
    const u = await createUser({ email: mail("Auto").replace("crm-", "CRM-") });
    const p = await newStudent("managerA", { email: u.email });
    expect((await profile("managerA", p.id)).account.user_id).toBe(u.id);
    expect((await me(u)).linked).toBe(true);
  });

  test("a student who signs up later is linked on their first look at the dashboard", async () => {
    const email = mail("later");
    const p = await newStudent("managerA", { email });
    await topup("managerA", p.id, { amount_uzs: 1_200_000 });
    const u = await createUser({ email });
    const mine = await me(u);
    expect(mine).toMatchObject({ linked: true, balance_uzs: 1_200_000, entries_total: 1 });
    expect((await profile("managerA", p.id)).account.user_id).toBe(u.id);
  });

  test("…or when a manager opens the pupil, or sells them a plan", async () => {
    const [a, b] = [mail("opened"), mail("sold")];
    const pa = await newStudent("managerA", { email: a });
    const pb = await newStudent("managerA", { email: b });
    const [ua, ub] = [await createUser({ email: a }), await createUser({ email: b })];
    expect((await profile("managerA", pa.id)).account.user_id).toBe(ua.id);
    expect((await buy("managerA", pb.id, { product_id: standardId, pay_method: "cash" })).status).toBe(201);
    expect((await subOf(ub.id))!.plan).toBe("BASIC");
  });

  test("a staff account, and an email two pupils share, are never linked by the match", async () => {
    const [t] = await sql<{ email: string }[]>`SELECT email FROM users WHERE id = ${ID.teacher}`;
    const staff = await newStudent("managerA", { email: t!.email });
    expect((await profile("managerA", staff.id)).account).toBeNull();

    const shared = mail("family");
    const one = await newStudent("managerA", { email: shared });
    const two = await newStudent("managerA", { email: shared });
    const u = await createUser({ email: shared });
    expect(await me(u)).toEqual({ linked: false });
    expect((await profile("managerA", one.id)).account).toBeNull();
    expect((await profile("managerA", two.id)).account).toBeNull();
    // By hand it is still one click, and then the other is not offered the account.
    expect((await post(`/crm/students/${one.id}/account`, { json: { mode: "link", user_id: u.id }, headers: H.managerA })).status).toBe(200);
    expect((await profile("managerA", two.id)).account).toBeNull();
  });

  test("an unlink stands until the pupil's email changes or someone links by hand", async () => {
    const u = await createUser({ email: mail("unlinked") });
    const p = await newStudent("managerA", { email: u.email });
    expect((await profile("head", p.id)).account.user_id).toBe(u.id);
    expect((await del(`/crm/students/${p.id}/account`, { headers: H.head })).status).toBe(204);

    expect((await profile("head", p.id)).account).toBeNull();
    expect(await me(u)).toEqual({ linked: false });
    // The edit form sends every field: the same email again is not a change.
    expect((await patch(`/crm/students/${p.id}`, { json: { email: u.email, note: "edited" }, headers: H.managerA })).status).toBe(200);
    expect((await profile("head", p.id)).account).toBeNull();

    expect((await patch(`/crm/students/${p.id}`, { json: { email: mail("elsewhere") }, headers: H.managerA })).status).toBe(200);
    expect((await patch(`/crm/students/${p.id}`, { json: { email: u.email }, headers: H.managerA })).status).toBe(200);
    expect((await profile("head", p.id)).account.user_id).toBe(u.id);

    expect((await del(`/crm/students/${p.id}/account`, { headers: H.head })).status).toBe(204);
    expect((await post(`/crm/students/${p.id}/account`, { json: { mode: "link", user_id: u.id }, headers: H.head })).status).toBe(200);
    const [row] = await sql<{ auto_link_off: boolean }[]>`SELECT auto_link_off FROM crm_students WHERE id = ${p.id}`;
    expect(row!.auto_link_off).toBe(false);
  });
});

describe("the pupil's own page", () => {
  test("anyone not linked to a pupil is told so, never a 404, and nothing is cached", async () => {
    const res = await get("/crm/me", { headers: H.student });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ linked: false });
    expect(await (await get("/crm/me", { headers: H.teacher })).json()).toEqual({ linked: false });
    expect((await get("/crm/me")).status).toBe(401);
  });

  test("a linked pupil sees their own balance and history, newest first, and nothing the staff wrote", async () => {
    const own = await newStudent("managerA", { full_name: name("Own"), note: "staff only remark" });
    const other = await newStudent("managerA");
    await topup("managerA", other.id, { amount_uzs: 987_000 });
    const linked = await post(`/crm/students/${own.id}/account`, {
      json: { mode: "link", user_id: ID.student },
      headers: H.managerA,
    });
    expect(linked.status).toBe(200);
    await topup("managerA", own.id, { amount_uzs: 300_000, method: "card", note: "secret till note" });
    await topup("head", own.id, { amount_uzs: 50_000, bonus: true });
    const product = await (await post("/crm/products", { json: { name: name("Mine"), price_uzs: 120_000 }, headers: H.head })).json();
    const bought = await (await buy("managerA", own.id, { product_id: product.id })).json();
    expect(bought.balance_uzs).toBe(230_000);

    const me = await (await get("/crm/me", { headers: H.student })).json();
    expect(me.linked).toBe(true);
    expect(me.balance_uzs).toBe(230_000);
    expect(me.entries_total).toBe(3);
    type Entry = { kind: string; amount_uzs: number; method: string; bonus: boolean };
    expect(me.entries.map((e: Entry) => [e.kind, e.amount_uzs, e.method, e.bonus])).toEqual([
      ["purchase", 120_000, "balance", false],
      ["topup", 50_000, "cash", true],
      ["topup", 300_000, "card", false],
    ]);
    expect(me.entries[0].product_name).toBe(name("Mine"));
    expect(Object.keys(me.entries[0]).sort()).toEqual(
      ["access_plan", "access_until", "amount_uzs", "bonus", "id", "kind", "method", "paid_on", "product_name"],
    );
    const text = JSON.stringify(me);
    for (const hidden of ["secret till note", "staff only remark", "987", "Manager A", own.phone]) expect(text).not.toContain(hidden);

    // A row an admin deletes leaves the page and the balance with it.
    expect((await del(`/crm/ledger/${bought.entries[0].id}`, { headers: H.admin })).status).toBe(204);
    const after = await (await get("/crm/me", { headers: H.student })).json();
    expect(after.balance_uzs).toBe(350_000);
    expect(after.entries_total).toBe(2);
    expect(after.entries.map((e: Entry) => e.kind)).toEqual(["topup", "topup"]);
  });
});
