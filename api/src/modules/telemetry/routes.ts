/**
 * `POST /api/v1/telemetry/client-error` — the browser half of the crash alerts.
 *
 * There is no FastAPI original for this file. Everything else in `modules/` is a port with an
 * oracle to check against; this route is new, so the rule it follows instead is: it may never
 * change the answer to any request that already existed, and it may never be the reason a page
 * breaks. Three consequences, all deliberate:
 *
 *   1. **It always answers 204.** A malformed body, a body that is not JSON, a body that is not
 *      an object, an oversized body — all 204. The caller is a page that has already crashed
 *      once; an error response would only give its reporter something else to fail on, and a
 *      422 here would be a 422 nobody is in a position to read.
 *
 *   2. **It does not use `validate("json", …)`.** `readJsonBody` (lib/validation.ts) returns
 *      `undefined` unless the content type matches `JSON_MEDIA_TYPE`, and the whole point of
 *      sending this with `navigator.sendBeacon` is that a beacon survives the page unloading —
 *      which is exactly when a crash report is most likely to be sent. A beacon's content type
 *      is whatever the Blob says, and browsers have historically been inconsistent about it.
 *      So the body is read as text and parsed by hand.
 *
 *   3. **It is unauthenticated.** A crash in the login page, or one that broke the token
 *      refresh, has no bearer token to offer. The `user` field below is whatever the page
 *      claims it is, and is labelled as a claim in the alert rather than trusted as a fact.
 *
 * The rate limiter in front of it (60/min/IP, middleware/rateLimit.ts) and the valves inside
 * lib/alerts (a ten-minute cooldown per fingerprint, twenty per ten minutes, a queue of ten)
 * are what keep a hostile caller from turning this into a way to flood the chat. Nothing is
 * written to the database, so the worst a flood can do is spend a window's alert budget.
 */
import { Hono } from "hono";
import { reportError } from "../../lib/alerts";

/** Bodies beyond this are dropped unread. A stack that does not fit in 8 KB is not a stack. */
const MAX_BODY = 8 * 1024;
const MAX_MESSAGE = 300;
const MAX_STACK = 1500;
const MAX_PATH = 200;

/** A string field, trimmed to size; anything that is not a non-empty string becomes null. */
function field(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

/**
 * The page's own URL, reduced to a path. Sent as a full URL by the reporter; the origin is this
 * container's and says nothing, while the query string can carry a reset token
 * (`/reset-password?token=…`) and must not reach the chat.
 */
function pathOf(raw: string | null): string {
  if (!raw) return "-";
  try {
    return new URL(raw).pathname.slice(0, MAX_PATH);
  } catch {
    return raw.split("?")[0]!.slice(0, MAX_PATH);
  }
}

/**
 * Rebuilt as an Error so `describe()` and `firstAppFrame()` in lib/alerts treat it exactly like
 * a server-side one: same stack preview, same fingerprint rules. The name carries the browser
 * label so the two can never be confused in the chat.
 */
function asError(name: string, message: string, stack: string | null): Error {
  const err = new Error(message);
  err.name = name;
  // An assignment, not a throw: the stack this Error was born with is this file's, and this
  // file is not where the bug is.
  err.stack = stack ? `${name}: ${message}\n${stack}` : `${name}: ${message}`;
  return err;
}

export const telemetryRoutes = new Hono();

telemetryRoutes.post("/client-error", async (c) => {
  try {
    const raw = await c.req.text();
    if (raw.length === 0 || raw.length > MAX_BODY) return c.body(null, 204);

    const body: unknown = JSON.parse(raw);
    if (typeof body !== "object" || body === null || Array.isArray(body)) return c.body(null, 204);
    const report = body as Record<string, unknown>;

    const message = field(report["message"], MAX_MESSAGE);
    if (!message) return c.body(null, 204);

    const path = pathOf(field(report["url"], 2048));
    const name = field(report["name"], 60) ?? "Error";
    const stack = field(report["stack"], MAX_STACK);

    // "claims" because nothing here is authenticated. A number that arrives as a string, or a
    // role that arrives as an object, simply does not appear.
    const claimedId = typeof report["userId"] === "number" ? report["userId"] : null;
    const claimedRole = field(report["role"], 30);
    const who = claimedId === null ? "" : ` · claims user ${claimedId}${claimedRole ? ` (${claimedRole})` : ""}`;

    reportError({
      error: asError(`Browser${name === "Error" ? "" : `/${name}`}`, message, stack),
      title: "BrowserError",
      headline: `browser · ${path}${who}`,
      method: "BROWSER",
      path,
    });
  } catch {
    // Deliberately empty, and deliberately not logged: a bad body here is a thing a stranger
    // can send at will, and turning it into console noise would be the denial of service.
  }
  return c.body(null, 204);
});
