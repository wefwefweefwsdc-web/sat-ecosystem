/**
 * `/ocr/*` — the one part of the FastAPI app that is not ported.
 *
 * The OCR pipeline is ~4,400 lines of Python built on PyMuPDF (page rendering), Tesseract and
 * Gemini. None of it has a TypeScript equivalent worth writing, and a bad reimplementation of
 * a document-extraction pipeline is far worse than no reimplementation at all. So `backend/`
 * survives the rewrite as a sidecar that serves only these routes, and Hono forwards to it.
 *
 * What that means for the contract: nothing. The sidecar *is* the same FastAPI code the old
 * app ran, so every status, header and byte it produces is by definition what it produced
 * before. The job of this file is to not get in the way — to hand the request over unchanged
 * and hand the answer back unchanged.
 *
 * Two details are worth reading before changing anything here.
 *
 * **The client's IP has to survive the hop.** The sidecar runs the same rate limiter, which
 * trusts `X-Forwarded-For` only when the socket peer is private — which the proxy is. If this
 * file dropped the header, every user in the world would share one 60-requests-per-minute
 * bucket. So the peer is appended to the chain the way any proxy appends it, and the sidecar
 * reads the original client from the front of it.
 *
 * **The websocket is not proxied — it is implemented here** (`api/src/ws.ts`). It is the one
 * route in `ocr.py` that touches no Python library at all: it decodes a token, checks a role
 * and polls one row of `ocr_jobs` every two seconds. Both servers read the same Postgres, so
 * doing it in Bun costs nothing in fidelity and saves standing up a second socket per viewer,
 * with its own lifecycle to get wrong.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { settings } from "../../config";
import { peerAddress } from "../../lib/request";
import { ocrProgressSocket } from "./progressSocket";

/**
 * Headers that describe *this* connection rather than the message, so they must not be copied
 * onto the next one (RFC 9110 §7.6.1). `host` goes too: fetch sets it from the target URL.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

/** GET/HEAD/DELETE/OPTIONS carry no body in any of these routes. */
const BODYLESS = new Set(["GET", "HEAD", "OPTIONS"]);

const base = () => settings.ocr_service_url.replace(/\/+$/, "");

function requestHeaders(c: Context): Headers {
  const headers = new Headers();
  for (const [name, value] of c.req.raw.headers) {
    if (!HOP_BY_HOP.has(name.toLowerCase())) headers.set(name, value);
  }
  // Buffered below, so whatever length the client claimed is no longer authoritative.
  headers.delete("content-length");

  const peer = peerAddress(c);
  const chain = c.req.header("x-forwarded-for");
  const forwarded = chain ? (peer ? `${chain}, ${peer}` : chain) : peer;
  if (forwarded) headers.set("x-forwarded-for", forwarded);

  const url = new URL(c.req.url);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  if (!headers.has("x-forwarded-host")) headers.set("x-forwarded-host", url.host);
  return headers;
}

/**
 * Response headers minus the ones that described the hop, and minus the two that describe an
 * encoding `fetch` has already undone: it decompresses transparently, so a copied
 * `Content-Encoding` would tell the browser to decompress plain bytes, and a copied
 * `Content-Length` would be the compressed length. Bun re-derives both for the outgoing body.
 */
function responseHeaders(c: Context, res: Response): Headers {
  const headers = new Headers(res.headers);
  for (const name of HOP_BY_HOP) headers.delete(name);
  headers.delete("content-encoding");
  headers.delete("content-length");

  // Starlette writes *absolute* URLs into Location — its trailing-slash redirect builds one
  // from the Host header it was handed, which on this hop is the sidecar's. Passed through
  // unchanged it would send the browser to the sidecar's own address, which in production is
  // an internal name no browser can reach. Pointed back at this origin it says what it said
  // before the hop. (Anything the sidecar addresses to some *other* host is left alone: it
  // meant that host.)
  const location = headers.get("location");
  const target = base();
  if (location === target || location?.startsWith(`${target}/`)) {
    headers.set("location", new URL(c.req.url).origin + location.slice(target.length));
  }
  return headers;
}

/**
 * The body is buffered rather than streamed. A streamed request body has to travel as chunked
 * transfer-encoding, which is one more thing for a multipart PDF upload to trip over; the
 * bodies here are bounded by `maxRequestBodySize` (50 MB) and arrive from admins a few times
 * a day. The *response* is streamed — page images are the common case and there is no reason
 * to hold a JPEG in memory to hand it straight on.
 */
/**
 * Also used by static.ts for `/static/ocr/*`: the cropped images that route serves were
 * written to this container's disk by the upload route, so a miss here is looked for there.
 */
export async function forward(c: Context): Promise<Response> {
  const method = c.req.method;
  const url = new URL(c.req.url);
  const target = base() + url.pathname + url.search;

  const body = BODYLESS.has(method) ? undefined : await c.req.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers: requestHeaders(c),
      body,
      redirect: "manual",
      // The client giving up cancels the work upstream rather than leaving it running.
      signal: c.req.raw.signal,
    });
  } catch (err) {
    // FastAPI has no equivalent of this: it *was* the service. A sidecar that is down, still
    // booting, or unreachable is a gateway failure, and it says so rather than pretending the
    // job does not exist.
    const reason = err instanceof Error ? err.message : String(err);
    return c.json({ detail: `OCR service unavailable: ${reason}` }, 502);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(c, upstream),
  });
}

/**
 * Every `/ocr/*` path and method, including ones added to the sidecar after this was written.
 *
 * The progress socket is registered first and deliberately: Hono composes *every* handler
 * whose pattern matches, in registration order, and `.all("/*")` matches the socket's path
 * too — so behind the catch-all it would never be reached.
 */
export const ocrRoutes = new Hono().route("/", ocrProgressSocket).all("/*", forward);

/**
 * `POST /courses/{course_id}/topics/{topic_id}/import-pdf` — the other route that needs
 * PyMuPDF. It renders every page of an uploaded PDF to a JPEG, reads them with Gemini in
 * three-page sliding windows, and writes the questions it finds into the topic's homework
 * pool. Only the first step is Python-bound, but splitting one request across two services to
 * save porting the rest would buy a distributed transaction and nothing else, so the whole
 * route stays on the sidecar and is forwarded here beside the `/ocr/*` ones.
 */
export const courseImportPdfRoutes = new Hono().post(
  "/:course_id/topics/:topic_id/import-pdf",
  forward,
);
