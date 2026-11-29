/**
 * The old backend never registered its custom exception handlers, so every error on the
 * wire is FastAPI's default: {"detail": "<message>"} plus optional headers (WWW-Authenticate).
 * We keep exactly that shape.
 */
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { reportError } from "./alerts";

export class ApiError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly detail: unknown,
    public readonly headers: Record<string, string> = {},
  ) {
    super(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
}

export const badRequest = (detail: string) => new ApiError(400, detail);
export const unauthorized = (detail: string, bearer = false) =>
  new ApiError(401, detail, bearer ? { "WWW-Authenticate": "Bearer" } : {});
export const forbidden = (detail: string) => new ApiError(403, detail);
export const notFound = (detail: string) => new ApiError(404, detail);
export const conflict = (detail: string) => new ApiError(409, detail);
export const serverError = (detail: string) => new ApiError(500, detail);

/**
 * `reportError` is the crash-alert hook (lib/alerts). It is deliberately placed so that nothing
 * below it changes: it returns void, throws nothing, and every response this function builds is
 * byte-identical to what it built before the hook existed. Only a 500 is reported — a 401, a 404
 * or a deliberate 503 is the API working, not failing.
 */
export function onError(err: Error, c: Context): Response {
  if (err instanceof ApiError) {
    for (const [k, v] of Object.entries(err.headers)) c.header(k, v);
    if (err.status === 500) {
      reportError({ error: err, status: 500, method: c.req.method, path: c.req.path }, c);
    }
    return c.json({ detail: err.detail }, err.status);
  }
  if (err instanceof HTTPException) {
    const res = err.getResponse();
    if (err.status === 500) {
      reportError({ error: err, status: 500, method: c.req.method, path: c.req.path }, c);
    }
    return c.json({ detail: err.message || res.statusText }, err.status);
  }
  console.error("[api] unhandled error:", err);
  reportError({ error: err, status: 500, method: c.req.method, path: c.req.path }, c);
  // Nothing in main.py handles a bare Exception, so Starlette's ServerErrorMiddleware answers
  // with plain text — not the JSON envelope the handled errors above use.
  // The header is spelled out rather than left to c.text(), which writes `charset=UTF-8`;
  // Starlette writes it lower case, and a header that differs by a byte still differs.
  return c.body("Internal Server Error", 500, { "content-type": "text/plain; charset=utf-8" });
}
