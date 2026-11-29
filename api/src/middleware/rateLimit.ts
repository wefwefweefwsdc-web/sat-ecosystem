/**
 * Port of backend/app/middleware/rate_limit.py: 60 requests / minute, in-memory sliding
 * window, same headers and body.
 *
 * One deliberate departure from the Python. The bucket is keyed on the *signed-in user* when
 * the request carries a valid access token, and only falls back to the client IP when it does
 * not. A school computer lab is one NAT address: thirty pupils sitting a mock test behind it
 * share one IP, and an SAT module saves an answer per question, so an IP-only bucket hands
 * out 429s mid-exam. Signed-out traffic — /auth/login, /auth/register — is still IP-keyed, so
 * brute-force protection is unchanged.
 */
import type { Context, MiddlewareHandler } from "hono";
import { settings } from "../config";
import { subjectOf } from "../lib/jwt";
import { peerAddress } from "../lib/request";

const WINDOW_MS = 60_000;

/**
 * `/api/v1/payments/payme` is here for the same reason middleware/traffic.ts:68-72 skips it,
 * and it is not a convenience. Payme signs its callbacks with HTTP `Basic`, and bucketKey
 * below only upgrades to a per-user bucket on `Bearer ` — so every callback from every one of
 * their servers shares the single `ip:` bucket. Over the limit the answer is a 429 carrying
 * `{"detail": …}`, which is not a JSON-RPC envelope: Payme reads a non-200 or an unparseable
 * body as a broken merchant, and their certification suite arrives in bursts. The route
 * authenticates every request against PAYME_KEY before it does anything (routes.ts:274), so
 * an unauthenticated flood still costs one constant-time compare and nothing else.
 */
const EXCLUDED = new Set([
  "/health",
  "/api/v1/docs",
  "/api/v1/openapi.json",
  "/api/v1/payments/payme",
  // RevenueCat's webhook, for the same reason: a burst of store events from their servers
  // shares one IP bucket, and every one is authenticated before it does anything.
  "/api/v1/payments/revenuecat",
  // Multicard's (Rahmat) callback and webhooks: one gateway IP, every call signed with the
  // merchant secret and checked before anything else, and a 429 there would hold a payment.
  "/api/v1/payments/multicard/callback",
  "/api/v1/payments/multicard/webhook",
]);

/**
 * Same test middleware/traffic.ts:73 uses to spot a static file, and deliberately the same
 * shape: the two skip lists are answering the same question and should agree.
 */
const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i;
const PRIVATE_PREFIXES = ["127.", "10.", "192.168.", "::1", "fd", "fc"];
for (let i = 16; i <= 31; i++) PRIVATE_PREFIXES.push(`172.${i}.`);

const hits = new Map<string, number[]>();

/**
 * A peer behind a proxy frequently arrives IPv4-mapped — `::ffff:10.0.0.5` — which matches none
 * of the prefixes above. Unstripped, that makes the proxy look like a *public* client, so
 * CF-Connecting-IP and X-Forwarded-For are ignored and every visitor on earth shares one
 * rate-limit bucket (and, since middleware/traffic.ts reuses clientIp, one visitor hash).
 * Stripping the prefix cannot widen the set: a mapped public address such as `::ffff:8.8.8.8`
 * still matches nothing.
 */
function isPrivatePeer(ip: string): boolean {
  const bare = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  return PRIVATE_PREFIXES.some((p) => bare.startsWith(p));
}

/** Trust CF-Connecting-IP / X-Forwarded-For only when the socket peer is a private address (the proxy). */
export function clientIp(peer: string, headers: Headers): string {
  if (isPrivatePeer(peer)) {
    const cf = headers.get("cf-connecting-ip");
    if (cf) return cf.trim();
    const xff = headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0]!.trim();
  }
  return peer;
}

/**
 * `u:<id>` for a request carrying a valid access token, `ip:<address>` otherwise. The prefixes
 * keep the two namespaces apart: without them a user whose id is "10" would collide with
 * whatever bucket the address "10…" hashes to.
 */
async function bucketKey(c: Context, ip: string): Promise<string> {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) {
    const sub = await subjectOf(header.slice(7).trim());
    if (sub) return `u:${sub}`;
  }
  return `ip:${ip}`;
}

/**
 * A static file is not the abuse vector this limiter exists for, and it is always IP-keyed
 * however the pupil is signed in: a browser sends no Authorization header on a <script src>.
 * The Angular build is 123 hashed chunks, so one NAT'd school lab cold-loading the SPA is some
 * hundreds of requests from a single address inside a minute — and a 429 on a lazy chunk is a
 * ChunkLoadError, a white screen for the whole room rather than a retryable error.
 *
 * Only files. `index.html` has no extension and stays limited, which is one request per page
 * load, and `/r/:slug` (static.ts:85-95) does a database UPDATE per hit, so it stays limited too.
 */
function isStaticAsset(path: string): boolean {
  return path.startsWith("/static/") || HAS_EXTENSION.test(path);
}

export function rateLimit(limit = settings.rate_limit_per_minute): MiddlewareHandler {
  return async (c, next) => {
    if (EXCLUDED.has(c.req.path)) return next();
    if (isStaticAsset(c.req.path)) return next();

    const peer = peerAddress(c) ?? "unknown";
    const ip = clientIp(peer, c.req.raw.headers);
    const key = await bucketKey(c, ip);
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);

    if (recent.length >= limit) {
      hits.set(key, recent);
      c.header("Retry-After", "60");
      return c.json({ detail: "Too many requests. Please try again later." }, 429);
    }

    recent.push(now);
    hits.set(key, recent);

    await next();
    c.res.headers.set("X-RateLimit-Limit", String(limit));
    c.res.headers.set("X-RateLimit-Remaining", String(Math.max(0, limit - recent.length)));
  };
}

/** Periodic sweep so idle buckets do not accumulate forever. */
export function startRateLimitSweeper(intervalMs = 5 * WINDOW_MS) {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, times] of hits) {
      const live = times.filter((t) => now - t < WINDOW_MS);
      if (live.length === 0) hits.delete(key);
      else hits.set(key, live);
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/** Test hook. */
export function resetRateLimit() {
  hits.clear();
}
