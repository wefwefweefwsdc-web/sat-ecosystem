/**
 * Everything main.py mounts outside the API router, in the same order:
 *   /static/ocr/*  → OCR_UPLOAD_DIR          (StaticFiles)
 *   /static/*      → STATIC_DIR              (StaticFiles)
 *   /health        → {"status","version"}
 *   /r/:slug       → QR redirect (302) with scan counter
 *   /*             → SPA: the file if it exists, else index.html   (GET only)
 *
 * Hono's serveStatic resolves `root` relative to the working directory, which breaks with
 * absolute paths on Linux, so files are served with Bun.file directly. Same 404 body as FastAPI.
 */
import { Hono, type Context } from "hono";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { eq, sql } from "drizzle-orm";
import { settings } from "./config";
import { db, schema } from "./db/client";
import { ApiError } from "./lib/errors";
import { renderSharedNotFound, renderSharedResult, SHARED_HEADERS, sharedResult } from "./modules/attempts/shared";
import { forward } from "./modules/ocr/routes";

const HERE = import.meta.dir;

/**
 * SPA_DIR when the deploy sets one (the container does), otherwise Angular's own build output,
 * so `ng build` once and `bun run dev` serves the same files the image would. Nothing is served
 * if neither exists: an API-only process is a legitimate way to run this, and the catch-all
 * below answers 404 instead of pretending a page is missing.
 */
export const spaDir: string | null =
  [settings.spa_dir, resolve(HERE, "../../web/dist/web/browser")]
    .filter((p): p is string => !!p)
    .find((p) => existsSync(resolve(p, "index.html"))) ?? null;

/**
 * A weak validator built from the two things the stat() below has already established. Weak
 * because it is not a hash of the bytes: two files could in principle share a size and a
 * modification time. For a build output that is the right trade — change the bytes and Angular
 * changes the file name — and it costs nothing, because the stat has happened either way.
 */
function etagFor(size: number, lastModified: number): string {
  return `W/"${size.toString(16)}-${lastModified.toString(16)}"`;
}

/**
 * Until now `If-Modified-Since` was accepted and then never read back, so a browser revalidating
 * a 6MB book cover was answered 200 with the whole file every time.
 *
 * RFC 9110's precedence: `If-None-Match` decides on its own when it is present, and
 * `If-Modified-Since` is consulted only in its absence. The date is compared at one-second
 * resolution because that is all the header can carry — an mtime of 12.700s is sent as 12s, so
 * comparing the unrounded value would make every response look modified.
 */
function isFresh(c: Context, etag: string, lastModified: number): boolean {
  const ifNoneMatch = c.req.header("if-none-match");
  if (ifNoneMatch) return ifNoneMatch.split(",").some((tag) => tag.trim() === etag);

  const ifModifiedSince = c.req.header("if-modified-since");
  if (!ifModifiedSince) return false;
  const since = Date.parse(ifModifiedSince);
  return Number.isFinite(since) && Math.floor(lastModified / 1000) * 1000 <= since;
}

/**
 * The one byte range a `Range` header asks for, so a video can be played: Safari will not play a
 * `<video>` whose server answers a range with the whole file, and no browser can seek in one.
 * `bytes=a-b`, `bytes=a-` and `bytes=-n`. A header this cannot read (several ranges, another
 * unit, `b` before `a`) is ignored and the whole file sent, which RFC 9110 allows; a range that
 * starts past the end cannot be met at all, and is a 416.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const m = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (m[2] !== "" && Number(m[2]) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end };
}

async function fileResponse(
  c: Context,
  root: string,
  relPath: string,
  cacheControl: string | null = null,
): Promise<Response | null> {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, decodeURIComponent(relPath));
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) throw new ApiError(400, "Bad Request");
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) return null;

  const file = Bun.file(target);
  const etag = etagFor(file.size, file.lastModified);
  const headers: Record<string, string> = {
    "content-type": file.type || "application/octet-stream",
    "last-modified": new Date(file.lastModified).toUTCString(),
    "accept-ranges": "bytes",
    etag,
  };
  if (cacheControl) headers["cache-control"] = cacheControl;

  if (isFresh(c, etag, file.lastModified)) return new Response(null, { status: 304, headers });

  // A range is only good against the copy the client already has part of: an If-Range naming
  // anything else (an older deploy's file) gets the whole of this one instead.
  const ifRange = c.req.header("if-range");
  const range =
    !ifRange || ifRange === etag || ifRange === headers["last-modified"]
      ? byteRange(c.req.header("range"), file.size)
      : null;
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${file.size}` } });
  }
  if (range) {
    return new Response(file.slice(range.start, range.end + 1), {
      status: 206,
      headers: {
        ...headers,
        "content-range": `bytes ${range.start}-${range.end}/${file.size}`,
        "content-length": String(range.end - range.start + 1),
      },
    });
  }
  return new Response(file, { headers: { ...headers, "content-length": String(file.size) } });
}

/**
 * `index.html` is the one file in the build that must never be pinned. It names the hashed
 * bundles, and the next deploy deletes the ones it names, so a browser holding a cached copy
 * asks for chunks that no longer exist — a white screen that nothing done on the server can
 * reach. Every hashed bundle is the opposite case: it is immutable by construction, because
 * changing the bytes changes the name. Everything else the build ships — the covers under
 * books/, the portraits under teachers/, the pdf worker — keeps its name across deploys, so it
 * gets a week and an ETag to revalidate against.
 */
const HASHED_BUNDLE = /-[A-Za-z0-9_-]{8,10}\.(?:js|css)$/;
const INDEX_POLICY = "no-cache";

export function spaCachePolicy(rel: string): string {
  if (rel === "" || rel === "index.html" || rel.endsWith("/index.html")) return INDEX_POLICY;
  if (HASHED_BUNDLE.test(rel)) return "public, max-age=31536000, immutable";
  return "public, max-age=604800";
}
const notFoundJson = () => Response.json({ detail: "Not Found" }, { status: 404 });

export const staticRoutes = new Hono()

  /**
   * Local disk first, then the OCR sidecar.
   *
   * FastAPI needed only the first half: it *was* the OCR service, so the images that
   * POST /ocr/questions/{id}/upload-image writes were always on the disk it was reading
   * from. Split across two containers they are not, and a `/static/ocr/...` URL minted by
   * that route would 404 here forever. The local lookup still comes first so a single-
   * machine dev setup, where both processes share ocr_uploads/, behaves exactly as before
   * and never opens a socket.
   */
  .get("/static/ocr/*", async (c) => {
    const rel = c.req.path.slice("/static/ocr/".length);
    // No Cache-Control here: these are admin-only, and a miss falls through to the sidecar,
    // whose own headers should not be second-guessed. The ETag still saves the re-download.
    const local = await fileResponse(c, settings.ocr_upload_dir, rel);
    if (local) return local;
    const upstream = await forward(c);
    // A 502 here means the sidecar is unreachable; the file simply not being there is a
    // 404 from Starlette, and that is the answer the old app gave too.
    return upstream.status === 404 ? notFoundJson() : upstream;
  })

  .get("/static/*", async (c) => {
    const rel = c.req.path.slice("/static/".length);
    // Five minutes, because these are user uploads under a stable name: an admin who replaces a
    // logo expects to see it change, and the ETag makes the revalidation after that cheap.
    return (await fileResponse(c, settings.static_dir, rel, "public, max-age=300")) ?? notFoundJson();
  })

  .get("/health", (c) => c.json({ status: "healthy", version: settings.app_version }))

  .get("/r/:slug", async (c) => {
    const slug = c.req.param("slug");
    const qr = await db.query.qr_codes.findFirst({ where: eq(schema.qr_codes.slug, slug) });
    if (!qr) return c.json({ detail: "QR code not found" }, 404);
    if (!/^https?:\/\//.test(qr.destination_url)) return c.json({ detail: "Invalid redirect destination" }, 400);
    await db
      .update(schema.qr_codes)
      .set({ scan_count: sql`${schema.qr_codes.scan_count} + 1` })
      .where(eq(schema.qr_codes.id, qr.id));
    return c.redirect(qr.destination_url, 302);
  })

  /**
   * A parent's copy of one mock result, opened from an SMS. See modules/attempts/shared.ts for
   * why this is server-rendered HTML rather than an Angular route.
   *
   * Registered here, above the SPA catch-all and outside the API router, and it never throws:
   * an ApiError would be rendered by onError as a JSON body in a browser tab. Every refusal is
   * the same 404 page, deliberately - see renderSharedNotFound.
   */
  .get("/s", async (c) => {
    const token = c.req.query("t") ?? "";
    let result = null;
    try {
      result = await sharedResult(token);
    } catch (error) {
      // A database that cannot answer is not the parent's problem to read about, and it is not
      // a reason to say the link is wrong either - but 404 is the only honest thing this page
      // can offer, so it says that and logs the truth.
      console.error("shared result lookup failed", error);
    }
    return result
      ? new Response(renderSharedResult(result), { headers: SHARED_HEADERS })
      : new Response(renderSharedNotFound(), { status: 404, headers: SHARED_HEADERS });
  })

  .get("/*", async (c) => {
    // Hand API paths (and everything, when no build is present) back to the app-level
    // notFound handler so it can answer 405 for a known path with the wrong method.
    if (!spaDir || c.req.path.startsWith(settings.api_v1_prefix + "/")) return c.notFound();
    const rel = c.req.path.replace(/^\/+/, "");
    const hit = await fileResponse(c, spaDir, rel, spaCachePolicy(rel));
    if (hit) return hit;
    // A hashed bundle that is not on disk is a browser from the previous deploy asking for a
    // file that deploy deleted - not a route. Answering index.html sends 38 KB of HTML where a
    // module script was expected, which is why that failure has been unreadable in the console
    // and invisible in the network panel: the request succeeds, the import rejects. No route in
    // app.routes.ts ends in .js or .css, so nothing a person can type falls in here.
    if (HASHED_BUNDLE.test(rel)) return notFoundJson();
    return (await fileResponse(c, spaDir, "index.html", INDEX_POLICY)) ?? notFoundJson();
  });
