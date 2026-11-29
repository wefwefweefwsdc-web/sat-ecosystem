/**
 * `/ocr/*` and the one PDF route in courses.py — the parts that stayed Python.
 *
 * There is nothing to port here, so there is nothing to test the way the other suites test:
 * no service, no queries, no behaviour of our own. What there is instead is a hand-off, and a
 * hand-off has exactly one property worth asserting — that it changes nothing. So this file
 * stands up a **stub sidecar** that reports back everything it was sent, runs the real app on
 * a real socket in front of it, and checks that what arrives at the far end is what was sent,
 * and that what comes back is what the sidecar said.
 *
 * Two things need a real socket rather than `app.request()`, which is why this suite has its
 * own server: the proxy appends the *peer address* to `X-Forwarded-For`, which only exists
 * when there is a connection, and the progress socket needs an upgrade, which only exists
 * when there is a server to upgrade on.
 *
 * The websocket is the exception to "nothing to port": it is implemented in Bun, so it is
 * tested as an implementation — who may open it, and what it says once it is open.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { createRefreshToken } from "../src/lib/jwt";
import { resetRateLimit } from "../src/middleware/rateLimit";
import { websocket } from "../src/ws";
import { cleanup, createUser, tokenFor, type DbUser } from "./helpers";

// ---------------------------------------------------------------------------------------------
// The stub sidecar
// ---------------------------------------------------------------------------------------------

/** Everything the sidecar saw, which is everything the proxy is responsible for. */
interface Seen {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

let seen: Seen | null = null;

/** What the next sidecar answer should be, so one stub can play every response in ocr.py. */
let reply: (req: Request) => Response | Promise<Response> = () => Response.json({ ok: true });

/** Stands in for uvicorn: records the request, then answers whatever the test asked for. */
function startSidecar() {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      for (const [k, v] of req.headers) headers[k.toLowerCase()] = v;
      seen = {
        method: req.method,
        path: url.pathname,
        query: url.search,
        headers,
        body: req.body ? await req.text() : "",
      };
      return reply(req);
    },
  });
}

/** The real app, on a real port — `app.request()` has no peer address and cannot upgrade. */
function startFront() {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: createApp().fetch,
    websocket,
    maxRequestBodySize: 50 * 1024 * 1024,
  });
}

let sidecar: ReturnType<typeof startSidecar>;
let front: ReturnType<typeof startFront>;
let origin = "";
const previousServiceUrl = settings.ocr_service_url;

const FIXTURE_PDF = "ocr-test-fixture.pdf";

beforeAll(() => {
  sidecar = startSidecar();
  settings.ocr_service_url = `http://127.0.0.1:${sidecar.port}`;
  front = startFront();
  origin = `http://127.0.0.1:${front.port}`;
});

afterAll(async () => {
  settings.ocr_service_url = previousServiceUrl;

  // Rows first, while the pool the helpers share is still open.
  await db.delete(schema.ocr_jobs).where(eq(schema.ocr_jobs.pdf_filename, FIXTURE_PDF));
  await cleanup();

  // Then the ports, without waiting for the promise. `stop(true)` settles only once Bun's
  // `pendingWebSockets` reaches zero, and a socket the *server* closed is not reaped: after
  // this suite two remain counted forever — the job that reached `review` and the one that was
  // never found, the two the poll loop shuts itself. Every handler has finished by here (each
  // `onClose` fired and each loop returned), so there is nothing left to wait for; awaiting
  // would only hang the hook. Production never stops the server, so this is a test-only wrinkle.
  void front.stop(true);
  void sidecar.stop(true);
});

afterEach(() => {
  seen = null;
  reply = () => Response.json({ ok: true });
  resetRateLimit();
});

/** One request through the front door, with the rate-limit window cleared first. */
async function through(path: string, init: RequestInit = {}): Promise<Response> {
  resetRateLimit();
  return fetch(origin + path, { ...init, redirect: "manual" });
}

const OCR = "/api/v1/ocr";

// ---------------------------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------------------------

describe("what the sidecar receives", () => {
  test("the path arrives whole, prefix and all", async () => {
    await through(`${OCR}/jobs/12/questions`);
    expect(seen?.path).toBe("/api/v1/ocr/jobs/12/questions");
  });

  test("so does the query string, in the order it was written", async () => {
    await through(`${OCR}/jobs?status=review&page=2&page_size=50`);
    expect(seen?.query).toBe("?status=review&page=2&page_size=50");
  });

  test("a path this file has never heard of is forwarded just the same", async () => {
    // The point of a proxy over a port: a route added to ocr.py tomorrow needs no change here.
    await through(`${OCR}/something/invented/later`);
    expect(seen?.path).toBe("/api/v1/ocr/something/invented/later");
  });

  test("every method reaches it", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      await through(`${OCR}/questions/3`, { method });
      expect(seen?.method).toBe(method);
    }
  });

  test("the bearer token is handed over untouched — the sidecar does its own auth", async () => {
    await through(`${OCR}/jobs`, { headers: { authorization: "Bearer not-a-real-token" } });
    expect(seen?.headers["authorization"]).toBe("Bearer not-a-real-token");
  });

  test("a JSON body arrives byte for byte", async () => {
    const body = JSON.stringify({ question_ids: [1, 2, 3], action: "approve" });
    await through(`${OCR}/questions/bulk-review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(seen?.body).toBe(body);
    expect(seen?.headers["content-type"]).toBe("application/json");
  });

  test("and so does a multipart upload, boundary intact", async () => {
    // `POST /ocr/upload` is a file plus form fields; the boundary lives in the content-type
    // header and the parts live in the body, so losing either end loses the upload.
    const form = new FormData();
    const pdf = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: "application/pdf" });
    form.append("file", pdf, "paper.pdf");
    form.append("provider", "hybrid");
    await through(`${OCR}/upload`, { method: "POST", body: form });

    expect(seen?.headers["content-type"]).toStartWith("multipart/form-data; boundary=");
    const boundary = seen!.headers["content-type"]!.split("boundary=")[1]!;
    expect(seen?.body).toContain(boundary);
    expect(seen?.body).toContain('filename="paper.pdf"');
    expect(seen?.body).toContain("%PDF");
    expect(seen?.body).toContain("hybrid");
  });

  test("headers that describe the connection do not describe the next one", async () => {
    await through(`${OCR}/jobs`, {
      headers: { "proxy-authorization": "Basic nope", trailer: "expires" },
    });
    expect(seen?.headers).not.toHaveProperty("proxy-authorization");
    expect(seen?.headers).not.toHaveProperty("trailer");
  });

  test("host names the sidecar, not the front door", async () => {
    await through(`${OCR}/jobs`);
    expect(seen?.headers["host"]).toBe(`127.0.0.1:${sidecar.port}`);
  });
});

describe("who the sidecar thinks is calling", () => {
  // The sidecar runs the same 60-per-minute rate limiter, and it trusts X-Forwarded-For only
  // from a private peer — which the proxy is. Drop the header and every user on earth shares
  // one bucket; overwrite it and they share the proxy's.
  test("the proxy appends itself to the chain rather than replacing it", async () => {
    await through(`${OCR}/jobs`, { headers: { "x-forwarded-for": "203.0.113.9" } });
    expect(seen?.headers["x-forwarded-for"]).toBe("203.0.113.9, 127.0.0.1");
  });

  test("so the original client is still the first name in it", async () => {
    await through(`${OCR}/jobs`, { headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.7" } });
    expect(seen?.headers["x-forwarded-for"]?.split(",")[0]?.trim()).toBe("203.0.113.9");
  });

  test("a direct caller becomes the first name in a chain of one", async () => {
    await through(`${OCR}/jobs`);
    expect(seen?.headers["x-forwarded-for"]).toBe("127.0.0.1");
  });

  test("and the scheme and host it was asked for are recorded", async () => {
    await through(`${OCR}/jobs`);
    expect(seen?.headers["x-forwarded-proto"]).toBe("http");
    expect(seen?.headers["x-forwarded-host"]).toBe(`127.0.0.1:${front.port}`);
  });
});

// ---------------------------------------------------------------------------------------------
// The response
// ---------------------------------------------------------------------------------------------

describe("what the caller receives", () => {
  test("a 404 from the sidecar is a 404 here, with its own words", async () => {
    reply = () => Response.json({ detail: "Job not found" }, { status: 404 });
    const res = await through(`${OCR}/jobs/999`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Job not found" });
  });

  test("a 422 keeps the shape FastAPI gave it", async () => {
    const detail = [
      {
        type: "int_parsing",
        loc: ["path", "job_id"],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: "abc",
      },
    ];
    reply = () => Response.json({ detail }, { status: 422 });
    const res = await through(`${OCR}/jobs/abc`);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { detail: unknown }).detail).toEqual(detail);
  });

  test("a page image arrives as an image, cache header and all", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    reply = () =>
      new Response(jpeg, {
        headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" },
      });
    const res = await through(`${OCR}/jobs/1/pages/2/image`);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(jpeg);
  });

  test("a compressed answer is handed on decompressed, and not labelled as compressed", async () => {
    // fetch undoes Content-Encoding before the body is ours to forward, so copying the header
    // across would tell the browser to undo it a second time.
    const payload = JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i })) });
    reply = () =>
      new Response(Bun.gzipSync(new TextEncoder().encode(payload)), {
        headers: { "content-type": "application/json", "content-encoding": "gzip" },
      });
    const res = await through(`${OCR}/jobs`, { headers: { "accept-encoding": "gzip" } });
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.text()).toBe(payload);
  });

  test("a redirect is reported, not followed", async () => {
    reply = () => new Response(null, { status: 307, headers: { location: "/api/v1/ocr/jobs/7" } });
    const res = await through(`${OCR}/jobs/7/`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("/api/v1/ocr/jobs/7");
  });

  test("and a redirect to the sidecar's own address is pointed back at this one", async () => {
    // Starlette's trailing-slash redirect writes an absolute URL built from the Host header it
    // was given — the sidecar's. Followed literally, the browser would leave for a service it
    // cannot reach; the path is what the redirect was about, so only the origin is replaced.
    reply = () =>
      new Response(null, {
        status: 307,
        headers: { location: `http://127.0.0.1:${sidecar.port}/api/v1/ocr/jobs` },
      });
    const res = await through(`${OCR}/jobs/`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`http://127.0.0.1:${front.port}/api/v1/ocr/jobs`);
  });

  test("but a redirect that names some other host is left as it is", async () => {
    reply = () =>
      new Response(null, { status: 302, headers: { location: "https://storage.example/x.jpg" } });
    const res = await through(`${OCR}/jobs/1/pages/2/image`);
    expect(res.headers.get("location")).toBe("https://storage.example/x.jpg");
  });

  test("a sidecar that is not there is a gateway failure, not a missing job", async () => {
    const previous = settings.ocr_service_url;
    // Port 1 is reserved and nothing listens on it, so the connection is refused at once.
    settings.ocr_service_url = "http://127.0.0.1:1";
    try {
      const res = await through(`${OCR}/jobs`);
      expect(res.status).toBe(502);
      const body = (await res.json()) as { detail: string };
      expect(body.detail).toStartWith("OCR service unavailable:");
    } finally {
      settings.ocr_service_url = previous;
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The one course route that renders PDF pages
// ---------------------------------------------------------------------------------------------

describe("POST /courses/{course_id}/topics/{topic_id}/import-pdf", () => {
  test("is forwarded, because it needs PyMuPDF too", async () => {
    await through("/api/v1/courses/4/topics/9/import-pdf", { method: "POST", body: "x" });
    expect(seen?.path).toBe("/api/v1/courses/4/topics/9/import-pdf");
  });

  test("but the courses module keeps every other route to itself", async () => {
    // A ported route must never be shadowed by the proxy: this one answers 401 locally,
    // and the sidecar is never told about it.
    const res = await through("/api/v1/courses/4/topics/9/homework/start", { method: "POST" });
    expect(seen).toBeNull();
    expect(res.status).toBe(401);
  });

  test("and only POST is forwarded there", async () => {
    const res = await through("/api/v1/courses/4/topics/9/import-pdf", { method: "GET" });
    expect(seen).toBeNull();
    expect(res.status).toBe(405);
  });
});

// ---------------------------------------------------------------------------------------------
// The progress socket
// ---------------------------------------------------------------------------------------------

async function makeJob(
  user: DbUser,
  values: Partial<typeof schema.ocr_jobs.$inferInsert> = {},
): Promise<number> {
  const [row] = await db
    .insert(schema.ocr_jobs)
    .values({
      user_id: user.id,
      pdf_filename: FIXTURE_PDF,
      pdf_s3_key: `ocr_uploads/${FIXTURE_PDF}`,
      total_pages: 10,
      processed_pages: 3,
      question_pages: 2,
      skipped_pages: 1,
      extracted_questions: 7,
      status: "processing",
      ...values,
    })
    .returning({ id: schema.ocr_jobs.id });
  return row!.id;
}

interface Frame {
  type: string;
  data: Record<string, unknown>;
}

/** Open a socket and read frames until `want` of them arrive, or it closes first. */
function listen(path: string, want: number): Promise<Frame[]> {
  resetRateLimit();
  return new Promise((resolve, reject) => {
    const frames: Frame[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${front.port}${path}`);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`timed out with ${frames.length} of ${want} frames`));
    }, 15_000);

    ws.onmessage = (event) => {
      frames.push(JSON.parse(String(event.data)) as Frame);
      if (frames.length >= want) {
        clearTimeout(timer);
        ws.close();
        resolve(frames);
      }
    };
    ws.onclose = () => {
      clearTimeout(timer);
      resolve(frames);
    };
    ws.onerror = () => {
      /* onclose follows it and resolves with whatever arrived */
    };
  });
}

/** The handshake's HTTP status — which is what a refusal looks like from the outside. */
async function handshake(path: string): Promise<number> {
  return (await rawHandshake(path)).status;
}

/** The whole refusal, for the one test that reads more of it than the status line. */
async function rawHandshake(path: string): Promise<Response> {
  resetRateLimit();
  return fetch(origin + path, {
    headers: {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    },
  });
}

describe("GET /ocr/jobs/{job_id}/ws — who may watch", () => {
  // Starlette's close-before-accept never becomes a close frame: uvicorn has not finished the
  // handshake, so it answers the upgrade with a plain 403 and the code and reason are lost.
  test("no token at all is refused before the handshake finishes", async () => {
    expect(await handshake(`${OCR}/jobs/1/ws`)).toBe(403);
  });

  // uvicorn writes this refusal itself — the app closed the socket before `accept()`, so what
  // reaches the client is uvicorn's own bodyless response, stamped with the content type it
  // puts on everything it generates. A caller comparing the two servers sees the header.
  test("the refusal carries uvicorn's content type and an empty body", async () => {
    const res = await rawHandshake(`${OCR}/jobs/1/ws`);
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("");
  });

  test("a token that is not one is refused the same way", async () => {
    expect(await handshake(`${OCR}/jobs/1/ws?token=not.a.token`)).toBe(403);
  });

  test("a refresh token is not an access token", async () => {
    const teacher = await createUser({
      email: "ocr-refresh@test.com",
      full_name: "OCR Refresh",
      role: "TEACHER",
      subscription: false,
    });
    const refresh = await createRefreshToken(teacher.id);
    expect(await handshake(`${OCR}/jobs/1/ws?token=${refresh}`)).toBe(403);
    await cleanup();
  });

  test("a student is refused — the socket is teacher and admin only", async () => {
    const student = await createUser({ email: "ocr-student@test.com", full_name: "OCR Student" });
    expect(await handshake(`${OCR}/jobs/1/ws?token=${await tokenFor(student)}`)).toBe(403);
    await cleanup();
  });

  test("a disabled teacher is refused too", async () => {
    const teacher = await createUser({
      email: "ocr-off@test.com",
      full_name: "OCR Off",
      role: "TEACHER",
      subscription: false,
    });
    const token = await tokenFor(teacher);
    await db.update(schema.users).set({ is_active: false }).where(eq(schema.users.id, teacher.id));
    expect(await handshake(`${OCR}/jobs/1/ws?token=${token}`)).toBe(403);
    await cleanup();
  });

  test("a job id that is not a number never reaches the poller", async () => {
    const teacher = await createUser({
      email: "ocr-badid@test.com",
      full_name: "OCR Bad Id",
      role: "TEACHER",
      subscription: false,
    });
    expect(await handshake(`${OCR}/jobs/abc/ws?token=${await tokenFor(teacher)}`)).toBe(403);
    await cleanup();
  });

  test("a plain GET on the socket's path is not the socket's business", async () => {
    // Starlette keeps websocket routes in a separate table from HTTP ones, so an ordinary GET
    // matches no route there. Here it falls through to the proxy and the sidecar says so.
    reply = () => Response.json({ detail: "Not Found" }, { status: 404 });
    const res = await through(`${OCR}/jobs/1/ws`);
    expect(seen?.path).toBe("/api/v1/ocr/jobs/1/ws");
    expect(res.status).toBe(404);
  });
});

describe("GET /ocr/jobs/{job_id}/ws — what it says", () => {
  test("the first frame is the job's progress, sent without waiting for a poll", async () => {
    const teacher = await createUser({
      email: "ocr-watch@test.com",
      full_name: "OCR Watcher",
      role: "TEACHER",
      subscription: false,
    });
    const jobId = await makeJob(teacher);

    const frames = await listen(`${OCR}/jobs/${jobId}/ws?token=${await tokenFor(teacher)}`, 1);
    expect(frames[0]).toEqual({
      type: "progress",
      data: {
        processed_pages: 3,
        total_pages: 10,
        percent: 30,
        question_pages: 2,
        skipped_pages: 1,
        extracted_questions: 7,
        status: "processing",
        error_message: null,
      },
    });
    await cleanup();
  });

  test("a finished job is told so, and then the socket closes", async () => {
    const admin = await createUser({
      email: "ocr-admin@test.com",
      full_name: "OCR Admin",
      role: "ADMIN",
      subscription: false,
    });
    const jobId = await makeJob(admin, { status: "review", processed_pages: 10 });

    const frames = await listen(`${OCR}/jobs/${jobId}/ws?token=${await tokenFor(admin)}`, 2);
    expect(frames[0]?.type).toBe("progress");
    expect(frames[0]?.data["percent"]).toBe(100);
    expect(frames[1]).toEqual({ type: "complete", data: { status: "review" } });
    await cleanup();
  });

  test("a job that never existed is an error frame, not a refused handshake", async () => {
    // The id is only looked up once the socket is open, so this is the one refusal a client
    // hears as a message rather than as a connection that would not start.
    const teacher = await createUser({
      email: "ocr-missing@test.com",
      full_name: "OCR Missing",
      role: "TEACHER",
      subscription: false,
    });

    const frames = await listen(`${OCR}/jobs/2147483646/ws?token=${await tokenFor(teacher)}`, 1);
    expect(frames[0]).toEqual({ type: "error", data: { message: "Job not found" } });
    await cleanup();
  });

  test("percent is Python's round(x, 1), including the ties it breaks toward even", async () => {
    const teacher = await createUser({
      email: "ocr-round@test.com",
      full_name: "OCR Round",
      role: "TEACHER",
      subscription: false,
    });
    // One page of sixteen is 6.25% exactly — a tie, and Python's round takes the even digit:
    // 6.2, where `Math.round(x * 10) / 10` would say 6.3.
    const jobId = await makeJob(teacher, { total_pages: 16, processed_pages: 1 });

    const frames = await listen(`${OCR}/jobs/${jobId}/ws?token=${await tokenFor(teacher)}`, 1);
    expect(frames[0]?.data["percent"]).toBe(6.2);
    await cleanup();
  });

  test("a job with no pages at all reports zero rather than dividing by it", async () => {
    const teacher = await createUser({
      email: "ocr-empty@test.com",
      full_name: "OCR Empty",
      role: "TEACHER",
      subscription: false,
    });
    const jobId = await makeJob(teacher, { total_pages: 0, processed_pages: 0, status: "pending" });

    const frames = await listen(`${OCR}/jobs/${jobId}/ws?token=${await tokenFor(teacher)}`, 1);
    expect(frames[0]?.data["percent"]).toBe(0);
    await cleanup();
  });
});
