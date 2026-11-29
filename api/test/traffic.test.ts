/**
 * The daily visitor counter — middleware/traffic.ts and GET /analytics/admin/traffic.
 *
 * There is no Python original: nothing in FastAPI ever counted an anonymous visitor, which is
 * the whole reason this exists.
 *
 * Two things about the harness. `app.request()` has no socket, so `peerAddress()` is null and
 * the middleware skips the request — that is deliberate, and it is why every request here that
 * is meant to be counted carries an `x-forwarded-for`. And because the peer is not private,
 * `clientIp` refuses to trust that header and every fixture visitor shares the IP `unknown`;
 * the user-agent is what separates them, which is exactly the pairing the hash is built on.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { sql as rawSql } from "../src/db/client";
import {
  flushTraffic,
  reportDay,
  resetTraffic,
  trafficBufferSize,
} from "../src/middleware/traffic";
import {
  PASSWORD,
  app,
  authHeaders,
  cleanup,
  del,
  get,
  testAdmin,
  testStudent,
  tokenFor,
} from "./helpers";

/** Everything this file writes to site_visits happened after this instant. */
const startedAt = new Date().toISOString();

type VisitRow = {
  day: string;
  visitor_hash: string;
  user_id: number | null;
  is_bot: boolean;
  client: string;
  hits: number;
};

/** A counted request: a browser-ish user-agent plus the proxy header that clears the test hook. */
const visit = (path: string, ua: string, headers: Record<string, string> = {}) =>
  get(path, { headers: { "user-agent": ua, "x-forwarded-for": "203.0.113.5", ...headers } });

async function rowsSinceStart(): Promise<VisitRow[]> {
  return rawSql<VisitRow[]>`
    SELECT day::text AS day, visitor_hash, user_id, is_bot, client, hits
    FROM site_visits WHERE first_seen_at >= ${startedAt}
    ORDER BY visitor_hash
  `;
}

async function dropTestRows(): Promise<void> {
  await rawSql`DELETE FROM site_visits WHERE first_seen_at >= ${startedAt}`;
}

beforeEach(async () => {
  resetTraffic();
  await dropTestRows();
  await cleanup();
});

afterAll(async () => {
  resetTraffic();
  await dropTestRows();
  await cleanup();
});

// -----------------------------------------------------------------------------------------------
// The recorder
// -----------------------------------------------------------------------------------------------

describe("middleware/traffic — what gets counted", () => {
  test("an ordinary request buffers one visitor", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    expect(trafficBufferSize()).toBe(1);
  });

  test("the same visitor twice is one row with two hits", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    expect(trafficBufferSize()).toBe(1);

    expect(await flushTraffic()).toBe(1);
    const rows = await rowsSinceStart();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.hits).toBe(2);
  });

  test("a different user-agent is a different visitor", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-b");
    expect(trafficBufferSize()).toBe(2);
  });

  test("a request with no socket and no proxy header is ignored — the harness hook", async () => {
    await get("/analytics/public/stats", { headers: { "user-agent": "Mozilla/5.0 bun-visitor-a" } });
    expect(trafficBufferSize()).toBe(0);
  });

  test("/health, assets and OPTIONS are not visitors", async () => {
    const headers = { "user-agent": "Mozilla/5.0 bun-visitor-a", "x-forwarded-for": "203.0.113.5" };
    await app.request("/health", { headers });
    await app.request("/main-ABCDEF.js", { headers });
    await app.request("/favicon.ico", { headers });
    await app.request("/api/v1/analytics/public/stats", { method: "OPTIONS", headers });
    expect(trafficBufferSize()).toBe(0);
  });

  test("a crawler is recorded but flagged, and an empty user-agent counts as one", async () => {
    await visit("/analytics/public/stats", "Googlebot/2.1 (+http://www.google.com/bot.html)");
    await visit("/analytics/public/stats", "");
    expect(trafficBufferSize()).toBe(2);

    await flushTraffic();
    const rows = await rowsSinceStart();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.is_bot)).toBe(true);
  });

  test("the Expo app is recorded as mobile, a browser as web", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await visit("/analytics/public/stats", "okhttp/4.9.2 Expo");
    await flushTraffic();

    const clients = (await rowsSinceStart()).map((r) => r.client).sort();
    expect(clients).toEqual(["mobile", "web"]);
  });

  test("a signed-in request attaches the user id; an anonymous one does not", async () => {
    const student = await testStudent();
    const token = await tokenFor(student);

    await visit("/analytics/me", "Mozilla/5.0 bun-visitor-signed", authHeaders(token));
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-anon");
    await flushTraffic();

    const rows = await rowsSinceStart();
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.user_id === student.id)).toHaveLength(1);
    expect(rows.filter((r) => r.user_id === null)).toHaveLength(1);
  });

  test("the day is a Tashkent day, and it is the one written to the row", async () => {
    expect(reportDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    expect((await rowsSinceStart())[0]!.day).toBe(reportDay());
  });
});

// -----------------------------------------------------------------------------------------------
// The flush
// -----------------------------------------------------------------------------------------------

describe("middleware/traffic — flushing", () => {
  test("flushing empties the buffer and a second flush is a no-op", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    expect(await flushTraffic()).toBe(1);
    expect(trafficBufferSize()).toBe(0);
    expect(await flushTraffic()).toBe(0);
  });

  test("two flushes of the same visitor add up instead of colliding", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();

    const rows = await rowsSinceStart();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.hits).toBe(3);
  });

  test("a hash is stable within a day and reveals nothing", async () => {
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    const first = (await rowsSinceStart())[0]!.visitor_hash;

    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    const rows = await rowsSinceStart();

    expect(rows).toHaveLength(1);
    expect(rows[0]!.visitor_hash).toBe(first);
    expect(first).toHaveLength(64);
    expect(first).not.toContain("203.0.113.5");
  });

  test("signing in later fills the id in, and never overwrites one", async () => {
    const student = await testStudent();
    const token = await tokenFor(student);

    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    expect((await rowsSinceStart())[0]!.user_id).toBeNull();

    await visit("/analytics/me", "Mozilla/5.0 bun-visitor-a", authHeaders(token));
    await flushTraffic();
    expect((await rowsSinceStart())[0]!.user_id).toBe(student.id);

    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();
    expect((await rowsSinceStart())[0]!.user_id).toBe(student.id);
  });

  // The request that closes an account is itself a counted, signed-in visit, recorded after the
  // handler has deleted the row it names. Written as-is it fails site_visits' foreign key, and the
  // failure took every other visitor in the same flush down with it.
  test("an account closed since its visit is counted anonymously, and the rest of the batch survives", async () => {
    const student = await testStudent();
    const token = await tokenFor(student);

    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-bystander");
    const res = await del("/users/me", {
      json: { password: PASSWORD },
      headers: { ...authHeaders(token), "user-agent": "Mozilla/5.0 bun-visitor-leaving", "x-forwarded-for": "203.0.113.5" },
    });
    expect(res.status).toBe(204);

    expect(await flushTraffic()).toBe(2);
    const rows = await rowsSinceStart();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.user_id === null)).toBe(true);
  });
});

// -----------------------------------------------------------------------------------------------
// The route
// -----------------------------------------------------------------------------------------------

describe("GET /analytics/admin/traffic", () => {
  test("students and anonymous callers are refused", async () => {
    const student = await testStudent();
    expect((await get("/analytics/admin/traffic")).status).toBe(401);
    expect(
      (await get("/analytics/admin/traffic", { headers: authHeaders(await tokenFor(student)) }))
        .status,
    ).toBe(403);
  });

  test("returns one entry per day, newest last, in the reporting timezone", async () => {
    const admin = await testAdmin();
    const res = await get("/analytics/admin/traffic?days=14", {
      headers: authHeaders(await tokenFor(admin)),
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.period_days).toBe(14);
    expect(body.timezone).toBe("Asia/Tashkent");
    expect(body.daily).toHaveLength(14);
    expect(body.daily[13].date).toBe(reportDay());
    expect(body.daily[0].date < body.daily[13].date).toBe(true);
  });

  test("thirty days is the default", async () => {
    const admin = await testAdmin();
    const body = await (
      await get("/analytics/admin/traffic", { headers: authHeaders(await tokenFor(admin)) })
    ).json();
    expect(body.period_days).toBe(30);
    expect(body.daily).toHaveLength(30);
  });

  test("days is validated the way FastAPI validates it", async () => {
    const admin = await testAdmin();
    const headers = authHeaders(await tokenFor(admin));
    for (const q of ["?days=abc", "?days=1", "?days=400", "?days=7.5"]) {
      expect((await get(`/analytics/admin/traffic${q}`, { headers })).status).toBe(422);
    }
  });

  test("counted traffic shows up, and the student rollup is present", async () => {
    const admin = await testAdmin();
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-b");
    await visit("/analytics/public/stats", "Googlebot/2.1");
    await flushTraffic();

    const body = await (
      await get("/analytics/admin/traffic?days=7", { headers: authHeaders(await tokenFor(admin)) })
    ).json();

    expect(body.counting_since).not.toBeNull();
    const todayRow = body.daily[body.daily.length - 1];
    expect(todayRow.date).toBe(reportDay());
    // The crawler is in the table but out of the headline.
    expect(todayRow.visitors).toBeGreaterThanOrEqual(2);
    expect(todayRow.anonymous).toBe(todayRow.visitors - todayRow.signed_in);
    expect(body.visitors.bots_excluded).toBeGreaterThanOrEqual(1);
    expect(body.visitors.today).toBe(todayRow.visitors);

    expect(typeof body.students.total).toBe("number");
    expect(body.students.dormant_30d).toBe(
      Math.max(0, body.students.total - body.students.active_30d),
    );
    expect(body.clients.web).toBeGreaterThanOrEqual(2);
  });

  test("a day before counting began is null, not zero", async () => {
    const admin = await testAdmin();
    await visit("/analytics/public/stats", "Mozilla/5.0 bun-visitor-a");
    await flushTraffic();

    const body = await (
      await get("/analytics/admin/traffic?days=365", { headers: authHeaders(await tokenFor(admin)) })
    ).json();

    const before = body.daily.filter((d: { date: string }) => d.date < body.counting_since);
    // Only meaningful if this database has been counting for less than a year, which it has.
    if (before.length > 0) {
      expect(before.every((d: { visitors: number | null }) => d.visitors === null)).toBe(true);
    }
    // The derived series is populated across the whole window regardless.
    expect(
      body.daily.every((d: { active_students: number }) => typeof d.active_students === "number"),
    ).toBe(true);
  });
});
