import type { Context } from "hono";
import { getConnInfo } from "hono/bun";

/** Starlette's request.client.host — the socket peer, no proxy headers. */
export function peerAddress(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null; // app.request() in tests has no socket
  }
}

export function userAgent(c: Context): string | null {
  return c.req.header("user-agent") ?? null;
}

/**
 * True when the request comes from the phone app rather than a browser. Builds from 1.2 on say
 * so in `X-Client: app` (mobile/lib/axios.ts). Older installed builds send no such header, but
 * their HTTP stack (okhttp on Android, CFNetwork on iOS) never sends a browser's `Mozilla/`
 * user agent either, while every browser does. So a request without that is the app, too.
 */
export function isAppClient(c: Context): boolean {
  if (c.req.header("x-client")?.toLowerCase() === "app") return true;
  const ua = c.req.header("user-agent");
  return !!ua && !ua.includes("Mozilla/");
}
