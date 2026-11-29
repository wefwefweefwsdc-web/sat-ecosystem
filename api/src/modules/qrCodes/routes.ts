/**
 * Port of backend/app/api/v1/endpoints/qr_codes.py — the admin CRUD behind the editable QR
 * codes. A row is a slug plus a destination; the printed code carries `/r/<slug>`, so the
 * destination can be repointed after the poster is printed.
 *
 * The scanning half (`GET /r/{slug}`, the 302 and the atomic scan counter) is NOT here: it is
 * declared on the app root in main.py, outside the `/api/v1` router, and is already ported in
 * api/src/static.ts. Nothing in this file touches `scan_count` — the Python never does either,
 * so there is no way to reset a counter through the API.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - `destination_url` is completely unvalidated on write. "not a url", "" and
 *     "javascript:alert(1)" all store with a 201; the only scheme check lives in `/r/{slug}`,
 *     which answers 400 at scan time. A Zod `.url()` here would reject bodies the oracle accepts.
 *   - `title` has no length bound in Python either, so 256+ characters is a Postgres DataError —
 *     a plain-text 500, not a 422. Nothing is added here to turn that into a clean error.
 *   - PATCH guards with `is not None`, so an explicit JSON `null` behaves exactly like an
 *     omitted key: neither field can ever be cleared. Not `exclude_unset`, not `in body`.
 *   - The slug loop is 10 tries of "draw, then SELECT" with `for/else` — a TOCTOU that a
 *     concurrent create can lose, and the oracle answers that race with a plain-text 500 from
 *     the unique index rather than retrying. Left as-is; `ON CONFLICT` would be a divergence.
 *   - `QRCodeResponse` omits `created_at`/`updated_at` even though both columns exist, so this
 *     module puts no datetime on the wire and the `Z` vs `+00:00` split never arises.
 *   - The list route has no pagination at all: the whole table comes back on every call.
 *   - DELETE is not idempotent — the second call 404s rather than answering 204 again.
 */
import { Hono } from "hono";
import { desc, eq } from "drizzle-orm";
import { QRCodeCreate, QRCodeUpdate, type QRCodeResponse } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { notFound, serverError } from "../../lib/errors";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";

const { qr_codes } = schema;

type DbQRCode = typeof qr_codes.$inferSelect;

/** FastAPI's 204 still carries the JSON content type its route was declared with. */
const NO_CONTENT = { "content-type": "application/json" } as const;

const now = () => new Date().toISOString();

/** `string.ascii_lowercase + string.digits` — lowercase first, then digits, 36 symbols. */
const SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * `_gen_slug()` — 8 CSPRNG characters. The alphabet has to stay lowercase-only and exactly
 * these 36 symbols: slug lookup in `/r/:slug` is a case-sensitive Postgres `=`, so nanoid's
 * default alphabet (uppercase, `-`, `_`) would mint codes that no scan could ever resolve.
 *
 * `% 36` on a byte leans a hair toward the first four symbols where `secrets.choice` is
 * uniform, which is the same trade `generatePersonalCode` already makes; over a 36^8 space
 * nothing on the wire can tell, and the collision loop below does not care either way.
 */
function genSlug(): string {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += SLUG_ALPHABET[b % SLUG_ALPHABET.length];
  return out;
}

/**
 * The Python `for _ in range(10): ... else: raise`. Note what this is NOT: there is no
 * transaction around the SELECT and the INSERT, so two creates that draw the same slug both
 * pass here and the loser's INSERT hits the unique index — a plain-text 500. That race is the
 * oracle's behaviour and is preserved.
 */
async function mintSlug(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const slug = genSlug();
    const [existing] = await db
      .select({ id: qr_codes.id })
      .from(qr_codes)
      .where(eq(qr_codes.slug, slug))
      .limit(1);
    if (!existing) return slug;
  }
  // Unreachable in practice, but it is a JSON {"detail": ...} 500 rather than the framework's
  // plain-text one, which a client can actually tell apart.
  throw serverError("Could not generate unique slug");
}

async function qrOr404(qrId: number): Promise<DbQRCode> {
  const [qr] = await db.select().from(qr_codes).where(eq(qr_codes.id, qrId)).limit(1);
  if (!qr) throw notFound("QR code not found");
  return qr;
}

const toQRCode = (qr: DbQRCode): QRCodeResponse => ({
  id: qr.id,
  slug: qr.slug,
  title: qr.title,
  destination_url: qr.destination_url,
  scan_count: qr.scan_count,
});

export const qrCodesRoutes = new Hono<AuthEnv>()

  .get("/", adminUser, async (c) => {
    // `order_by(created_at.desc())` has no tiebreaker, so two rows sharing a created_at come
    // back in whatever order Postgres feels like. Pinned to `id DESC` — the insert order, which
    // is what created_at is standing in for — so a re-read of the same table is stable.
    const rows = await db.select().from(qr_codes).orderBy(desc(qr_codes.created_at), desc(qr_codes.id));
    return c.json(rows.map(toQRCode));
  })

  .post("/", adminUser, validate("json", QRCodeCreate), async (c) => {
    const body = c.req.valid("json");
    const slug = await mintSlug();
    const [qr] = await db
      .insert(qr_codes)
      .values({ slug, title: body.title, destination_url: body.destination_url })
      .returning();
    return c.json(toQRCode(qr!), 201);
  })

  .patch("/:qr_id", adminUser, validate("json", QRCodeUpdate), async (c) => {
    const qrId = pathInt(c, "qr_id");
    const body = c.req.valid("json");
    const qr = await qrOr404(qrId);

    // SQLAlchemy marks a plain scalar attribute dirty on assignment without comparing values,
    // so re-writing a field with the value it already has still emits the UPDATE and still moves
    // `updated_at`. Only a body where both fields are absent-or-null leaves the row untouched.
    const patch = {
      ...(body.title != null ? { title: body.title } : {}),
      ...(body.destination_url != null ? { destination_url: body.destination_url } : {}),
    };
    const updated = Object.keys(patch).length
      ? (
          await db
            .update(qr_codes)
            .set({ ...patch, updated_at: now() })
            .where(eq(qr_codes.id, qrId))
            .returning()
        )[0]!
      : qr;

    return c.json(toQRCode(updated));
  })

  .delete("/:qr_id", adminUser, async (c) => {
    const qrId = pathInt(c, "qr_id");
    await qrOr404(qrId);
    // A hard delete: nothing references qr_codes, so the scan history goes with the row and any
    // already-printed code starts answering the 404 JSON to whoever scans it.
    await db.delete(qr_codes).where(eq(qr_codes.id, qrId));
    return c.body(null, 204, NO_CONTENT);
  });
