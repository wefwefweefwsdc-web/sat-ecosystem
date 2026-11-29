/**
 * /api/v1/kassa - the cashier's ledger: who may use it, what it refuses, and what it adds up.
 *
 * The suite shares the development database, so it never wipes the table: every row it makes
 * carries PRODUCT, totals are compared before and after, and the register is read through filters
 * only this run's rows can match.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "../src/db/client";
import { authHeaders, cleanup, createUser, del, get, login, patch, post, tokenFor, type ApiResponse } from "./helpers";

type Who = "cashier" | "admin" | "teacher" | "student";

const RUN = `k${process.pid}${Date.now()}`;
const PRODUCT = `kassa-test ${RUN}`;
const BEK = `Bek ${RUN}`;
const AZIZA = `Aziza ${RUN}`;

let seq = 0;
const mail = (tag: string) => `kassa-${tag}-${process.pid}-${++seq}@test.com`;
/** A calendar date in Tashkent (UTC+5, no DST), `offset` days from today. */
const tDate = (offset = 0) => new Date(Date.now() + 5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
/** Money compared to the cent, and never as -0. */
const cents = (x: number) => Math.round(x * 100) / 100 + 0;

const H = {} as Record<Who, Record<string, string>>;
let adminId = 0;

const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  request_id: crypto.randomUUID(),
  channel: "offline",
  product: PRODUCT,
  student_name: "Ali Valiyev",
  phone: "+998 90 123-45-67",
  manager_name: "Dilnoza",
  amount: 500000,
  currency: "UZS",
  method: "cash",
  paid_on: tDate(0),
  note: null,
  ...over,
});
const record = (over: Record<string, unknown> = {}, headers = H.cashier) =>
  post("/kassa/payments", { json: body(over), headers });
const summaryOf = async (period: string) =>
  (await get(`/kassa/summary?period=${period}`, { headers: H.cashier })).json();
const countFor = async (requestId: unknown) =>
  (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM kassa_payments WHERE request_id = ${String(requestId)}::uuid`)[0]!.n;
const purge = () => sql`DELETE FROM kassa_payments WHERE product LIKE 'kassa-test %'`;

async function expect422(res: ApiResponse, field: string, type: string, where = "body") {
  expect(res.status).toBe(422);
  const { detail } = await res.json();
  const hit = detail.find((d: { loc: unknown[] }) => d.loc.join(".") === `${where}.${field}`);
  if (!hit) throw new Error(`no ${where}.${field} issue in ${JSON.stringify(detail)}`);
  expect(hit.type).toBe(type);
}

beforeAll(async () => {
  await purge();
  await cleanup();
  const [cashier, admin, teacher, student] = await Promise.all([
    createUser({ email: mail("cashier"), full_name: "Kassa Cashier", role: "CASHIER", subscription: false }),
    createUser({ email: mail("admin"), full_name: "Kassa Admin", role: "ADMIN", subscription: false }),
    createUser({ email: mail("teacher"), role: "TEACHER", subscription: false }),
    createUser({ email: mail("student") }),
  ]);
  H.cashier = authHeaders(await tokenFor(cashier));
  H.admin = authHeaders(await tokenFor(admin));
  H.teacher = authHeaders(await tokenFor(teacher));
  H.student = authHeaders(await tokenFor(student));
  adminId = admin.id;
});

afterAll(async () => {
  await purge();
  await cleanup();
});

const ROUTES = [
  ["GET", "/kassa/summary"],
  ["GET", "/kassa/payments"],
  ["GET", "/kassa/payments/export"],
  ["POST", "/kassa/payments"],
  ["DELETE", "/kassa/payments/1"],
] as const;
const hit = (method: string, path: string, headers?: Record<string, string>) =>
  method === "GET" ? get(path, { headers }) : method === "POST" ? post(path, { json: body(), headers }) : del(path, { headers });

describe("who may use the ledger", () => {
  test("nobody who is not signed in", async () => {
    for (const [m, p] of ROUTES) expect([m, p, (await hit(m, p)).status]).toEqual([m, p, 401]);
  });

  test("not a pupil, not a teacher", async () => {
    for (const who of ["student", "teacher"] as const)
      for (const [m, p] of ROUTES) expect([who, m, p, (await hit(m, p, H[who])).status]).toEqual([who, m, p, 403]);
  });

  test("a cashier reads and records, but cannot delete", async () => {
    for (const p of ["/kassa/summary", "/kassa/payments", "/kassa/payments/export"])
      expect([p, (await get(p, { headers: H.cashier })).status]).toEqual([p, 200]);
    const made = await record();
    expect(made.status).toBe(201);
    const { payment } = await made.json();
    expect((await del(`/kassa/payments/${payment.id}`, { headers: H.cashier })).status).toBe(403);
    const [row] = await sql<{ deleted_at: string | null }[]>`SELECT deleted_at FROM kassa_payments WHERE id = ${payment.id}`;
    expect(row!.deleted_at).toBeNull();
  });

  test("an admin does both", async () => {
    const made = await record({}, H.admin);
    expect(made.status).toBe(201);
    const { payment } = await made.json();
    expect((await del(`/kassa/payments/${payment.id}`, { headers: H.admin })).status).toBe(204);
  });
});

describe("what the ledger refuses", () => {
  const BODY_CASES: [string, Record<string, unknown>, string, string][] = [
    ["no pupil", { student_name: undefined }, "student_name", "missing"],
    ["a blank pupil", { student_name: "   " }, "student_name", "string_too_short"],
    ["no manager", { manager_name: undefined }, "manager_name", "missing"],
    ["a phone that is not one", { phone: "12" }, "phone", "value_error"],
    ["a zero amount", { amount: 0 }, "amount", "greater_than"],
    ["an amount NUMERIC(14,2) cannot hold", { amount: 1e12 }, "amount", "less_than"],
    ["fractions of a tiyin", { amount: 1.005 }, "amount", "value_error"],
    ["an unknown channel", { channel: "shop" }, "channel", "enum"],
    ["an unknown method", { method: "cheque" }, "method", "enum"],
    ["an unknown currency", { currency: "EUR" }, "currency", "enum"],
    ["no date", { paid_on: undefined }, "paid_on", "missing"],
    ["a request id that is not a uuid", { request_id: "nope" }, "request_id", "value_error"],
  ];
  for (const [name, over, field, type] of BODY_CASES) test(name, async () => expect422(await record(over), field, type));

  test("a query it does not understand", async () => {
    const c = { headers: H.cashier };
    await expect422(await get("/kassa/summary?period=year", c), "period", "string_pattern_mismatch", "query");
    await expect422(await get("/kassa/payments/export?period=year", c), "period", "string_pattern_mismatch", "query");
    await expect422(await get("/kassa/payments?channel=x", c), "channel", "string_pattern_mismatch", "query");
    await expect422(await get("/kassa/payments?page=0", c), "page", "greater_than_equal", "query");
    await expect422(await get("/kassa/payments?page_size=201", c), "page_size", "less_than_equal", "query");
    await expect422(await del("/kassa/payments/abc", { headers: H.admin }), "payment_id", "int_parsing", "path");
  });

  test("a payment dated in the future", async () => {
    const res = await record({ paid_on: tDate(2) });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("To'lov sanasi kelajakda bo'lishi mumkin emas");
  });
});

describe("recording a payment", () => {
  test("keeps the phone as digits and names who recorded it", async () => {
    const res = await record({ paid_on: tDate(-1) });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const { payment, replayed } = await res.json();
    expect(replayed).toBe(false);
    expect(payment).toMatchObject({
      channel: "offline",
      phone: "998901234567",
      amount: 500000,
      currency: "UZS",
      paid_on: tDate(-1),
      note: null,
      created_by_name: "Kassa Cashier",
    });
  });

  test("a retried save is one payment, and the retry cannot change it", async () => {
    const b = body();
    const first = await post("/kassa/payments", { json: b, headers: H.cashier });
    expect(first.status).toBe(201);
    const again = await post("/kassa/payments", { json: { ...b, amount: 999 }, headers: H.cashier });
    expect(again.status).toBe(200);
    const [one, two] = [await first.json(), await again.json()];
    expect(two.replayed).toBe(true);
    expect(two.payment.id).toBe(one.payment.id);
    expect(two.payment.amount).toBe(500000);
    expect(await countFor(b.request_id)).toBe(1);
  });

  test("five identical saves at once are still one payment", async () => {
    const b = body();
    const res = await Promise.all(Array.from({ length: 5 }, () => post("/kassa/payments", { json: b, headers: H.cashier })));
    expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await countFor(b.request_id)).toBe(1);
  });
});

describe("the totals", () => {
  test("add up per channel, per currency and per manager, never converting", async () => {
    const before = await summaryOf("month");
    for (const [channel, amount, currency, manager_name] of [
      ["online", 100000, "UZS", BEK],
      ["online", 50, "USD", BEK],
      ["offline", 250000, "UZS", AZIZA],
      ["online", 20000.5, "UZS", BEK],
    ] as const)
      expect((await record({ channel, amount, currency, manager_name })).status).toBe(201);

    const res = await get("/kassa/summary?period=month", { headers: H.cashier });
    expect(res.headers.get("cache-control")).toContain("no-store");
    const after = await res.json();
    expect(after.today).toBe(tDate(0));
    expect(after.since).toBe(tDate(0).slice(0, 8) + "01");
    expect(after.channels.map((c: { channel: string }) => c.channel)).toEqual(["online", "offline", "books"]);

    const delta = (a: any, b: any) => ({ count: a.count - b.count, uzs: cents(a.uzs - b.uzs), usd: cents(a.usd - b.usd) });
    const ch = (s: any, name: string) => s.channels.find((c: { channel: string }) => c.channel === name);
    expect(delta(ch(after, "online"), ch(before, "online"))).toEqual({ count: 3, uzs: 120000.5, usd: 50 });
    expect(delta(ch(after, "offline"), ch(before, "offline"))).toEqual({ count: 1, uzs: 250000, usd: 0 });
    expect(delta(ch(after, "books"), ch(before, "books"))).toEqual({ count: 0, uzs: 0, usd: 0 });
    expect(delta(after.total, before.total)).toEqual({ count: 4, uzs: 370000.5, usd: 50 });

    const names: string[] = after.managers.map((m: { manager_name: string }) => m.manager_name);
    expect(names.indexOf(BEK)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(BEK)).toBeLessThan(names.indexOf(AZIZA));
    expect(after.managers.find((m: { manager_name: string }) => m.manager_name === BEK)).toMatchObject({ count: 3, uzs: 120000.5, usd: 50 });
    expect(after.known_managers).toEqual(expect.arrayContaining([BEK, AZIZA]));
  });

  test("cover today, the last seven days, this month, or everything, on Tashkent's calendar", async () => {
    const PERIODS = ["today", "week", "month", "all"];
    const counts = () => Promise.all(PERIODS.map(async (p) => (await summaryOf(p)).total.count as number));
    const before = await counts();
    const days = [0, -6, -7, -40].map((d) => tDate(d));
    for (const d of days)
      await sql`INSERT INTO kassa_payments (channel, product, student_name, manager_name, amount, currency, method, paid_on)
                VALUES ('online', ${PRODUCT}, 'Period pupil', ${BEK}, 1000, 'UZS', 'cash', ${d}::date)`;
    const after = await counts();
    const since: string = (await summaryOf("month")).since;
    expect(after.map((n, i) => n - before[i]!)).toEqual([1, 2, days.filter((d) => d >= since).length, 4]);
    expect((await summaryOf("week")).since).toBe(tDate(-6));
    expect((await summaryOf("all")).since).toBeNull();
    const week = await (await get(`/kassa/payments?period=week&search=${RUN}&manager=${encodeURIComponent(BEK)}`, { headers: H.cashier })).json();
    expect(week.items.filter((p: { student_name: string }) => p.student_name === "Period pupil")).toHaveLength(2);
  });
});

describe("the register", () => {
  const list = async (query: string) =>
    (await get(`/kassa/payments?period=all&page_size=200&${query}`, { headers: H.cashier })).json();
  const ours = (l: { items: { product: string; student_name: string }[] }) =>
    l.items.filter((p) => p.product === PRODUCT).map((p) => p.student_name).sort();

  beforeAll(async () => {
    await purge();
    for (const r of [
      { student_name: "100% Ali", channel: "online", manager_name: BEK, phone: "+998 91 555-12-34" },
      { student_name: "Bob", channel: "offline", manager_name: AZIZA },
      { student_name: "a_b", channel: "books", manager_name: AZIZA },
      { student_name: "axb", channel: "books", manager_name: BEK },
    ])
      expect((await record(r)).status).toBe(201);
  });

  test("lists the newest first", async () => {
    const l = await list(`search=${RUN}`);
    expect(l.total).toBe(4);
    expect(l.items.map((p: { student_name: string }) => p.student_name)).toEqual(["axb", "a_b", "Bob", "100% Ali"]);
  });

  test("filters by channel and by manager", async () => {
    const books = await list(`search=${RUN}&channel=books`);
    expect(books.total).toBe(2);
    expect(ours(books)).toEqual(["a_b", "axb"]);
    expect((await list(`manager=${encodeURIComponent(AZIZA)}`)).total).toBe(2);
  });

  test("searches names, and phones by their digits, taking % and _ literally", async () => {
    expect(ours(await list("search=bob"))).toEqual(["Bob"]);
    expect(ours(await list(`search=${encodeURIComponent("91 555")}`))).toEqual(["100% Ali"]);
    expect(ours(await list(`search=${encodeURIComponent("100%")}`))).toEqual(["100% Ali"]);
    expect(ours(await list("search=a_b"))).toEqual(["a_b"]);
  });

  test("pages", async () => {
    const res = await get(`/kassa/payments?period=all&search=${RUN}&page_size=1&page=2`, { headers: H.cashier });
    expect(res.headers.get("cache-control")).toContain("no-store");
    const page = await res.json();
    expect(page).toMatchObject({ total: 4, page: 2, page_size: 1, total_pages: 4 });
    expect(page.items.map((p: { student_name: string }) => p.student_name)).toEqual(["a_b"]);
  });
});

describe("the accountant's CSV", () => {
  test("starts with a BOM and a header, quotes every cell, and defuses formulas", async () => {
    expect((await record({ student_name: '=HYPERLINK("http://evil.example","x")' })).status).toBe(201);
    const res = await get("/kassa/payments/export?period=month", { headers: H.cashier });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="sat-kassa-month-\d{4}-\d{2}-\d{2}\.csv"$/);

    // As bytes: TextDecoder and Response.text() both drop a BOM silently.
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes.subarray(3));
    expect(text.startsWith("date;channel;student;phone;product;manager;method;amount;currency;note\r\n")).toBe(true);
    const line = [tDate(0), "offline", `'=HYPERLINK(""http://evil.example"",""x"")`, "998901234567", PRODUCT, "Dilnoza", "cash", "500000", "UZS", ""]
      .map((cell) => `"${cell}"`)
      .join(";");
    expect(text).toContain(line + "\r\n");
    expect(text).not.toMatch(/(^|;)"?=HYPERLINK/m);
  });
});

describe("deleting a payment", () => {
  test("hides it from the totals, the register and the CSV, and its request id stays spent", async () => {
    const before = (await summaryOf("month")).total.count;
    const name = `Gone ${RUN}`;
    const b = body({ student_name: name });
    const made = await post("/kassa/payments", { json: b, headers: H.cashier });
    expect(made.status).toBe(201);
    const { payment } = await made.json();
    expect((await summaryOf("month")).total.count).toBe(before + 1);

    const gone = await del(`/kassa/payments/${payment.id}`, { headers: H.admin });
    expect(gone.status).toBe(204);
    expect(gone.headers.get("cache-control")).toContain("no-store");
    expect((await summaryOf("month")).total.count).toBe(before);
    const listed = await (await get(`/kassa/payments?period=all&search=${encodeURIComponent(name)}`, { headers: H.cashier })).json();
    expect(listed.total).toBe(0);
    expect(await (await get("/kassa/payments/export?period=all", { headers: H.cashier })).text()).not.toContain(name);

    expect((await del(`/kassa/payments/${payment.id}`, { headers: H.admin })).status).toBe(404);
    expect((await del("/kassa/payments/99999999999", { headers: H.admin })).status).toBe(404);

    const again = await post("/kassa/payments", { json: b, headers: H.cashier });
    expect(again.status).toBe(200);
    expect((await again.json()).replayed).toBe(true);
    const [row] = await sql<{ deleted_by_id: number | null }[]>`SELECT deleted_by_id FROM kassa_payments WHERE id = ${payment.id}`;
    expect(row!.deleted_by_id).toBe(adminId);
  });
});

describe("a cashier account", () => {
  test("is made by an admin, signs in, reaches the ledger, and nothing of the admin panel", async () => {
    const email = mail("made");
    const made = await post("/users", {
      json: { email, password: "Made1234!", full_name: "Kassa Made", role: "cashier" },
      headers: H.admin,
    });
    expect(made.status).toBe(201);
    expect((await made.json()).role).toBe("cashier");

    const signedIn = await login(email, "Made1234!");
    expect(signedIn.status).toBe(200);
    const h = authHeaders((await signedIn.json()).access_token);
    expect((await (await get("/auth/me", { headers: h })).json()).role).toBe("cashier");
    expect((await get("/kassa/summary", { headers: h })).status).toBe(200);
    expect((await get("/users", { headers: h })).status).toBe(403);
  });

  test("can be an existing account an admin moves to the role", async () => {
    const user = await createUser({ email: mail("moved"), subscription: false });
    const res = await patch(`/users/${user.id}`, { json: { role: "cashier" }, headers: H.admin });
    expect(res.status).toBe(200);
    expect((await res.json()).role).toBe("cashier");
  });
});
