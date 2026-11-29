/**
 * Application-level behaviour that FastAPI/Starlette provide for free and Hono does not:
 * 405 with Allow, CORS only when an Origin is present, the 404 envelope, the rate limiter.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createAccessToken } from "../src/lib/jwt";
import { rateLimit, resetRateLimit } from "../src/middleware/rateLimit";
import { spaDir } from "../src/static";
import { app, get, post } from "./helpers";

afterEach(resetRateLimit);

describe("method not allowed", () => {
  test("GET on a POST-only route is 405 with an Allow header", async () => {
    const res = await get("/auth/login");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
    expect(await res.json()).toEqual({ detail: "Method Not Allowed" });
  });

  test("a bare OPTIONS (no Origin) is routed, not answered by CORS", async () => {
    const res = await app.request("/api/v1/auth/login", { method: "OPTIONS" });
    expect(res.status).toBe(405);
  });

  test("Allow names the first matching route's methods, HEAD included for GET", async () => {
    const res = await app.request("/api/v1/users/me", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  test("an unknown API path is 404 even with a SPA build present", async () => {
    const res = await post("/nothing", { json: {} });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Not Found" });
  });

  test("a non-API path follows the SPA catch-all, exactly as FastAPI's does", async () => {
    // main.py only registers @app.get("/{full_path:path}") when static/dist exists, so a POST
    // to an unknown path is 405 with a build and 404 without one. Assert whichever is true here.
    const res = await app.request("/whatever", { method: "POST" });
    expect(res.status).toBe(spaDir ? 405 : 404);
    expect(await res.json()).toEqual({ detail: spaDir ? "Method Not Allowed" : "Not Found" });
  });
});

describe("cors", () => {
  test("preflight from an allowed origin", async () => {
    const res = await app.request("/api/v1/auth/login", {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-methods")).toBe("DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT");
    expect(res.headers.get("access-control-allow-headers")).toBe("authorization,content-type");
    expect(res.headers.get("access-control-max-age")).toBe("600");
  });

  test("preflight from an unknown origin carries no allow-origin", async () => {
    const res = await app.request("/api/v1/auth/login", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("simple requests with an Origin get the allow-origin header", async () => {
    const res = await app.request("/health", { headers: { origin: "http://localhost:5173" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });
});

describe("rate limit", () => {
  test("over the limit is a JSON 429 with Retry-After (FastAPI's version 500s here)", async () => {
    const limited = rateLimit(2);
    const { Hono } = await import("hono");
    const mini = new Hono().use(limited).get("/x", (c) => c.text("ok"));
    const first = await mini.request("/x");
    expect(first.headers.get("x-ratelimit-remaining")).toBe("1");
    await mini.request("/x");
    const third = await mini.request("/x");
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("60");
    expect(await third.json()).toEqual({ detail: "Too many requests. Please try again later." });
  });

  /**
   * Thirty pupils in one school computer lab share one NAT address. Bucketing on the IP would
   * hand the whole room a single minute's worth of requests and start returning 429 *mid-exam*,
   * so a signed-in request is counted against the pupil instead.
   */
  test("two signed-in users behind one address do not share a bucket", async () => {
    const limited = rateLimit(2);
    const { Hono } = await import("hono");
    const mini = new Hono().use(limited).get("/x", (c) => c.text("ok"));

    // No middleware, no database: the limiter reads the token's own `sub` and nothing else.
    const one = { Authorization: `Bearer ${await createAccessToken(90001)}` };
    const two = { Authorization: `Bearer ${await createAccessToken(90002)}` };

    expect((await mini.request("/x", { headers: one })).headers.get("x-ratelimit-remaining")).toBe("1");
    expect((await mini.request("/x", { headers: two })).headers.get("x-ratelimit-remaining")).toBe("1");
    await mini.request("/x", { headers: one });

    expect((await mini.request("/x", { headers: one })).status).toBe(429);
    expect((await mini.request("/x", { headers: two })).status).toBe(200);
  });

  test("an unsigned or unreadable token still counts against the address", async () => {
    const limited = rateLimit(2);
    const { Hono } = await import("hono");
    const mini = new Hono().use(limited).get("/x", (c) => c.text("ok"));
    const junk = { Authorization: "Bearer not.a.token" };

    // Brute-forcing /auth/login with a made-up bearer must not buy a fresh bucket per guess.
    await mini.request("/x", { headers: junk });
    await mini.request("/x");
    expect((await mini.request("/x", { headers: junk })).status).toBe(429);
  });

  /**
   * A file request carries no Authorization header — a browser does not attach one to a
   * <script src> — so every one of the Angular build's 123 hashed chunks was counted against
   * the *address*, and one NAT'd school lab cold-loading the SPA spent the whole room's minute
   * on static files. A 429 on a lazily loaded chunk is an Angular ChunkLoadError: a white
   * screen for everyone in that room, not something the client retries.
   */
  test("a file is not counted; a page and an API call still are", async () => {
    const limited = rateLimit(1);
    const { Hono } = await import("hono");
    const mini = new Hono().use(limited).get("/*", (c) => c.text("ok"));

    for (let i = 0; i < 5; i++) {
      const asset = await mini.request("/main-2NL5H4XD.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("x-ratelimit-limit")).toBeNull();
    }
    expect((await mini.request("/static/uploads/diagram.png")).status).toBe(200);

    // index.html has no extension, so a page load is still one counted request...
    expect((await mini.request("/exam/12")).headers.get("x-ratelimit-limit")).toBe("1");
    // ...and nothing about the API changed.
    expect((await mini.request("/api/v1/auth/login")).status).toBe(429);
  });

  /*
   * Payme signs its callbacks with HTTP Basic, and the per-user bucket only opens on Bearer,
   * so every callback server shares one address bucket. A 429 answers `{"detail": …}` on a
   * non-200 line, which is not a JSON-RPC envelope: the gateway reads it as a broken merchant
   * and their certification suite arrives in bursts. The route checks PAYME_KEY before it
   * does anything, so an unauthenticated flood costs one constant-time compare.
   */
  test("the Payme callback is never rate limited", async () => {
    const limited = rateLimit(1);
    const { Hono } = await import("hono");
    const mini = new Hono().use(limited).post("/*", (c) => c.text("ok"));

    for (let i = 0; i < 5; i++) {
      const hook = await mini.request("/api/v1/payments/payme", { method: "POST" });
      expect(hook.status).toBe(200);
      expect(hook.headers.get("x-ratelimit-limit")).toBeNull();
    }
    // The neighbouring payments routes are ordinary API traffic and stay limited.
    expect((await mini.request("/api/v1/payments/create", { method: "POST" })).status).toBe(200);
    expect((await mini.request("/api/v1/payments/create", { method: "POST" })).status).toBe(429);
  });
});
