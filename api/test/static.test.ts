/**
 * Cache headers on the files this process serves.
 *
 * Before this, fileResponse sent content-type, content-length and last-modified and nothing
 * else: no Cache-Control, no ETag, and the If-Modified-Since it invited was never read back, so
 * every revalidation was answered 200 with the whole body. The build is 47MB, most of it book
 * covers, and all of it went out again on every page load.
 *
 * The asymmetric risk is index.html. Pinning it is the one mistake here that cannot be undone
 * from the server: it names the hashed bundles, the next deploy deletes the ones it names, and
 * a browser holding a stale copy asks for chunks that are gone. That is a white screen, so the
 * policy gets asserted rather than reviewed.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settings } from "../src/config";
import { spaCachePolicy, spaDir } from "../src/static";
import { app } from "./helpers";

describe("the SPA cache policy", () => {
  test("index.html is never pinned, however it is asked for", () => {
    expect(spaCachePolicy("index.html")).toBe("no-cache");
    expect(spaCachePolicy("")).toBe("no-cache");
    expect(spaCachePolicy("some/nested/index.html")).toBe("no-cache");
  });

  /** Every .js and .css Angular emits is content-hashed, so the name changes with the bytes. */
  test("a hashed bundle is immutable for a year", () => {
    const immutable = "public, max-age=31536000, immutable";
    expect(spaCachePolicy("main-2NL5H4XD.js")).toBe(immutable);
    expect(spaCachePolicy("chunk-242vOVgJ.js")).toBe(immutable);
    expect(spaCachePolicy("chunk-B44QjxY92.js")).toBe(immutable);
    expect(spaCachePolicy("styles-5INURTSO.css")).toBe(immutable);
  });

  /**
   * Everything else keeps its name across deploys, so it gets a week and revalidates with an
   * ETag rather than a year it could not be talked out of. pdf.worker.min.mjs is the one that
   * looks hashed and is not — .mjs is deliberately outside the pattern.
   */
  test("a file whose name survives a deploy gets a week, not a year", () => {
    const week = "public, max-age=604800";
    expect(spaCachePolicy("pdf.worker.min.mjs")).toBe(week);
    expect(spaCachePolicy("books/covers/sat-math.jpg")).toBe(week);
    expect(spaCachePolicy("teachers/aziza.webp")).toBe(week);
    expect(spaCachePolicy("vite.svg")).toBe(week);
  });
});

describe("revalidation", () => {
  let dir: string;
  const previousStaticDir = settings.static_dir;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "sat-static-"));
    await writeFile(join(dir, "logo.png"), "not really a png, but it has a size and an mtime");
    settings.static_dir = dir;
  });

  afterAll(async () => {
    settings.static_dir = previousStaticDir;
    await rm(dir, { recursive: true, force: true });
  });

  test("an upload is served with a short policy and a validator", async () => {
    const res = await app.request("/static/logo.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("etag")).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    expect(res.headers.get("last-modified")).toBeTruthy();
  });

  test("handing the ETag back gets a 304 with no body", async () => {
    const first = await app.request("/static/logo.png");
    const etag = first.headers.get("etag")!;

    const second = await app.request("/static/logo.png", { headers: { "if-none-match": etag } });
    expect(second.status).toBe(304);
    expect(second.headers.get("etag")).toBe(etag);
    // Still carries the policy, or the client would have nothing to refresh its freshness from.
    expect(second.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await second.text()).toBe("");
  });

  /** The header that was accepted and ignored for the whole life of this file until now. */
  test("If-Modified-Since is finally read back", async () => {
    const first = await app.request("/static/logo.png");
    const lastModified = first.headers.get("last-modified")!;

    const fresh = await app.request("/static/logo.png", {
      headers: { "if-modified-since": lastModified },
    });
    expect(fresh.status).toBe(304);

    const stale = await app.request("/static/logo.png", {
      headers: { "if-modified-since": new Date(0).toUTCString() },
    });
    expect(stale.status).toBe(200);
  });

  test("a mismatched ETag still sends the file", async () => {
    const res = await app.request("/static/logo.png", {
      headers: { "if-none-match": 'W/"0-0"' },
    });
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBeGreaterThan(0);
  });

  /** What Safari asks before it will play a video, and every browser when it seeks. */
  test("a byte range is answered 206 with just those bytes", async () => {
    const res = await app.request("/static/logo.png", { headers: { range: "bytes=4-9" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-range")).toBe("bytes 4-9/48");
    expect(res.headers.get("content-length")).toBe("6");
    expect(await res.text()).toBe("really");
  });

  test("an open-ended range and a suffix range", async () => {
    const open = await app.request("/static/logo.png", { headers: { range: "bytes=40-" } });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 40-47/48");
    expect(await open.text()).toBe("an mtime");

    const suffix = await app.request("/static/logo.png", { headers: { range: "bytes=-5" } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("mtime");
  });

  test("a range past the end is a 416, an unreadable one gets the whole file", async () => {
    const past = await app.request("/static/logo.png", { headers: { range: "bytes=100-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */48");

    const multi = await app.request("/static/logo.png", { headers: { range: "bytes=0-1,4-5" } });
    expect(multi.status).toBe(200);
    expect((await multi.text()).length).toBe(48);
  });

  test("an If-Range naming another copy gets the whole file", async () => {
    const res = await app.request("/static/logo.png", {
      headers: { range: "bytes=0-3", "if-range": 'W/"0-0"' },
    });
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBe(48);
  });

  test("a missing file is still the FastAPI 404 envelope", async () => {
    const res = await app.request("/static/nope.png");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Not Found" });
  });
});

/**
 * The route that actually decides whether a school sees the exam or a white screen. Only
 * meaningful with a build present — `bun test` is run without one often enough that failing
 * would be noise, and app.test.ts already branches on spaDir the same way.
 */
describe("the SPA fallback", () => {
  test.skipIf(!spaDir)("an unknown path serves index.html, unpinned", async () => {
    const res = await app.request("/exam/12");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("etag")).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
  });

  /**
   * The case above and the two below are the whole of the rule: a path that could be a route
   * gets index.html, a path that could only be a bundle from a deploy that is gone gets a 404.
   *
   * A tab left open across a deploy asks for chunks the new build deleted. Answering those with
   * index.html hands a module script 38 KB of HTML - the request succeeds, the import rejects,
   * and the failure is unreadable in the console and invisible in the network panel. The hashes
   * here are eight characters because that is the shape Angular emits (chunk-WXS4bzWT.js); a
   * name that does not match the pattern is treated as a route, which is the safe direction.
   */
  test.skipIf(!spaDir)("a hashed bundle that is gone is a 404, not index.html", async () => {
    const res = await app.request("/chunk-AAAAAAAA.js");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Not Found" });
  });

  test.skipIf(!spaDir)("the same for a stylesheet", async () => {
    const res = await app.request("/styles-AAAAAAAA.css");
    expect(res.status).toBe(404);
  });

  test.skipIf(!spaDir)("an unhashed .js path is still a route", async () => {
    const res = await app.request("/faq.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });
});
