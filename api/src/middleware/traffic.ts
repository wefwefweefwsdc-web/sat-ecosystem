/**
 * The daily visitor counter.
 *
 * The ask was "how many people came to the site in a day, signed in or not, and how many of the
 * registered students actually use it". The second half is derivable from tables we already
 * write (see `GET /analytics/admin/traffic`); the first half is not — nothing in this platform
 * has ever recorded a visit by somebody who is not logged in, so anonymous traffic is simply
 * invisible today. This middleware is the smallest thing that makes it visible.
 *
 * What it records: one row per (day, visitor) in `site_visits`, where a "visitor" is
 * `sha256(that day's salt || ip || user-agent)`. No cookie, no third-party script, nothing
 * served to the browser at all, and the raw IP is never stored. The salt is random per day, so
 * the same person on two days hashes to two unrelated values and nobody — us included — can
 * follow one visitor across the calendar. Dropping a day's salt (retention) makes that day's
 * rows permanently unattributable.
 *
 * Two properties matter more than the numbers do:
 *
 *  1. `record()` touches no database and awaits nothing. It writes into an in-memory Map and
 *     returns. This middleware sits in front of every request on the platform, including a
 *     student submitting an exam module, and it must never be the reason one of those is slow
 *     or fails. Everything that can throw is inside a try/catch whose catch is empty on purpose.
 *  2. The flush is one batched UPSERT on a timer, off the request path entirely, and it stops
 *     itself permanently if its unique index is missing rather than raising on every tick.
 */
import type { MiddlewareHandler } from "hono";
import { settings } from "../config";
import { sql } from "../db/client";
import { sha256Hex, tokenUrlsafe } from "../lib/hash";
import { peerAddress } from "../lib/request";
import { clientIp } from "./rateLimit";
import type { DbUser } from "./auth";

/**
 * The calendar these numbers are reported in. Uzbekistan is UTC+5 with no daylight saving, but
 * this goes through Intl rather than a hardcoded offset so it stays correct if that ever changes.
 *
 * It deliberately differs from `/analytics/admin/trends`, which buckets by UTC day. A UTC
 * boundary falls at 05:00 in Tashkent, which would split a normal evening's traffic across two
 * dates on a page whose entire point is "how many people came today".
 */
export const REPORT_TZ = "Asia/Tashkent";

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` in the reporting timezone. en-CA is ISO-ordered, which is why it is the locale. */
export function reportDay(at: Date = new Date()): string {
  return dayFormatter.format(at);
}

/**
 * Paths whose only purpose is to be fetched by a page that was already counted, or that are not
 * a visitor at all:
 *
 *  - `/health`                    the Railway probe, several times a minute, forever
 *  - `/static/*`                  images and uploads
 *  - a path with a file extension every hashed Angular bundle, favicon, source map
 *  - the Telegram webhook         Telegram's servers, not a person
 *  - the Payme JSON-RPC callback  ditto, and the one route where a stray millisecond is money
 *  - the OCR progress socket      one upgrade that then lives for minutes
 *  - OPTIONS                      the preflight for a request that gets counted itself
 */
const EXACT_SKIP = new Set([
  "/health",
  "/api/v1/telegram/webhook",
  "/api/v1/payments/payme",
  "/api/v1/payments/multicard/callback",
  "/api/v1/payments/multicard/webhook",
]);
const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i;

/** A first pass, not a security control: it keeps the obvious robots out of the headline. */
const BOT_UA =
  /(bot|crawl|spider|slurp|bing|yandex|baidu|duckduck|facebookexternalhit|whatsapp|telegram|preview|monitor|uptime|pingdom|semrush|ahrefs|curl|wget|python-requests|go-http|java\/|headless|lighthouse|phantom)/i;

/** The Expo app talks to this same API. Without this it would be reported as web traffic. */
const MOBILE_UA = /(Expo|okhttp|CFNetwork|Dalvik|Android.*Version\/)/i;

type Bucket = {
  day: string;
  ip: string;
  ua: string;
  user_id: number | null;
  is_bot: boolean;
  client: string;
  hits: number;
};

/**
 * Keyed by `day|ip|ua`, hashed only at flush time. Holding the raw pair for at most one flush
 * interval is the same exposure the rate limiter already has (it keeps a live IP list in memory
 * by design), and it is what lets `record()` stay synchronous: hashing here would mean fetching
 * the day's salt from Postgres on the request path.
 */
const buffer = new Map<string, Bucket>();

/**
 * A ceiling, because this Map is the one thing here that could grow without bound — a burst of
 * unique IPs between two flushes would otherwise be unbounded memory. 50k distinct visitors in
 * 60 seconds is far beyond anything this platform sees; past it we count the loss and say so in
 * the log rather than pretending the number is complete.
 */
const MAX_BUFFER = 50_000;
let dropped = 0;

export function trafficStats(): MiddlewareHandler {
  return async (c, next) => {
    try {
      await next();
    } finally {
      try {
        record(c);
      } catch {
        // A counter must never turn a served request into a failed one.
      }
    }
  };
}

function record(c: Parameters<MiddlewareHandler>[0]): void {
  if (!settings.traffic_stats) return;
  if (c.req.method === "OPTIONS") return;

  const path = c.req.path;
  if (EXACT_SKIP.has(path)) return;
  if (path.startsWith("/static/")) return;
  if (path.startsWith("/api/v1/ocr/jobs/") && path.endsWith("/ws")) return;
  if (HAS_EXTENSION.test(path)) return;

  const headers = c.req.raw.headers;
  const peer = peerAddress(c);
  // `app.request()` in the test suites has no socket and sends no proxy header. Without this,
  // every suite would pile thousands of rows under one hash and the flusher would write them.
  if (peer === null && !headers.get("x-forwarded-for") && !headers.get("cf-connecting-ip")) return;

  const ip = clientIp(peer ?? "unknown", headers);
  const ua = (headers.get("user-agent") ?? "").slice(0, 300);

  // Set by currentUser/activeUser/requireRoles on this same Context, and already run by the time
  // this executes (we are in the `finally` of `await next()`). The app is a plain `new Hono()`,
  // so the variable is not in this middleware's type — hence the cast.
  const user = c.get("user" as never) as DbUser | undefined;

  const day = reportDay();
  const key = day + "|" + ip + "|" + ua;
  const existing = buffer.get(key);
  if (existing) {
    existing.hits += 1;
    // Somebody who signs in mid-session started the day anonymous. The first id we see claims
    // the row; the flush's COALESCE keeps whatever the stored row already had.
    if (existing.user_id === null && user) existing.user_id = user.id;
    return;
  }

  if (buffer.size >= MAX_BUFFER) {
    dropped += 1;
    return;
  }

  buffer.set(key, {
    day,
    ip,
    ua,
    user_id: user?.id ?? null,
    is_bot: ua === "" || BOT_UA.test(ua),
    client: MOBILE_UA.test(ua) ? "mobile" : "web",
    hits: 1,
  });
}

// ---------------------------------------------------------------------------------------------
// Salts
// ---------------------------------------------------------------------------------------------

const saltCache = new Map<string, string>();

/**
 * Read-or-create, and the create races: two containers flushing at once both insert. The
 * `ON CONFLICT DO NOTHING` followed by a read means the loser adopts the winner's salt rather
 * than hashing the same day two different ways.
 */
async function saltFor(day: string): Promise<string> {
  const cached = saltCache.get(day);
  if (cached) return cached;

  await sql`
    INSERT INTO site_visit_salts (day, salt) VALUES (${day}, ${tokenUrlsafe(32)})
    ON CONFLICT (day) DO NOTHING
  `;
  const rows = await sql<{ salt: string }[]>`SELECT salt FROM site_visit_salts WHERE day = ${day}`;
  const salt = rows[0]!.salt;

  saltCache.set(day, salt);
  // Yesterday's salt is still wanted for a flush that straddles midnight; nothing older is.
  if (saltCache.size > 3) {
    const stale = [...saltCache.keys()].sort().slice(0, saltCache.size - 3);
    for (const key of stale) saltCache.delete(key);
  }
  return salt;
}

// ---------------------------------------------------------------------------------------------
// Flush
// ---------------------------------------------------------------------------------------------

let flushing = false;
let disabled = false;

/**
 * Drain the buffer into one UPSERT. Exported for the shutdown path and for the tests. It takes
 * the buffer first, so a request that arrives mid-flush lands in the next batch instead of being
 * counted twice or lost.
 */
export async function flushTraffic(): Promise<number> {
  if (disabled || flushing || buffer.size === 0) return 0;
  flushing = true;
  const batch = [...buffer.values()];
  buffer.clear();

  if (dropped > 0) {
    console.warn(`[traffic] buffer full - ${dropped} visitor(s) not counted since the last flush`);
    dropped = 0;
  }

  try {
    const rows: {
      day: string;
      visitor_hash: string;
      user_id: number | null;
      is_bot: boolean;
      client: string;
      hits: number;
    }[] = [];

    for (const b of batch) {
      const salt = await saltFor(b.day);
      rows.push({
        day: b.day,
        visitor_hash: sha256Hex(salt + "|" + b.ip + "|" + b.ua),
        user_id: b.user_id,
        is_bot: b.is_bot,
        client: b.client,
        hits: b.hits,
      });
    }

    // An id in the buffer can name an account that no longer exists. The DELETE /users/me that
    // closes one is itself a counted, signed-in visit, recorded after the handler removed the row,
    // and staff delete accounts too. ON DELETE SET NULL covers the rows already written, not a row
    // inserted afterwards. That insert fails the foreign key and takes the whole batch with it.
    // So a gone account is counted as the anonymous visit it now is. An account deleted in the
    // instant between this read and the insert still costs one flush; locking users for a visitor
    // counter would cost more. One bound parameter per id, at most MAX_BUFFER of them, under the
    // 65535 limit.
    const ids = [...new Set(rows.flatMap((r) => (r.user_id === null ? [] : [r.user_id])))];
    if (ids.length > 0) {
      const live = await sql<{ id: number }[]>`SELECT id FROM users WHERE id IN ${sql(ids)}`;
      const exists = new Set(live.map((r) => r.id));
      for (const r of rows) if (r.user_id !== null && !exists.has(r.user_id)) r.user_id = null;
    }

    // postgres.js's `sql(rows, ...columns)` helper, which expands to a multi-row VALUES with one
    // bound parameter per cell and types each one from the JS value it holds.
    //
    // The obvious alternative — one `UNNEST($1::date[], …)` through `sql.unsafe` — does not
    // survive this driver: it types a parameter from the array's first element, so a JS boolean
    // array arrives as a scalar `bool` and `$n::bool[]` fails outright.
    //
    // Chunked because Postgres allows 65535 bound parameters in one statement and this is six
    // per row. 5,000 rows is a tenth of that and far above any realistic minute of traffic.
    const CHUNK = 5_000;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const slice = rows.slice(i, i + CHUNK);
      await sql`
        INSERT INTO site_visits ${sql(slice, "day", "visitor_hash", "user_id", "is_bot", "client", "hits")}
        ON CONFLICT (day, visitor_hash) DO UPDATE
           SET hits         = site_visits.hits + EXCLUDED.hits,
               last_seen_at = now(),
               user_id      = COALESCE(site_visits.user_id, EXCLUDED.user_id)
      `;
    }
    return batch.length;
  } catch (error) {
    // This runs on a timer with nobody holding the promise, so an escape here is an unhandled
    // rejection — which under Bun can take the process down. A visitor counter is never worth
    // that. `42P10` is "no unique or exclusion constraint matching the ON CONFLICT
    // specification" and `42P01` is "undefined table": the migration runner logs and continues
    // past a statement that could not take its lock (db/migrate.ts), so in that case every
    // future tick would fail identically. Stop rather than shout once a minute forever.
    const code = (error as { code?: string } | null)?.code;
    if (code === "42P10" || code === "42P01") {
      disabled = true;
      console.error(`[traffic] disabled: site_visits is not ready (${code}). Re-run migrations.`);
    } else {
      console.error("[traffic] flush failed", error);
    }
    return 0;
  } finally {
    flushing = false;
  }
}

/** Started from index.ts beside the rate-limit sweeper; unref'd so it never holds the process. */
export function startTrafficFlusher(intervalMs = 60_000) {
  const timer = setInterval(() => {
    void flushTraffic();
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/** Test hooks. */
export function resetTraffic(): void {
  buffer.clear();
  saltCache.clear();
  dropped = 0;
  disabled = false;
}

export function trafficBufferSize(): number {
  return buffer.size;
}
