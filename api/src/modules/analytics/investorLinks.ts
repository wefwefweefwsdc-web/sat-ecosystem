/**
 * Who may read the investor dashboard, and the share links that let somebody without an account
 * read it.
 *
 * Two kinds of caller reach the three dashboard GETs: an admin, signed in the ordinary way, and
 * whoever holds a link an admin minted, `/investor#t=<token>`. The page sends the token back in
 * `X-Investor-Token`, and the header's presence alone - even empty - decides which of the two a
 * request is: somebody who opened a link is told about the link, in the same words whatever is
 * wrong with it, and never that they are not signed in.
 *
 * A token is a bearer secret with no account behind it, which shapes everything below:
 *  - only its SHA-256 is stored, and the token itself is shown once, in the answer to the POST
 *    that minted it, so a copy of the table opens nothing;
 *  - every refusal - unknown, expired, revoked, malformed, empty - is the same 403 with the same
 *    sentence, so the answer never says which tokens exist;
 *  - it is never logged and never bound into a query, only its hash is, so even a failed query's
 *    message, which Drizzle builds from the bound parameters, cannot quote it;
 *  - it opens those three GETs and nothing else. The link routes, like every other route in the
 *    API, never read the header.
 *
 * A link ends by its date or by `revoked_at`, never by deletion, so the admin's list stays a
 * record of who was shown the numbers and how often they looked.
 *
 * Every raw parameter is an ISO string with an explicit cast: Drizzle replaces postgres.js's
 * timestamptz serializer with a pass-through, so a JS Date handed to a raw query is never encoded.
 */
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import { sql, type SQL } from "drizzle-orm";
import type { InvestorLinkCreate, InvestorLinkCreated, InvestorLinkOut, InvestorLinkStatus } from "@sat/contracts";
import { settings } from "../../config";
import { db } from "../../db/client";
import { forbidden, notFound } from "../../lib/errors";
import { sha256Hex, tokenUrlsafe } from "../../lib/hash";
import { iso } from "../../lib/serialize";
import { adminUser, type AuthEnv, type DbUser } from "../../middleware/auth";

/** The one sentence a link holder is ever refused with, whatever is wrong with the link. */
export const INVESTOR_LINK_DENIED = "This link is invalid or has expired";

/**
 * On every answer about the dashboard, to a token or to an admin. The numbers are the company's
 * and the page is reached through a secret, so nothing may keep a copy, index it, or carry its
 * address onward in a Referer.
 */
export const INVESTOR_HEADERS = {
  "cache-control": "private, no-store, max-age=0",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet",
  "x-content-type-options": "nosniff",
} as const;

/**
 * What a token has to look like before it is worth a query. tokenUrlsafe(32) produces 43
 * base64url characters; the range is the one attempts/shared.ts accepts, wide enough to survive
 * the length changing later.
 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

const DAY_MS = 86_400_000;
const INT4_MAX = 2_147_483_647;

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db.execute(q)) as unknown as T[];
}

/**
 * The guard on `/overview`, `/funnel` and `/cohorts`. It runs before their validation, so a
 * stranger's `?period=abc` is a 401 or a 403 and never a 422 describing the query.
 *
 * With `countOpen` a token that is let in also counts as one open of its link, in the same
 * statement that checks it: a look is counted exactly when it is let in, and two at once both
 * count. Only `/overview` passes it, so a page that asks for several endpoints together is one
 * open, not several.
 */
export function investorAccess(opts: { countOpen: boolean }): MiddlewareHandler<AuthEnv> {
  return createMiddleware<AuthEnv>(async (c, next) => {
    // Before any check, so the refusals carry them too. The URL is the same for every caller -
    // the credential rides in a header - and a cache that kept one answer for it would hand it
    // to the next caller, whoever that is.
    for (const [name, value] of Object.entries(INVESTOR_HEADERS)) c.header(name, value);

    const raw = c.req.header("x-investor-token");
    if (raw === undefined) return adminUser(c, next);

    const token = raw.trim();
    if (!TOKEN_SHAPE.test(token)) throw forbidden(INVESTOR_LINK_DENIED);
    const hash = sha256Hex(token);
    const nowIso = new Date().toISOString();
    const live = sql`token_hash = ${hash} AND revoked_at IS NULL AND expires_at > ${nowIso}::timestamptz`;
    const found = opts.countOpen
      ? await rows<{ id: number }>(sql`
          UPDATE investor_links SET open_count = open_count + 1, last_opened_at = ${nowIso}::timestamptz
          WHERE ${live}
          RETURNING id`)
      : await rows<{ id: number }>(sql`SELECT id FROM investor_links WHERE ${live}`);
    if (found.length === 0) throw forbidden(INVESTOR_LINK_DENIED);
    await next();
  });
}

interface LinkRow {
  id: number;
  label: string;
  created_by_name: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_opened_at: string | null;
  open_count: number;
  status: InvestorLinkStatus;
}

/**
 * Every answer about a link is built from this projection over `l` (the link) and `u` (whoever
 * created it, null once their account is gone). A positive list, here and in toLinkOut: the row
 * carries the token's hash, and an answer assembled by omission is one careless spread away from
 * sending it.
 */
function linkColumns(nowIso: string): SQL {
  return sql`l.id, l.label, COALESCE(u.full_name, u.email) AS created_by_name, l.created_at,
    l.expires_at, l.revoked_at, l.last_opened_at, l.open_count,
    CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
         WHEN l.expires_at <= ${nowIso}::timestamptz THEN 'expired'
         ELSE 'active' END AS status`;
}

function toLinkOut(row: LinkRow): InvestorLinkOut {
  return {
    id: row.id,
    label: row.label,
    created_by_name: row.created_by_name,
    created_at: iso(row.created_at)!,
    expires_at: iso(row.expires_at)!,
    revoked_at: iso(row.revoked_at),
    last_opened_at: iso(row.last_opened_at),
    open_count: row.open_count,
    status: row.status,
  };
}

/**
 * Mint a link. The URL is worked out before anything is written, so a FRONTEND_URL that is not a
 * URL fails the request without leaving behind a live link that nobody was ever shown.
 */
export async function createInvestorLink(
  admin: DbUser,
  body: InvestorLinkCreate,
  now: Date,
): Promise<InvestorLinkCreated> {
  const origin = new URL(settings.frontend_url).origin;
  const token = tokenUrlsafe(32);
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + body.expires_in_days * DAY_MS).toISOString();

  const [row] = await rows<LinkRow>(sql`
    WITH l AS (
      INSERT INTO investor_links (token_hash, label, created_by_user_id, created_at, expires_at)
      VALUES (${sha256Hex(token)}, ${body.label}, ${admin.id}, ${nowIso}::timestamptz, ${expiresIso}::timestamptz)
      RETURNING *
    )
    SELECT ${linkColumns(nowIso)} FROM l LEFT JOIN users u ON u.id = l.created_by_user_id`);

  return {
    ...toLinkOut(row!),
    token,
    // In the fragment, which a browser never sends: no access log, proxy or Referer carries it.
    url: `${origin}/investor#t=${token}`,
  };
}

/** Newest first, the latest 200. Never the token, which is not kept, and never its hash. */
export async function listInvestorLinks(now: Date): Promise<InvestorLinkOut[]> {
  const found = await rows<LinkRow>(sql`
    SELECT ${linkColumns(now.toISOString())}
    FROM investor_links l LEFT JOIN users u ON u.id = l.created_by_user_id
    ORDER BY l.created_at DESC, l.id DESC
    LIMIT 200`);
  return found.map(toLinkOut);
}

/**
 * Revoking twice is the same as revoking once: `revoked_at` keeps the first moment, which is the
 * one that matters - from then on the link opened nothing.
 */
export async function revokeInvestorLink(id: number, now: Date): Promise<InvestorLinkOut> {
  // `pathInt` takes any run of digits. Past int4 the WHERE refuses it (22003) rather than
  // matching nothing, and no link can have such an id, so say so without asking the database.
  if (!Number.isSafeInteger(id) || id < 1 || id > INT4_MAX) throw notFound("Link not found");
  const nowIso = now.toISOString();

  const [row] = await rows<LinkRow>(sql`
    WITH l AS (
      UPDATE investor_links SET revoked_at = COALESCE(revoked_at, ${nowIso}::timestamptz)
      WHERE id = ${id}
      RETURNING *
    )
    SELECT ${linkColumns(nowIso)} FROM l LEFT JOIN users u ON u.id = l.created_by_user_id`);
  if (!row) throw notFound("Link not found");
  return toLinkOut(row);
}
