/**
 * A short id per request, echoed back in `X-Request-Id`.
 *
 * It exists for one reason: when an alert lands in Telegram saying a request 500'd, the person
 * reading it needs to find that request in the Railway log, and "a POST to /attempts/… around
 * 18:04" is not a search. With this, the log line and the alert carry the same eight characters.
 *
 * The id is kept in a WeakMap keyed by the Context rather than in `c.set()`, so nothing has to
 * be added to the app's `Env` type — `app.ts` builds a plain `new Hono()` and every module's
 * route types hang off that. The map entry dies with the Context.
 *
 * Mounted **before** the rate limiter on purpose. `rateLimit()` answers a 429 without calling
 * `next()`, so a limiter mounted first would leave the refused requests — the ones somebody is
 * most likely to ask about — with no id at all.
 */
import type { Context, MiddlewareHandler } from "hono";

const ids = new WeakMap<object, string>();

/**
 * An id supplied by the caller is honoured so a browser or the mobile app can stamp its own and
 * have both sides agree — but only after it is checked against this. The value is written into a
 * response header, and a header value is not a place to copy an arbitrary client string into.
 */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

export function requestId(): MiddlewareHandler {
  return async (c, next) => {
    const supplied = c.req.header("x-request-id");
    const id = supplied && SAFE_ID.test(supplied) ? supplied : crypto.randomUUID().slice(0, 8);
    ids.set(c, id);

    await next();

    try {
      c.res.headers.set("x-request-id", id);
    } catch {
      // Same defensive shape as the rate limiter's header write: a response whose headers are
      // locked is not worth failing a served request over.
    }
  };
}

export function getRequestId(c: Context): string | null {
  return ids.get(c) ?? null;
}
