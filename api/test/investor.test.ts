/**
 * `/analytics/investor`: the investor dashboard's three GETs, who may read them, and the share
 * links an admin mints so that somebody without an account can.
 *
 * The development database holds whatever else has been put in it, so every number checked here
 * is a difference: measure, add rows, forget the memo, measure again. What the rows should add is
 * worked out by hand in each case, from the definitions in investorService.ts.
 *
 * Every name, number and address in here is invented. Phones are random `77` numbers so a run
 * never collides with another account's. Each case deletes what it inserted by id, ledger rows
 * before the accounts, because closing an account anonymises the rows that name it.
 *
 * A share token is a live credential, so none is ever handed to expect(): a failed assertion
 * prints its operands, and the token would land in the log. A check on a token, or on text that
 * holds one, is reduced to a boolean first. No request sends X-Forwarded-For, so the traffic
 * counter never sees these calls and the funnel's visitors stay as they were.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  INVESTOR_PERIODS,
  InvestorCohortsResponseSchema,
  InvestorDashboardResponseSchema,
  InvestorFunnelResponseSchema,
  type InvestorCohortsResponse,
  type InvestorDashboardResponse,
  type InvestorFunnel,
  type InvestorFunnelResponse,
  type InvestorGranularity,
  type InvestorLinkCreated,
  type InvestorLinkOut,
  type InvestorPeriod,
} from "@sat/contracts";
import { settings } from "../src/config";
import { db, schema, sql } from "../src/db/client";
import { sha256Hex, tokenUrlsafe } from "../src/lib/hash";
import { round0, round1 } from "../src/lib/numbers";
import { clearInvestorCache } from "../src/modules/analytics/investorCache";
import { subscriptionStats } from "../src/modules/analytics/subscriptionStats";
import { ADMIN_PANEL_SOURCE } from "../src/modules/manualSales/load";
import {
  authHeaders,
  cleanup,
  createTest,
  createUser,
  get,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type ApiResponse,
  type DbUser,
} from "./helpers";

const BASE = "/analytics/investor";
const ENDPOINTS = ["overview", "funnel", "cohorts"] as const;

/** The one refusal a link holder ever gets, whatever is wrong with the link. */
const DENIED = { detail: "This link is invalid or has expired" };
const NOT_SIGNED_IN = { detail: "Not authenticated" };
const NOT_ADMIN = { detail: "Insufficient permissions" };
const BAD_PERIOD = {
  detail: [
    {
      type: "string_pattern_mismatch",
      loc: ["query", "period"],
      msg: "String should match pattern '^(30d|90d|ytd|12m|all)$'",
      input: "abc",
      ctx: { pattern: "^(30d|90d|ytd|12m|all)$" },
    },
  ],
};
const NO_STORE = "private, no-store, max-age=0";
const NO_INDEX = "noindex, nofollow, noarchive, nosnippet";
/** What tokenUrlsafe(32) produces: 43 base64url characters. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** A link as the admin sees it afterwards: a positive list, so a token or a hash is an extra key. */
const LINK_KEYS = [
  "created_at",
  "created_by_name",
  "expires_at",
  "id",
  "label",
  "last_opened_at",
  "open_count",
  "revoked_at",
  "status",
];
/** Score growth in points, from inclusive, to exclusive: the contract's ten bins, in order. */
const BINS = [
  [null, -100, "< -100"],
  [-100, -50, "-100 to -50"],
  [-50, 0, "-50 to 0"],
  [0, 50, "0 to 50"],
  [50, 100, "50 to 100"],
  [100, 150, "100 to 150"],
  [150, 200, "150 to 200"],
  [200, 250, "200 to 250"],
  [250, 300, "250 to 300"],
  [300, null, "300+"],
];
const GRANULARITY: Record<InvestorPeriod, InvestorGranularity> = {
  "30d": "day",
  "90d": "week",
  ytd: "month",
  "12m": "month",
  all: "month",
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const SOURCE = `bun-test-investor-${process.pid}`;
let seq = 0;
let sheetSeq = 0;
const mail = (tag: string) => `investor-${tag}-${process.pid}-${++seq}@test.com`;

/** A Tashkent calendar day, `offset` days from today. */
const tDate = (offset: number) => new Date(Date.now() + 5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
const at = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

const rand7 = () => String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
/** Nine digits, as an Uzbek number is dialled at home. `77` so no real operator's range is used. */
const randomPhone = () => `77${rand7()}`;
/** The same nine digits the way an operator types them. */
const spoken = (n: string) => `+998 ${n.slice(0, 2)} ${n.slice(2, 5)}-${n.slice(5, 7)}-${n.slice(7)}`;

type Auth = Record<string, string>;
const headersFor = async (u: DbUser): Promise<Auth> => authHeaders(await tokenFor(u));
const tokenHeaders = (token: string): Auth => ({ "x-investor-token": token });

/** "YYYY-MM" moved by `n` calendar months. */
function monthAfter(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** Every month from the one holding `from` to the one holding `to`, oldest first. */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = monthAfter(m, 1)) out.push(m);
  return out;
}

/** Whole days from `a` to `b`, both YYYY-MM-DD. */
const dayDiff = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY;
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

// =================================================================================================
// Fixtures, and the ids that take them away again
// =================================================================================================

/** Every row a case inserted, by table, deleted by id once the case is over. */
const made = {
  sales: [] as number[],
  links: [] as number[],
  orders: [] as number[],
  attempts: [] as number[],
  tests: [] as number[],
  batches: [] as number[],
};

async function dropRows(table: string, ids: number[]): Promise<void> {
  for (const id of ids.splice(0)) await sql.unsafe(`DELETE FROM ${table} WHERE id = $1`, [id]);
}

let admin: DbUser;
let adminH: Auth;

beforeEach(async () => {
  await cleanup();
  clearInvestorCache();
  admin = await testAdmin();
  adminH = await headersFor(admin);
});

afterEach(async () => {
  // Ledger rows first: deleting an account anonymises the rows that name it, and an anonymised
  // row is still a row.
  await dropRows("manual_sales", made.sales);
  await dropRows("investor_links", made.links);
  await dropRows("payment_orders", made.orders);
  await dropRows("test_attempts", made.attempts);
  await dropRows("tests", made.tests);
  await dropRows("generated_account_batches", made.batches);
  await cleanup();
  clearInvestorCache();
});

afterAll(async () => {
  await cleanup();
  clearInvestorCache();
});

type PupilOptions = Omit<Parameters<typeof createUser>[0], "email">;
const pupil = (tag: string, o: PupilOptions = {}) =>
  createUser({ email: mail(tag), full_name: `Investor ${tag}`, ...o });

async function setUser(userId: number, set: Partial<typeof schema.users.$inferInsert>): Promise<void> {
  await db.update(schema.users).set(set).where(eq(schema.users.id, userId));
}

/** createUser gave the pupil a FREE row; turn it into whatever the case needs. */
async function setSubscription(userId: number, set: Partial<typeof schema.subscriptions.$inferInsert>): Promise<void> {
  await db
    .update(schema.subscriptions)
    .set({ status: "ACTIVE", ...set })
    .where(eq(schema.subscriptions.user_id, userId));
}

/** A Payme order for `days` days, paid a minute ago. */
async function paymeOrder(userId: number, amount_tiyin: number, days = 30): Promise<void> {
  const [order] = await db
    .insert(schema.payment_orders)
    .values({ user_id: userId, days, amount_tiyin, status: "paid", payme_perform_time_ms: Date.now() - MINUTE })
    .returning({ id: schema.payment_orders.id });
  made.orders.push(order!.id);
}

async function insertLedger(sheetRowSql: string, row: Record<string, unknown>): Promise<number> {
  const keys = Object.keys(row);
  const [inserted] = await sql.unsafe(
    `INSERT INTO manual_sales (sheet_row, ${keys.join(", ")})
     VALUES (${sheetRowSql}, ${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(row) as never[],
  );
  const id = inserted!.id as number;
  made.sales.push(id);
  return id;
}
/** A row as the sheet importer writes it: its own source, a positive row number. */
const sheetRow = (cols: Record<string, unknown>) =>
  insertLedger(String(++sheetSeq), { source: SOURCE, full_name: "Sheet Pupil", ...cols });
/** A row as POST /orders/manual writes it. */
const panelRow = (cols: Record<string, unknown>) =>
  insertLedger("nextval('manual_sales_admin_row_seq')", {
    source: ADMIN_PANEL_SOURCE,
    full_name: "Panel Pupil",
    ...cols,
  });

async function fullTest(): Promise<typeof schema.tests.$inferSelect> {
  const t = await createTest();
  made.tests.push(t.id);
  return t;
}

/**
 * A finished sitting of `testId`, `minutesAgo` minutes ago. `scope` goes where the exam records
 * it; leaving it out is a sitting from before scopes existed, which counts as a full test.
 */
async function finished(userId: number, testId: number, total_score: number, minutesAgo: number, scope?: string) {
  const [row] = await db
    .insert(schema.test_attempts)
    .values({
      user_id: userId,
      test_id: testId,
      status: "COMPLETED",
      started_at: at(-(minutesAgo * MINUTE + 2 * HOUR)),
      completed_at: at(-minutesAgo * MINUTE),
      current_question_number: 1,
      total_score,
      domain_breakdown: scope === undefined ? null : { _config: { scope } },
    })
    .returning({ id: schema.test_attempts.id });
  made.attempts.push(row!.id);
}

/** A generated batch that issued these addresses, written the way the generator writes one. */
async function issueSeats(emails: string[]): Promise<void> {
  const [batch] = await db
    .insert(schema.generated_account_batches)
    .values({
      label: "Investor seats [bun-test]",
      domain: "test.com",
      password: "not-a-real-password",
      first_number: 1,
      last_number: emails.length,
      emails,
    })
    .returning({ id: schema.generated_account_batches.id });
  made.batches.push(batch!.id);
  // The service reads the list only when it is a JSON array; stored as a string, the seat would
  // pass for a pupil and the case would test nothing.
  const [stored] = await sql.unsafe(
    `SELECT jsonb_typeof(emails) AS kind FROM generated_account_batches WHERE id = $1`,
    [batch!.id],
  );
  expect(stored!.kind).toBe("array");
}

/** POST /links. The body carries the token, so it goes back to the caller, never to expect(). */
async function mint(h: Auth, json: unknown): Promise<{ res: ApiResponse; body: any }> {
  const res = await post(`${BASE}/links`, { headers: h, json });
  const body = await res.json();
  if (res.status === 201) made.links.push(body.id);
  return { res, body };
}

async function liveLink(label: string): Promise<{ id: number; token: string }> {
  const { res, body } = await mint(adminH, { label });
  expect(res.status).toBe(201);
  return { id: body.id as number, token: body.token as string };
}

/** A link whose fortnight ran out yesterday. Written directly: the API mints only future dates. */
async function expiredLink(): Promise<{ id: number; token: string }> {
  const token = tokenUrlsafe(32);
  const [row] = await sql.unsafe(
    `INSERT INTO investor_links (token_hash, label, created_by_user_id, created_at, expires_at)
     VALUES ($1, 'Expired fixture', $2, now() - interval '15 days', now() - interval '1 day')
     RETURNING id`,
    [sha256Hex(token), admin.id],
  );
  const id = row!.id as number;
  made.links.push(id);
  return { id, token };
}

/** The link as the admin's list shows it. */
async function listed(id: number): Promise<InvestorLinkOut> {
  const res = await get(`${BASE}/links`, { headers: adminH });
  expect(res.status).toBe(200);
  const found = ((await res.json()) as InvestorLinkOut[]).find((l) => l.id === id);
  expect(found).toBeDefined();
  return found!;
}

/** The headers every answer about the dashboard carries, a refusal included. */
function expectPrivate(res: ApiResponse): void {
  expect({
    "cache-control": res.headers.get("cache-control"),
    "referrer-policy": res.headers.get("referrer-policy"),
    "x-robots-tag": res.headers.get("x-robots-tag"),
    "x-content-type-options": res.headers.get("x-content-type-options"),
  }).toEqual({
    "cache-control": NO_STORE,
    "referrer-policy": "no-referrer",
    "x-robots-tag": NO_INDEX,
    "x-content-type-options": "nosniff",
  });
}

/** A 200 whose body `parse` accepts; anything else fails with its status and body. */
async function read(path: string, h: Auth, parse: (body: unknown) => unknown): Promise<any> {
  const res = await get(path, { headers: h });
  const body = await res.json();
  expect({ path, status: res.status, error: res.status === 200 ? null : body }).toEqual({
    path,
    status: 200,
    error: null,
  });
  parse(body);
  return body;
}

const query = (period?: InvestorPeriod) => (period ? `?period=${period}` : "");
const overview = (h: Auth, period?: InvestorPeriod): Promise<InvestorDashboardResponse> =>
  read(`${BASE}/overview${query(period)}`, h, (b) => InvestorDashboardResponseSchema.parse(b));
const funnel = (h: Auth, period?: InvestorPeriod): Promise<InvestorFunnelResponse> =>
  read(`${BASE}/funnel${query(period)}`, h, (b) => InvestorFunnelResponseSchema.parse(b));
const cohorts = (h: Auth, period?: InvestorPeriod): Promise<InvestorCohortsResponse> =>
  read(`${BASE}/cohorts${query(period)}`, h, (b) => InvestorCohortsResponseSchema.parse(b));

interface Reading {
  m12: InvestorDashboardResponse;
  d30: InvestorDashboardResponse;
  all: InvestorDashboardResponse;
  f12: InvestorFunnelResponse;
  f30: InvestorFunnelResponse;
  c12: InvestorCohortsResponse;
}
const OVERVIEWS = ["m12", "d30", "all"] as const;

/** Everything the delta cases compare, read afresh: the memo is forgotten first. */
async function measure(h: Auth): Promise<Reading> {
  clearInvestorCache();
  return {
    m12: await overview(h, "12m"),
    d30: await overview(h, "30d"),
    all: await overview(h, "all"),
    f12: await funnel(h, "12m"),
    f30: await funnel(h, "30d"),
    c12: await cohorts(h, "12m"),
  };
}

/** How far each stage of a funnel moved; the visitors only whether they moved. */
function funnelMoved(b: InvestorFunnel, a: InvestorFunnel) {
  return {
    visitors_unchanged: a.visitors === b.visitors,
    registered: a.registered - b.registered,
    attempted_mock: a.attempted_mock - b.attempted_mock,
    activated_trial: a.activated_trial - b.activated_trial,
    paid_customer: a.paid_customer - b.paid_customer,
  };
}

// =================================================================================================
// Access: an admin, or the holder of a live link, and nobody else
// =================================================================================================

describe("investor dashboard: who may read it", () => {
  test("an admin reads all three; a student or a teacher is refused, and nobody signed in is asked to", async () => {
    const studentH = await headersFor(await testStudent());
    const teacherH = await headersFor(await testTeacher());
    for (const endpoint of ENDPOINTS) {
      const path = `${BASE}/${endpoint}`;
      const ok = await get(path, { headers: adminH });
      expect({ endpoint, status: ok.status }).toEqual({ endpoint, status: 200 });
      expectPrivate(ok);
      for (const [who, h] of [
        ["student", studentH],
        ["teacher", teacherH],
      ] as const) {
        const res = await get(path, { headers: h });
        expect({ endpoint, who, status: res.status, body: await res.json() }).toEqual({
          endpoint,
          who,
          status: 403,
          body: NOT_ADMIN,
        });
        expectPrivate(res);
      }
      const nobody = await get(path);
      expect({ endpoint, status: nobody.status, body: await nobody.json() }).toEqual({
        endpoint,
        status: 401,
        body: NOT_SIGNED_IN,
      });
      expectPrivate(nobody);
    }
  });

  test("a malformed period is a 422 for an admin, and is never described to anybody else", async () => {
    const studentH = await headersFor(await testStudent());
    for (const endpoint of ENDPOINTS) {
      const path = `${BASE}/${endpoint}?period=abc`;
      const res = await get(path, { headers: adminH });
      expect({ endpoint, status: res.status, body: await res.json() }).toEqual({
        endpoint,
        status: 422,
        body: BAD_PERIOD,
      });
      // The guard runs before the query is read: a stranger learns nothing about it.
      const student = await get(path, { headers: studentH });
      expect({ endpoint, status: student.status, body: await student.json() }).toEqual({
        endpoint,
        status: 403,
        body: NOT_ADMIN,
      });
      const nobody = await get(path);
      expect({ endpoint, status: nobody.status, body: await nobody.json() }).toEqual({
        endpoint,
        status: 401,
        body: NOT_SIGNED_IN,
      });
      const stranger = await get(path, { headers: tokenHeaders(tokenUrlsafe(32)) });
      expect({ endpoint, status: stranger.status, body: await stranger.json() }).toEqual({
        endpoint,
        status: 403,
        body: DENIED,
      });
    }
  });

  test("a live link reads all three, for any period, and every answer is private", async () => {
    const { token } = await liveLink("Series A deck");
    const h = tokenHeaders(token);
    const schemas = {
      overview: InvestorDashboardResponseSchema,
      funnel: InvestorFunnelResponseSchema,
      cohorts: InvestorCohortsResponseSchema,
    };
    for (const endpoint of ENDPOINTS) {
      for (const period of ["12m", "30d", "all"] as const) {
        const res = await get(`${BASE}/${endpoint}?period=${period}`, { headers: h });
        expect({ endpoint, period, status: res.status }).toEqual({ endpoint, period, status: 200 });
        expectPrivate(res);
        const body = schemas[endpoint].parse(await res.json());
        expect(body.period).toBe(period);
      }
    }
    // No query is the default period.
    expect((await overview(h)).period).toBe("12m");
    // Let in, a link holder's query is still checked like anybody's.
    const bad = await get(`${BASE}/funnel?period=abc`, { headers: h });
    expect({ status: bad.status, body: await bad.json() }).toEqual({ status: 422, body: BAD_PERIOD });
  });

  test("an expired, revoked, unknown, malformed or empty token is one and the same refusal", async () => {
    const expired = await expiredLink();
    const revoked = await liveLink("Revoked deck");
    expect((await post(`${BASE}/links/${revoked.id}/revoke`, { headers: adminH })).status).toBe(200);

    const tokens: [what: string, token: string][] = [
      ["expired", expired.token],
      ["revoked", revoked.token],
      ["unknown", tokenUrlsafe(32)],
      ["malformed", "abc"],
      ["empty", ""],
      ["blank", "   "],
    ];
    for (const [what, token] of tokens) {
      for (const endpoint of ENDPOINTS) {
        const res = await get(`${BASE}/${endpoint}`, { headers: tokenHeaders(token) });
        expect({ what, endpoint, status: res.status, body: await res.json() }).toEqual({
          what,
          endpoint,
          status: 403,
          body: DENIED,
        });
        expectPrivate(res);
      }
    }
    // A refused look is not a look.
    expect(await listed(expired.id)).toMatchObject({ open_count: 0, last_opened_at: null, status: "expired" });
    expect(await listed(revoked.id)).toMatchObject({ open_count: 0, last_opened_at: null, status: "revoked" });

    // The header alone decides which caller a request is: an admin who also sends an empty one is
    // a link holder, and refused as one.
    const both = await get(`${BASE}/overview`, { headers: { ...adminH, ...tokenHeaders("") } });
    expect({ status: both.status, body: await both.json() }).toEqual({ status: 403, body: DENIED });
  });

  test("a token opens those three GETs and nothing else", async () => {
    const { id, token } = await liveLink("Scope check");
    const h = tokenHeaders(token);

    const traffic = await get("/analytics/admin/traffic", { headers: h });
    expect({ status: traffic.status, body: await traffic.json() }).toEqual({ status: 401, body: NOT_SIGNED_IN });
    const list = await get(`${BASE}/links`, { headers: h });
    expect({ status: list.status, body: await list.json() }).toEqual({ status: 401, body: NOT_SIGNED_IN });
    const minted = await mint(h, { label: "Minted with a link" });
    expect({ status: minted.res.status, body: minted.res.status === 201 ? "minted" : minted.body }).toEqual({
      status: 401,
      body: NOT_SIGNED_IN,
    });
    const revoke = await post(`${BASE}/links/${id}/revoke`, { headers: h });
    expect({ status: revoke.status, body: await revoke.json() }).toEqual({ status: 401, body: NOT_SIGNED_IN });

    expect(await listed(id)).toMatchObject({ status: "active", revoked_at: null });
  });
});

// =================================================================================================
// Share links
// =================================================================================================

describe("investor links", () => {
  test("minting answers the token once, inside the URL's fragment, and keeps only its hash", async () => {
    const t0 = Date.now();
    const { res, body } = await mint(adminH, { label: "  Seed round deck  " });
    const t1 = Date.now();
    expect(res.status).toBe(201);
    expectPrivate(res);

    const { token, url, ...out } = body as InvestorLinkCreated;
    const origin = new URL(settings.frontend_url).origin;
    expect({
      tokenShaped: typeof token === "string" && TOKEN_SHAPE.test(token),
      inFragment: typeof url === "string" && url.includes("/investor#t="),
      urlIsTheLink: url === `${origin}/investor#t=${token}`,
    }).toEqual({ tokenShaped: true, inFragment: true, urlIsTheLink: true });

    expect(Object.keys(out).sort()).toEqual(LINK_KEYS);
    expect(out).toMatchObject({
      label: "Seed round deck",
      created_by_name: "Test Admin",
      status: "active",
      open_count: 0,
      revoked_at: null,
      last_opened_at: null,
    });
    const created = Date.parse(out.created_at);
    expect(created).toBeGreaterThanOrEqual(t0);
    expect(created).toBeLessThanOrEqual(t1);
    // Fourteen days unless asked otherwise.
    expect(Date.parse(out.expires_at) - created).toBe(14 * DAY);

    const [stored] = await sql.unsafe(`SELECT token_hash FROM investor_links WHERE id = $1`, [out.id]);
    expect({ hashOfTheToken: stored!.token_hash === sha256Hex(token) }).toEqual({ hashOfTheToken: true });

    const short = await mint(adminH, { label: "Three days", expires_in_days: 3 });
    expect(short.res.status).toBe(201);
    expect(Date.parse(short.body.expires_at) - Date.parse(short.body.created_at)).toBe(3 * DAY);
    const longest = await mint(adminH, { label: "y".repeat(120), expires_in_days: 90 });
    expect(longest.res.status).toBe(201);
    expect(Date.parse(longest.body.expires_at) - Date.parse(longest.body.created_at)).toBe(90 * DAY);
  });

  test("the list never carries a token or its hash, and puts the newest first", async () => {
    const first = await liveLink("First deck");
    const second = await liveLink("Second deck");
    const res = await get(`${BASE}/links`, { headers: adminH });
    expect(res.status).toBe(200);
    expectPrivate(res);

    const text = await res.text();
    expect({
      firstToken: text.includes(first.token),
      secondToken: text.includes(second.token),
      firstHash: text.includes(sha256Hex(first.token)),
      secondHash: text.includes(sha256Hex(second.token)),
      tokenKey: text.includes('"token":'),
      hashKey: text.includes("token_hash"),
    }).toEqual({
      firstToken: false,
      secondToken: false,
      firstHash: false,
      secondHash: false,
      tokenKey: false,
      hashKey: false,
    });

    const links = JSON.parse(text) as InvestorLinkOut[];
    for (const link of links) expect(Object.keys(link).sort()).toEqual(LINK_KEYS);
    const ids = links.map((l) => l.id);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
  });

  test("each look at /overview counts as one open; /funnel, /cohorts, an admin and a refusal do not", async () => {
    const { id, token } = await liveLink("Open counter");
    const h = tokenHeaders(token);

    const t0 = Date.now();
    await overview(h);
    expect(await listed(id)).toMatchObject({ open_count: 1 });
    await overview(h, "30d");
    const t1 = Date.now();
    const seen = await listed(id);
    expect(seen.open_count).toBe(2);
    expect(seen.last_opened_at).not.toBeNull();
    expect(Date.parse(seen.last_opened_at!)).toBeGreaterThanOrEqual(t0);
    expect(Date.parse(seen.last_opened_at!)).toBeLessThanOrEqual(t1);

    // A page asks for the funnel and the cohorts beside the overview: one visit, one open.
    for (const period of ["12m", "30d", "all"] as const) {
      await funnel(h, period);
      await cohorts(h, period);
    }
    expect(await listed(id)).toEqual(seen);

    await overview(adminH);
    expect(await listed(id)).toEqual(seen);

    expect((await post(`${BASE}/links/${id}/revoke`, { headers: adminH })).status).toBe(200);
    const refused = await get(`${BASE}/overview`, { headers: h });
    expect({ status: refused.status, body: await refused.json() }).toEqual({ status: 403, body: DENIED });
    expect(await listed(id)).toMatchObject({ open_count: 2, last_opened_at: seen.last_opened_at, status: "revoked" });
  });

  test("revoking twice is revoking once: the first moment stays", async () => {
    const { id } = await liveLink("Revoke twice");
    const once = await post(`${BASE}/links/${id}/revoke`, { headers: adminH });
    expect(once.status).toBe(200);
    expectPrivate(once);
    const first = (await once.json()) as InvestorLinkOut;
    expect(first).toMatchObject({ id, status: "revoked" });
    expect(first.revoked_at).not.toBeNull();

    await Bun.sleep(20);
    const twice = await post(`${BASE}/links/${id}/revoke`, { headers: adminH });
    expect(twice.status).toBe(200);
    expect(await twice.json()).toEqual(first);
    expect(await listed(id)).toEqual(first);

    // Past int4 too: no link can have such an id, and the database is not asked.
    for (const missing of ["2147483647", "99999999999", "0", "-1"]) {
      const res = await post(`${BASE}/links/${missing}/revoke`, { headers: adminH });
      expect({ missing, status: res.status, body: await res.json() }).toEqual({
        missing,
        status: 404,
        body: { detail: "Link not found" },
      });
    }
    const abc = await post(`${BASE}/links/abc/revoke`, { headers: adminH });
    expect(abc.status).toBe(422);
    expect(await abc.json()).toMatchObject({ detail: [{ type: "int_parsing", loc: ["path", "id"] }] });
  });

  test("only an admin mints, lists or revokes", async () => {
    const { id } = await liveLink("Admin only");
    const studentH = await headersFor(await testStudent());
    const teacherH = await headersFor(await testTeacher());
    const callers: [who: string, h: Auth, status: number, body: unknown][] = [
      ["student", studentH, 403, NOT_ADMIN],
      ["teacher", teacherH, 403, NOT_ADMIN],
      ["nobody", {}, 401, NOT_SIGNED_IN],
    ];
    for (const [who, h, status, body] of callers) {
      const minted = await mint(h, { label: "Not theirs to give" });
      expect({ who, status: minted.res.status, body: minted.res.status === 201 ? "minted" : minted.body }).toEqual({
        who,
        status,
        body,
      });
      const list = await get(`${BASE}/links`, { headers: h });
      expect({ who, status: list.status, body: await list.json() }).toEqual({ who, status, body });
      const revoke = await post(`${BASE}/links/${id}/revoke`, { headers: h });
      expect({ who, status: revoke.status, body: await revoke.json() }).toEqual({ who, status, body });
    }
    expect(await listed(id)).toMatchObject({ status: "active", revoked_at: null });
  });

  test("the label and the lifetime are checked", async () => {
    const cases: [json: Record<string, unknown>, type: string, loc: string[]][] = [
      [{ label: "   " }, "string_too_short", ["body", "label"]],
      [{ label: "x".repeat(121) }, "string_too_long", ["body", "label"]],
      [{ label: "Too long", expires_in_days: 91 }, "less_than_equal", ["body", "expires_in_days"]],
      [{ label: "Too short", expires_in_days: 0 }, "greater_than_equal", ["body", "expires_in_days"]],
      [{}, "missing", ["body", "label"]],
    ];
    for (const [json, type, loc] of cases) {
      const { res, body } = await mint(adminH, json);
      // Status first: were it a 201, the body would hold a token.
      expect({ json, status: res.status }).toEqual({ json, status: 422 });
      expect(body).toMatchObject({ detail: [{ type, loc }] });
    }
  });
});

// =================================================================================================
// Shape: every period, every endpoint
// =================================================================================================

describe("investor dashboard: the shape of every answer", () => {
  for (const period of INVESTOR_PERIODS) {
    test(`${period}: overview, funnel and cohorts parse, and their series line up with the window`, async () => {
      // Somebody active this month, so the current cohort has a member and a first month.
      const scholar = await pupil("shape");
      await finished(scholar.id, (await fullTest()).id, 1200, 1);
      const today = tDate(0);
      const current = today.slice(0, 7);

      const o = await overview(adminH, period);
      expect(Object.keys(o).sort()).toEqual(Object.keys(InvestorDashboardResponseSchema.shape).sort());
      expect(Object.keys(o.summary).sort()).toEqual(
        Object.keys(InvestorDashboardResponseSchema.shape.summary.shape).sort(),
      );
      expect(o).toMatchObject({ period, currency: "UZS", to: today, granularity: GRANULARITY[period] });
      if (period === "all") {
        expect(dayDiff(o.from, o.to)).toBeGreaterThanOrEqual(0);
      } else {
        const from = {
          "30d": tDate(-29),
          "90d": tDate(-89),
          ytd: `${today.slice(0, 4)}-01-01`,
          "12m": `${monthAfter(current, -11)}-01`,
        }[period];
        expect(o.from).toBe(from);
      }

      const dates = o.growth_series.map((p) => p.date);
      if (period === "30d") {
        expect(dates).toEqual(Array.from({ length: 30 }, (_, i) => tDate(i - 29)));
      } else if (period === "90d") {
        // Monday-first weeks: the first holds the window's first day, the last holds today.
        const first = dates[0]!;
        expect(new Date(`${first}T00:00:00Z`).getUTCDay()).toBe(1);
        expect(dayDiff(first, o.from)).toBeGreaterThanOrEqual(0);
        expect(dayDiff(first, o.from)).toBeLessThan(7);
        expect(dates.map((d) => dayDiff(first, d))).toEqual(dates.map((_, i) => 7 * i));
        expect(dayDiff(dates.at(-1)!, o.to)).toBeGreaterThanOrEqual(0);
        expect(dayDiff(dates.at(-1)!, o.to)).toBeLessThan(7);
      } else {
        expect(dates).toEqual(monthsBetween(o.from, o.to).map((m) => `${m}-01`));
      }

      const months = monthsBetween(o.from, o.to);
      expect(o.revenue_series.map((p) => p.month)).toEqual(months);
      expect(o.mrr_series.map((p) => p.month)).toEqual(months);
      expect(o.mrr_series.at(-1)!.mrr).toBe(o.summary.mrr);
      expect(o.summary.arr).toBe(o.summary.mrr * 12);
      for (const p of o.revenue_series) {
        expect({ month: p.month, bySource: sum(Object.values(p.by_source)), byMethod: sum(Object.values(p.by_method)) })
          .toEqual({ month: p.month, bySource: p.revenue, byMethod: p.revenue });
        expect(p.arpu).toBe(p.paying_users === 0 ? null : round0(p.revenue / p.paying_users));
      }

      const a = o.academic_impact;
      expect(a.score_growth_distribution.map((b) => [b.from, b.to, b.label])).toEqual(BINS);
      expect(sum(a.score_growth_distribution.map((b) => b.count))).toBe(a.students);
      if (a.students === 0) {
        expect([a.avg_initial_score, a.avg_current_score, a.mean_improvement, a.median_improvement]).toEqual([
          null,
          null,
          null,
          null,
        ]);
      }

      const s = o.summary;
      expect(s.score_sample).toBe(a.students);
      expect(s.avg_score_improvement).toBe(a.mean_improvement);
      expect(s.median_score_improvement).toBe(a.median_improvement);
      expect(s.paying_user_pct).toBe(s.total_users === 0 ? null : round1((s.active_subscribers / s.total_users) * 100));
      expect(s.stickiness_pct).toBe(s.mau === 0 ? null : round1((s.dau / s.mau) * 100));
      expect(o.engagement.completed_full_exams).toBeLessThanOrEqual(o.engagement.completed_exams);
      expect(o.funnel.conversion_rate).toBe(
        o.funnel.registered === 0 ? null : round1((o.funnel.paid_customer / o.funnel.registered) * 100),
      );

      const f = await funnel(adminH, period);
      expect(Object.keys(f).sort()).toEqual(Object.keys(InvestorFunnelResponseSchema.shape).sort());
      expect(f).toMatchObject({ period, from: o.from, to: o.to, ...o.funnel });

      const c = await cohorts(adminH, period);
      expect(Object.keys(c).sort()).toEqual(Object.keys(InvestorCohortsResponseSchema.shape).sort());
      expect(c.period).toBe(period);
      expect(c.cohorts.map((x) => x.month)).toEqual(months.slice(-12));
      for (const cohort of c.cohorts) {
        expect(cohort.retention).toHaveLength(12);
        cohort.retention.forEach((r, k) => {
          const unreached = cohort.size === 0 || monthAfter(cohort.month, k) > current;
          expect({ month: cohort.month, k, isNull: r === null }).toEqual({ month: cohort.month, k, isNull: unreached });
          if (r !== null) {
            expect(r).toBeGreaterThanOrEqual(0);
            expect(r).toBeLessThanOrEqual(100);
          }
        });
      }
      const last = c.cohorts.at(-1)!;
      expect(last.month).toBe(current);
      expect(last.size).toBeGreaterThanOrEqual(1);
      expect(last.retention[0]).toBeGreaterThan(0);
    });
  }
});

// =================================================================================================
// Reconciliation with the subscription page
// =================================================================================================

describe("investor dashboard: agrees with the subscription page", () => {
  /** The identities that hold whatever the database holds, on a fresh read of both pages. */
  async function reconciled(h: Auth) {
    clearInvestorCache();
    const m12 = await overview(h, "12m");
    const all = await overview(h, "all");
    const stats = await subscriptionStats(new Date());
    const by = stats.active.by_source;
    for (const o of [m12, all]) {
      expect({ period: o.period, active_subscribers: o.summary.active_subscribers }).toEqual({
        period: o.period,
        active_subscribers: by.payme + by.admin_panel + by.sheet,
      });
      expect({ period: o.period, free_grants: o.disclosures.free_grants }).toEqual({
        period: o.period,
        free_grants: by.admin_grant + by.other,
      });
      expect({ period: o.period, undated: o.disclosures.undated_revenue }).toEqual({
        period: o.period,
        undated: { count: stats.undated.count, sum: round0(stats.undated.revenue_sum / 100) },
      });
    }
    // All time is every tiyin the subscription page adds up, rounded the way that page is read.
    expect(all.summary.gross_revenue).toBe(Math.round(stats.total_revenue_sum / 100));
    return { m12, all, stats };
  }

  test("subscribers, free grants and all-time revenue are the subscription page's own", async () => {
    const before = await reconciled(adminH);

    // Payme: 99 000 so'm for 30 days.
    const payer = await pupil("payer");
    await setSubscription(payer.id, {
      plan: "BASIC",
      payment_provider: "payme",
      starts_at: at(-DAY),
      expires_at: at(29 * DAY),
    });
    await paymeOrder(payer.id, 9_900_000);
    // A panel sale: 700 000 over 60 days, two months at 350 000.
    const sold = await pupil("panel");
    const saleId = await panelRow({
      user_id: sold.id,
      email: sold.email,
      plan_name: "Standard",
      payment_method: "Naqd",
      amount_uzs: 700_000,
      starts_on: tDate(-5),
      ends_on: tDate(54),
      recorded_on: tDate(0),
    });
    await setSubscription(sold.id, {
      plan: "BASIC",
      payment_provider: "manual",
      payment_reference: `manual_sale:${saleId}`,
      starts_at: at(-5 * DAY),
      expires_at: at(55 * DAY),
    });
    // Access an admin granted, beside money that bought nothing here: a Payme order half a so'm
    // over, so the all-time total has a half to round.
    const granted = await pupil("grant");
    await setSubscription(granted.id, {
      plan: "PREMIUM",
      payment_provider: "manual",
      payment_reference: `admin:${admin.id}`,
      starts_at: at(-DAY),
      expires_at: at(30 * DAY),
    });
    await paymeOrder(granted.id, 1_000_050);
    // Access with nothing behind it at all.
    const other = await pupil("other");
    await setSubscription(other.id, { plan: "BASIC", payment_provider: "manual", expires_at: at(30 * DAY) });

    const after = await reconciled(adminH);
    for (const k of ["m12", "all"] as const) {
      const [b, a] = [before[k], after[k]];
      expect({
        k,
        mrr: a.summary.mrr - b.summary.mrr,
        active_subscribers: a.summary.active_subscribers - b.summary.active_subscribers,
        free_grants: a.disclosures.free_grants - b.disclosures.free_grants,
      }).toEqual({ k, mrr: 449_000, active_subscribers: 2, free_grants: 2 });
    }
    const t0 = before.stats.total_revenue_sum;
    expect(after.stats.total_revenue_sum - t0).toBe(80_900_050);
    expect(after.all.summary.gross_revenue - before.all.summary.gross_revenue).toBe(
      Math.round((t0 + 80_900_050) / 100) - Math.round(t0 / 100),
    );
  });
});

// =================================================================================================
// What fixtures add: every number a difference
// =================================================================================================

describe("investor dashboard: what a sale, a sitting and a sign-up add", () => {
  test("a Payme payer, sheet sales dated and undated, and a student's two full tests move exactly their numbers", async () => {
    const exam = await fullTest();
    const before = await measure(adminH);

    // A Payme payer: 99 000 so'm for 30 days, paid a minute ago.
    const payer = await pupil("payer");
    await setSubscription(payer.id, {
      plan: "BASIC",
      payment_provider: "payme",
      starts_at: at(-DAY),
      expires_at: at(29 * DAY),
    });
    await paymeOrder(payer.id, 9_900_000);
    // A dated sheet sale nobody has an account for: 600 000 over 91 days, three months at 200 000.
    await sheetRow({
      email: mail("sheet"),
      plan_name: "Standard",
      payment_method: "Naqd",
      amount_uzs: 600_000,
      starts_on: tDate(-10),
      ends_on: tDate(80),
      recorded_on: tDate(0),
    });
    // Two sales with no start and no date, each its own buyer (no account, e-mail or phone). A
    // plan the name does not identify is one month; premium is its amount at the list price.
    await sheetRow({ amount_uzs: 150_000, ends_on: tDate(40) });
    await sheetRow({ plan_name: "Premium", amount_uzs: 2_798_000, ends_on: tDate(40) });
    // A student on the free week with two full tests, 1100 then 1250, and a math-only sitting
    // after them that is not a full test's score.
    const scholar = await pupil("scholar");
    await setUser(scholar.id, { trial_redeemed_at: at(-HOUR) });
    await finished(scholar.id, exam.id, 1100, 3);
    await finished(scholar.id, exam.id, 1250, 2, "full");
    await finished(scholar.id, exam.id, 1400, 1, "math_only");

    const after = await measure(adminH);
    const month = tDate(0).slice(0, 7);

    for (const k of OVERVIEWS) {
      const [b, a] = [before[k], after[k]];
      expect({
        k,
        total_users: a.summary.total_users - b.summary.total_users,
        seats_unused: a.summary.seats_unused - b.summary.seats_unused,
        active_subscribers: a.summary.active_subscribers - b.summary.active_subscribers,
        mrr: a.summary.mrr - b.summary.mrr,
        arr: a.summary.arr - b.summary.arr,
        gross_revenue: a.summary.gross_revenue - b.summary.gross_revenue,
        mau: a.summary.mau - b.summary.mau,
        score_sample: a.summary.score_sample - b.summary.score_sample,
      }).toEqual({
        k,
        total_users: 2,
        seats_unused: 0,
        active_subscribers: 4,
        // 99 000 + 200 000 + 150 000 + 1 399 000
        mrr: 1_848_000,
        arr: 22_176_000,
        // Cash in the window: the Payme order and the dated row. All time adds the undated two.
        gross_revenue: k === "all" ? 3_647_000 : 699_000,
        mau: 1,
        score_sample: 1,
      });

      expect({
        k,
        unwindowed: {
          count: a.disclosures.unwindowed_ledger.count - b.disclosures.unwindowed_ledger.count,
          sum: a.disclosures.unwindowed_ledger.sum - b.disclosures.unwindowed_ledger.sum,
        },
        undated: {
          count: a.disclosures.undated_revenue.count - b.disclosures.undated_revenue.count,
          sum: a.disclosures.undated_revenue.sum - b.disclosures.undated_revenue.sum,
        },
        free_grants: a.disclosures.free_grants - b.disclosures.free_grants,
      }).toEqual({
        k,
        unwindowed: { count: 2, sum: 2_948_000 },
        undated: { count: 2, sum: 2_948_000 },
        free_grants: 0,
      });

      // Both sign-ups; the scholar sat a mock and started the free week; the payer paid.
      expect({ k, ...funnelMoved(b.funnel, a.funnel) }).toEqual({
        k,
        visitors_unchanged: true,
        registered: 2,
        attempted_mock: 1,
        activated_trial: 1,
        paid_customer: 1,
      });

      // First 1100, latest full 1250: one student, +150, in the "150 to 200" bin.
      const [ba, aa] = [b.academic_impact, a.academic_impact];
      expect({
        k,
        students: aa.students - ba.students,
        bins: aa.score_growth_distribution.map((bin, i) => bin.count - ba.score_growth_distribution[i]!.count),
      }).toEqual({ k, students: 1, bins: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0] });
      if (ba.students === 0) {
        expect(aa).toMatchObject({
          avg_initial_score: 1100,
          avg_current_score: 1250,
          mean_improvement: 150,
          median_improvement: 150,
        });
        expect(a.summary).toMatchObject({ avg_score_improvement: 150, median_score_improvement: 150 });
      }

      // All three sittings finished; two of them full tests. No module recorded a time, so the
      // average minutes have nothing new to average.
      expect({
        k,
        completed_exams: a.engagement.completed_exams - b.engagement.completed_exams,
        completed_full_exams: a.engagement.completed_full_exams - b.engagement.completed_full_exams,
        minutes_unchanged: a.engagement.avg_full_exam_minutes === b.engagement.avg_full_exam_minutes,
      }).toEqual({ k, completed_exams: 3, completed_full_exams: 2, minutes_unchanged: true });

      // Everything happened today: only the last bucket of the growth series moves.
      const [bg, ag] = [b.growth_series.at(-1)!, a.growth_series.at(-1)!];
      expect({ k, date: ag.date, new_users: ag.new_users - bg.new_users, mau: ag.mau - bg.mau }).toEqual({
        k,
        date: bg.date,
        new_users: 2,
        mau: 1,
      });
      expect(a.growth_series.slice(0, -1)).toEqual(b.growth_series.slice(0, -1));

      // This month's cash: Payme's 99 000 and the dated row's 600 000 in cash, from two people.
      const [br, ar] = [b.revenue_series.at(-1)!, a.revenue_series.at(-1)!];
      expect({
        k,
        month: ar.month,
        revenue: ar.revenue - br.revenue,
        paying_users: ar.paying_users - br.paying_users,
        source: {
          payme: ar.by_source.payme - br.by_source.payme,
          admin_panel: ar.by_source.admin_panel - br.by_source.admin_panel,
          sheet: ar.by_source.sheet - br.by_source.sheet,
        },
        method: {
          payme: ar.by_method.payme - br.by_method.payme,
          cash: ar.by_method.cash - br.by_method.cash,
          card: ar.by_method.card - br.by_method.card,
          bank: ar.by_method.bank - br.by_method.bank,
          other: ar.by_method.other - br.by_method.other,
        },
      }).toEqual({
        k,
        month,
        revenue: 699_000,
        paying_users: 2,
        source: { payme: 99_000, admin_panel: 0, sheet: 600_000 },
        method: { payme: 99_000, cash: 600_000, card: 0, bank: 0, other: 0 },
      });
      expect(a.revenue_series.slice(0, -1)).toEqual(b.revenue_series.slice(0, -1));

      // Today's point is today's MRR. An earlier month's end can only have gained a sale that
      // reaches back to it, never lost one.
      expect(a.mrr_series.at(-1)!.mrr).toBe(a.summary.mrr);
      a.mrr_series.slice(0, -1).forEach((p, i) => {
        expect({ month: p.month, notLower: p.mrr >= b.mrr_series[i]!.mrr }).toEqual({ month: p.month, notLower: true });
      });
    }

    for (const k of ["f12", "f30"] as const) {
      expect({ k, ...funnelMoved(before[k], after[k]) }).toEqual({
        k,
        visitors_unchanged: true,
        registered: 2,
        attempted_mock: 1,
        activated_trial: 1,
        paid_customer: 1,
      });
    }
    const [bc, ac] = [before.c12.cohorts.at(-1)!, after.c12.cohorts.at(-1)!];
    expect({ month: ac.month, size: ac.size - bc.size }).toEqual({ month, size: 2 });
  });

  test("the funnel finds a sheet sale's buyer by account, by e-mail in any case, and by phone however typed", async () => {
    const before = await measure(adminH);

    const byAccount = await pupil("by-account");
    const byEmail = await pupil("by-email");
    const byPhone = await pupil("by-phone");
    const nine = randomPhone();
    await setUser(byPhone.id, { phone: spoken(nine) });
    await pupil("unmatched");
    // Long over, all three: a buyer is a paying customer for good.
    const sale = { plan_name: "Standard", amount_uzs: 359_000, ends_on: tDate(-100) };
    await sheetRow({ ...sale, user_id: byAccount.id });
    await sheetRow({ ...sale, email: byEmail.email.toUpperCase() });
    await sheetRow({ ...sale, phone: nine });

    const after = await measure(adminH);
    for (const [k, b, a] of [
      ["m12", before.m12.funnel, after.m12.funnel],
      ["d30", before.d30.funnel, after.d30.funnel],
      ["f12", before.f12, after.f12],
      ["f30", before.f30, after.f30],
    ] as const) {
      expect({ k, ...funnelMoved(b, a) }).toEqual({
        k,
        visitors_unchanged: true,
        registered: 4,
        attempted_mock: 0,
        activated_trial: 0,
        paid_customer: 3,
      });
    }
  });

  test("a preview account changes nothing, and a generated seat only seats_unused until it is used", async () => {
    const exam = await fullTest();
    const before = await measure(adminH);

    // The team's preview account, as busy as a real pupil.
    const preview = await pupil("preview", { is_preview: true });
    await setUser(preview.id, { trial_redeemed_at: at(-HOUR) });
    await finished(preview.id, exam.id, 1000, 3);
    await finished(preview.id, exam.id, 1200, 2);
    // A seat a school was issued and nobody has signed into.
    const seat = await pupil("seat");
    await issueSeats([seat.email]);

    const after = await measure(adminH);
    /** An overview less the two things allowed to differ: when it was computed, and the seats. */
    const strip = (o: InvestorDashboardResponse) => ({
      ...o,
      generated_at: "",
      summary: { ...o.summary, seats_unused: 0 },
    });
    for (const k of OVERVIEWS) {
      expect({ k, seats_unused: after[k].summary.seats_unused - before[k].summary.seats_unused }).toEqual({
        k,
        seats_unused: 1,
      });
      expect(strip(after[k])).toEqual(strip(before[k]));
    }
    expect({ ...after.f12, generated_at: "" }).toEqual({ ...before.f12, generated_at: "" });
    expect({ ...after.f30, generated_at: "" }).toEqual({ ...before.f30, generated_at: "" });
    expect({ ...after.c12, generated_at: "" }).toEqual({ ...before.c12, generated_at: "" });

    // Signed into once, the seat is a pupil like any other. Only last_login_at is set here, and that
    // alone is not activity: a sign-in counts through the refresh token it mints.
    await setUser(seat.id, { last_login_at: new Date().toISOString() });
    const used = await measure(adminH);
    for (const k of OVERVIEWS) {
      const [b, u] = [before[k], used[k]];
      expect({
        k,
        total_users: u.summary.total_users - b.summary.total_users,
        seats_unused: u.summary.seats_unused - b.summary.seats_unused,
        mau: u.summary.mau - b.summary.mau,
        registered: u.funnel.registered - b.funnel.registered,
        new_users: u.growth_series.at(-1)!.new_users - b.growth_series.at(-1)!.new_users,
      }).toEqual({ k, total_users: 1, seats_unused: 0, mau: 0, registered: 1, new_users: 1 });
    }
    expect(used.f12.registered - before.f12.registered).toBe(1);
    expect(used.f30.registered - before.f30.registered).toBe(1);
    expect(used.c12.cohorts.at(-1)!.size - before.c12.cohorts.at(-1)!.size).toBe(1);
  });
});

// =================================================================================================
// The memo
// =================================================================================================

describe("investor dashboard: the fifteen-minute memo", () => {
  test("a repeat read is the memo's: the same generated_at, answered at once", async () => {
    const first = await overview(adminH, "12m");
    const t0 = performance.now();
    const second = await overview(adminH, "12m");
    const elapsed = performance.now() - t0;
    expect(second.generated_at).toBe(first.generated_at);
    expect(elapsed).toBeLessThan(300);

    // The default period is the same entry, and so is a link holder's read: the answer does not
    // depend on who asked.
    expect((await overview(adminH)).generated_at).toBe(first.generated_at);
    const { token } = await liveLink("Memo check");
    expect((await overview(tokenHeaders(token), "12m")).generated_at).toBe(first.generated_at);

    // Each endpoint and period is an entry of its own.
    const f = await funnel(adminH, "12m");
    expect((await funnel(adminH, "12m")).generated_at).toBe(f.generated_at);
    const d30 = await overview(adminH, "30d");
    expect(Date.parse(d30.generated_at)).toBeGreaterThan(Date.parse(first.generated_at));

    clearInvestorCache();
    const fresh = await overview(adminH, "12m");
    expect(Date.parse(fresh.generated_at)).toBeGreaterThan(Date.parse(first.generated_at));
  });
});
