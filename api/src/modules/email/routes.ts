/**
 * `/api/v1/email/*` - leaving and rejoining the bulk emails (lib/unsubscribe.ts).
 *
 * Unauthenticated by design: the caller is a mail client pressing its own Unsubscribe button,
 * or a person who opened the footer link on a phone where they are not signed in. The signed
 * token in the address is the whole credential, and all it can do is move one account on or
 * off the opt-out list.
 *
 *   POST /unsubscribe?t=   RFC 8058 one-click. The mail client sends `List-Unsubscribe=One-Click`
 *                          as a form body, which is read and ignored; the site's own page sends
 *                          JSON `{ "token": ... }` instead. Either way: 200, on the list.
 *   GET  /unsubscribe?t=   Never acts. An older client that opens the header's address in a
 *                          browser is sent to the site's page, which asks first.
 *   GET  /status?t=        What the page shows: which account (half hidden) and whether it is
 *                          on the list.
 *   POST /resubscribe      The page's undo: off the list again.
 */
import { Hono, type Context } from "hono";
import type { EmailSubscriptionStatus } from "@sat/contracts";
import { eq } from "drizzle-orm";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import { badRequest, notFound } from "../../lib/errors";
import { readUnsubscribeToken } from "../../lib/unsubscribe";

const { email_unsubscribes, users } = schema;

/** The token from `?t=`, or else from a JSON body's `token`. Bodies of any other kind are ignored. */
async function tokenOf(c: Context): Promise<string | null> {
  const fromQuery = c.req.query("t");
  if (fromQuery) return fromQuery;
  try {
    const raw = await c.req.text();
    if (raw.length === 0 || raw.length > 1024) return null;
    const body: unknown = JSON.parse(raw);
    if (typeof body === "object" && body !== null && typeof (body as { token?: unknown }).token === "string") {
      return (body as { token: string }).token;
    }
  } catch {
    // A one-click form body, or junk: no token in it.
  }
  return null;
}

/** The account a token names, or a 400/404 the page can show. */
async function accountOf(token: string | null) {
  const userId = readUnsubscribeToken(token);
  if (userId === null) throw badRequest("This unsubscribe link is not valid");
  const account = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { id: true, email: true },
  });
  if (!account) throw notFound("This account no longer exists");
  return account;
}

/** `aziz@gmail.com` -> `a***z@gmail.com`: enough to recognise, not enough to harvest. */
export function emailHint(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const shown = local.length <= 2 ? `${local[0]}***` : `${local[0]}***${local[local.length - 1]}`;
  return `${shown}${email.slice(at)}`;
}

async function isUnsubscribed(userId: number): Promise<boolean> {
  const row = await db.query.email_unsubscribes.findFirst({
    where: eq(email_unsubscribes.user_id, userId),
    columns: { user_id: true },
  });
  return row !== undefined;
}

function status(account: { email: string }, unsubscribed: boolean): EmailSubscriptionStatus {
  return { email_hint: emailHint(account.email), unsubscribed };
}

export const emailRoutes = new Hono()
  .post("/unsubscribe", async (c) => {
    const account = await accountOf(await tokenOf(c));
    // The query string carries the token only on the header's address, so that is how a
    // one-click is told from the page's own button.
    const source = c.req.query("t") ? "one_click" : "page";
    await db.insert(email_unsubscribes).values({ user_id: account.id, source }).onConflictDoNothing();
    return c.json(status(account, true));
  })

  .get("/unsubscribe", (c) => {
    const token = c.req.query("t") ?? "";
    const site = settings.frontend_url.replace(/\/+$/, "");
    return c.redirect(`${site}/unsubscribe?t=${encodeURIComponent(token)}`, 302);
  })

  .get("/status", async (c) => {
    const account = await accountOf(c.req.query("t") ?? null);
    return c.json(status(account, await isUnsubscribed(account.id)));
  })

  .post("/resubscribe", async (c) => {
    const account = await accountOf(await tokenOf(c));
    await db.delete(email_unsubscribes).where(eq(email_unsubscribes.user_id, account.id));
    return c.json(status(account, false));
  });
