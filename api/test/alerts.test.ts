/**
 * Crash alerts — lib/alerts, middleware/requestId, and the two hooks in lib/errors.ts.
 *
 * There is no Python original: FastAPI logged its tracebacks and that was the end of them.
 *
 * Most of this drives a small Hono app built here rather than the real one, because what is
 * under test is the *classification* — which statuses alert, which do not, what the message
 * contains, what the valves do — and a purpose-built app can produce a 503 and a returned 500
 * on demand where the real one needs a broken sidecar. The last block does use the real app,
 * once, to prove the wiring in app.ts actually fires and fires only once.
 *
 * Every test arms the module in memory with a fake sender. Nothing here can reach Telegram:
 * test/preload.ts pins both variables empty, so the module boots disarmed and stays that way
 * for every other suite.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { settings } from "../src/config";
import {
  alertsArmed,
  alertStats,
  configureAlerts,
  faultWatch,
  flushAlerts,
  reportError,
  resetAlerts,
  setAlertSender,
} from "../src/lib/alerts";
import { fingerprint, normalizeMessage } from "../src/lib/alerts/fingerprint";
import { redact, resetRedactionCache } from "../src/lib/alerts/redact";
import { ApiError, onError, notFound, serverError } from "../src/lib/errors";
import { requestId } from "../src/middleware/requestId";
import { app as realApp, authHeaders, cleanup, get, testAdmin, tokenFor } from "./helpers";

// -----------------------------------------------------------------------------------------------
// Harness
// -----------------------------------------------------------------------------------------------

let sent: string[] = [];
let status = 200;

/** Stands in for lib/alerts/telegram.ts. `status` is what Telegram is pretending to answer. */
function fakeSender() {
  setAlertSender(async (_token, _chat, text) => {
    sent.push(text);
    return { ok: status < 400, status, retryAfter: status === 429 ? 30 : null };
  });
}

function arm() {
  configureAlerts({ chatId: "-100123", botToken: "111:fake" });
  fakeSender();
}

type Vars = { Variables: { user: { id: number; role: string } } };

/** requestId → faultWatch → routes → onError: the same order app.ts mounts them in. */
function miniApp() {
  const app = new Hono<Vars>();
  app.use(requestId());
  app.use(faultWatch());

  app.get("/boom", () => {
    throw new Error("everything is on fire");
  });
  app.get("/thrown-500", () => {
    throw serverError("Failed to send email: mailbox full");
  });
  app.get("/thrown-503", () => {
    throw new ApiError(503, "AI service unavailable");
  });
  app.get("/missing", () => {
    throw notFound("Test not found");
  });
  app.get("/returned-500", (c) => c.text("upstream said no", 500));
  app.get("/returned-502", (c) => c.text("bad gateway", 502));
  app.get("/thing/:id", (c) => {
    throw notFound(`Test ${c.req.param("id")} not found`);
  });
  app.get("/thing-500/:id", (c) => {
    throw serverError(`Test ${c.req.param("id")} exploded`);
  });
  app.get("/as-user", (c) => {
    c.set("user", { id: 4812, role: "STUDENT" });
    throw serverError("boom while signed in");
  });
  app.get("/weird", () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw { refresh_token: "a-token-that-must-not-travel" };
  });
  app.get("/leaky", () => {
    throw serverError(`connection failed for user postgres password=${settings.jwt_secret_key}`);
  });

  app.onError(onError);
  return app;
}

let mini: ReturnType<typeof miniApp>;

beforeEach(() => {
  resetAlerts();
  resetRedactionCache();
  sent = [];
  status = 200;
  mini = miniApp();
});

afterEach(() => {
  resetAlerts();
});

/** One request plus the queue drain, which is what a real caller never waits for. */
async function hit(path: string, headers: Record<string, string> = {}) {
  const res = await mini.request(path, { headers });
  await flushAlerts(2000);
  return res;
}

// -----------------------------------------------------------------------------------------------
// Armed / disarmed
// -----------------------------------------------------------------------------------------------

describe("alerts — armed and disarmed", () => {
  test("the shipped default is off, and off means nothing is sent", async () => {
    expect(alertsArmed()).toBe(false);
    setAlertSender(async (_t, _c, text) => {
      sent.push(text);
      return { ok: true, status: 200, retryAfter: null };
    });

    const res = await hit("/boom");
    expect(res.status).toBe(500);
    expect(sent).toHaveLength(0);
  });

  test("one variable alone is not enough to arm it", () => {
    configureAlerts({ chatId: "-100123" });
    expect(alertsArmed()).toBe(false);
    configureAlerts({ botToken: "111:fake" });
    expect(alertsArmed()).toBe(true);
  });
});

// -----------------------------------------------------------------------------------------------
// What counts as an error
// -----------------------------------------------------------------------------------------------

describe("alerts — classification", () => {
  test("an unhandled throw is reported", async () => {
    arm();
    await hit("/boom");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Error: everything is on fire");
    expect(sent[0]).toContain("500 GET /boom");
  });

  test("a deliberate serverError() is reported too — a 500 is always a bug", async () => {
    arm();
    await hit("/thrown-500");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Failed to send email: mailbox full");
  });

  test("a 503 is not reported: an unconfigured service is not a crash", async () => {
    arm();
    const res = await hit("/thrown-503");
    expect(res.status).toBe(503);
    expect(sent).toHaveLength(0);
  });

  test("404 and 502 are not reported either", async () => {
    arm();
    expect((await hit("/missing")).status).toBe(404);
    expect((await hit("/returned-502")).status).toBe(502);
    expect(sent).toHaveLength(0);
  });

  test("a 500 that was returned rather than thrown is caught by faultWatch", async () => {
    arm();
    const res = await hit("/returned-500");
    expect(res.status).toBe(500);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("500 GET /returned-500");
    expect(sent[0]).toContain("without throwing");
  });

  test("a thrown 500 is reported once, not once per layer", async () => {
    arm();
    await hit("/boom");
    expect(sent).toHaveLength(1);
  });
});

// -----------------------------------------------------------------------------------------------
// The wire is untouched
// -----------------------------------------------------------------------------------------------

describe("alerts — the response is unchanged", () => {
  test("an unhandled 500 still answers Starlette's plain text, byte for byte", async () => {
    arm();
    const res = await hit("/boom");
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("a thrown ApiError still answers {detail}", async () => {
    arm();
    const res = await hit("/thrown-500");
    expect(await res.json()).toEqual({ detail: "Failed to send email: mailbox full" });
  });
});

// -----------------------------------------------------------------------------------------------
// The message
// -----------------------------------------------------------------------------------------------

describe("alerts — what the message says", () => {
  test("it carries the route, the class, the message and a frame", async () => {
    arm();
    await hit("/boom");
    const text = sent[0]!;
    expect(text).toContain("500 GET /boom");
    expect(text).toContain("Error: everything is on fire");
    expect(text).toContain("alerts.test.ts");
  });

  test("the request id in the message is the one in the response header", async () => {
    arm();
    const res = await hit("/boom");
    const id = res.headers.get("x-request-id");
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(sent[0]).toContain(`req ${id}`);
  });

  test("a caller-supplied request id is honoured, and a hostile one is not", async () => {
    arm();
    const good = await hit("/boom", { "x-request-id": "web-abc.123" });
    expect(good.headers.get("x-request-id")).toBe("web-abc.123");

    resetAlerts();
    arm();
    // Spaces and angle brackets are legal in a header value but not in an id we are going to
    // print, so this one is replaced rather than echoed. A newline cannot be tested from here at
    // all: `new Request` refuses to build the header, which is the layer below doing the job.
    const bad = await mini.request("/boom", { headers: { "x-request-id": "a b <script>" } });
    expect(bad.headers.get("x-request-id")).toMatch(/^[0-9a-f]{8}$/);
  });

  test("a signed-in request carries the id and the role, and nothing else about them", async () => {
    arm();
    await hit("/as-user");
    expect(sent[0]).toContain("user 4812 (STUDENT)");
  });

  test("a thrown value that is not an Error is described, never serialized", async () => {
    arm();
    // Hono rethrows anything that is not an `Error` instance instead of handing it to onError
    // (hono/dist/compose.js:24), so a throw like this leaves the app entirely. In production it
    // lands in the `error()` hook on Bun.serve, which calls reportError with no Context — the
    // same path taken below. Asserted here so the hook's reason for existing stays documented.
    let escaped: unknown = null;
    try {
      await mini.request("/weird");
    } catch (err) {
      escaped = err;
    }
    expect(escaped).not.toBeNull();

    reportError({
      error: escaped,
      status: 500,
      method: "GET",
      path: "/weird",
    });
    await flushAlerts(2000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("a non-Error value was thrown (object)");
    expect(sent[0]!.includes("a-token-that-must-not-travel")).toBe(false);
  });
});

// -----------------------------------------------------------------------------------------------
// Redaction
// -----------------------------------------------------------------------------------------------

describe("alerts — redaction", () => {
  test("a real secret never survives into the text", async () => {
    arm();
    await hit("/leaky");
    expect(sent).toHaveLength(1);
    // Asserted on a boolean, not with `not.toContain`, so a failure prints `true` rather than
    // printing the key it was supposed to be hiding.
    expect(sent[0]!.includes(settings.jwt_secret_key)).toBe(false);
    expect(sent[0]).toContain("[redacted]");
  });

  test("any env var that looks like a credential is covered, not just the named ones", () => {
    process.env.SOMETHING_ELSE_API_KEY = "zx-not-a-real-credential-42";
    resetRedactionCache();
    try {
      const out = redact("upstream said: Bearer zx-not-a-real-credential-42");
      expect(out).toBe("upstream said: Bearer [redacted]");
    } finally {
      delete process.env.SOMETHING_ELSE_API_KEY;
      resetRedactionCache();
    }
  });

  test("a short value is not treated as a secret — it would blank half the alert", () => {
    process.env.TINY_TOKEN = "dev";
    resetRedactionCache();
    try {
      expect(redact("the dev environment")).toBe("the dev environment");
    } finally {
      delete process.env.TINY_TOKEN;
      resetRedactionCache();
    }
  });
});

// -----------------------------------------------------------------------------------------------
// Fingerprints
// -----------------------------------------------------------------------------------------------

describe("alerts — sameness", () => {
  test("the ids inside a message are not part of what makes it the same error", () => {
    expect(normalizeMessage("Test 4812 not found")).toBe(normalizeMessage("Test 5501 not found"));
    expect(normalizeMessage("no user for a@b.com")).toBe(normalizeMessage("no user for c@d.org"));
  });

  test("the route is", () => {
    const of = (route: string) => fingerprint({ name: "Error", message: "x", frame: null, route });
    expect(of("GET /a")).not.toBe(of("GET /b"));
  });

  test("the same bug twice inside the cooldown is one message", async () => {
    arm();
    await hit("/boom");
    await hit("/boom");
    await hit("/boom");
    expect(sent).toHaveLength(1);
  });

  test("the same bug on two ids is still one message", async () => {
    arm();
    await hit("/thing-500/1");
    await hit("/thing-500/2");
    expect(sent).toHaveLength(1);
    // The id is stamped out of the *fingerprint*, not out of the message: the one alert that did
    // go still names the request that produced it.
    expect(sent[0]).toContain("500 GET /thing-500/1");
  });

  test("two different bugs are two messages", async () => {
    arm();
    await hit("/boom");
    await hit("/thrown-500");
    expect(sent).toHaveLength(2);
  });
});

// -----------------------------------------------------------------------------------------------
// Valves
// -----------------------------------------------------------------------------------------------

describe("alerts — the valves", () => {
  test("a burst inside one tick is capped by the queue, not by the budget", async () => {
    arm();
    for (let i = 0; i < 25; i++) {
      reportError({ error: new Error(`distinct failure ${String.fromCharCode(97 + i)}`), path: "/x" });
    }
    await flushAlerts(2000);
    // Ten, not twenty. reportError is synchronous, so all twenty-five land before the sender has
    // had a single turn of the loop, and QUEUE_MAX is the valve that acts first. The other
    // fifteen are counted, not lost: five were refused a token, ten found the queue full.
    expect(sent).toHaveLength(10);
    expect(alertStats().suppressed).toBe(15);
  });

  test("the per-window budget stops at twenty and counts the rest", async () => {
    arm();
    // Flushing between each one keeps the queue empty, so the budget is the only valve in play --
    // which is the shape a real incident has: errors arriving over seconds, not in one tick.
    for (let i = 0; i < 25; i++) {
      reportError({ error: new Error(`distinct failure ${String.fromCharCode(97 + i)}`), path: "/x" });
      await flushAlerts(2000);
    }
    expect(sent).toHaveLength(20);
    expect(alertStats().tokens).toBe(0);
    expect(alertStats().suppressed).toBe(5);
  });

  test("what a valve dropped rides along on the next message that gets through", async () => {
    arm();
    for (let i = 0; i < 12; i++) {
      reportError({ error: new Error(`distinct failure ${String.fromCharCode(97 + i)}`), path: "/x" });
    }
    await flushAlerts(2000);
    expect(sent).toHaveLength(10);
    // None of the ten carries a tally: each was composed before the queue was full.
    expect(sent.join("|")).not.toContain("further error");
    expect(alertStats().suppressed).toBe(2);

    // The queue has drained and the window still has tokens, so the next error gets through --
    // and takes the tally out with it.
    reportError({ error: new Error("the one after the burst"), path: "/x" });
    await flushAlerts(2000);
    expect(sent).toHaveLength(11);
    expect(sent[10]).toContain("(+2 further errors not sent)");
    expect(alertStats().suppressed).toBe(0);
  });

  test("a 429 from Telegram empties the queue and spends the rest of the window silent", async () => {
    arm();
    status = 429;
    reportError({ error: new Error("the first one"), path: "/x" });
    await flushAlerts(2000);
    expect(sent).toHaveLength(1); // it was offered once; Telegram refused it

    status = 200;
    reportError({ error: new Error("the second one"), path: "/y" });
    await flushAlerts(2000);
    expect(sent).toHaveLength(1); // the bucket is empty, so nothing more was even queued
    expect(alertStats().tokens).toBe(0);
  });

  test("a sender that throws drops its message instead of retrying forever", async () => {
    arm();
    setAlertSender(async () => {
      throw new Error("no network");
    });
    reportError({ error: new Error("into the void"), path: "/x" });
    await flushAlerts(2000);
    expect(alertStats().queued).toBe(0);
  });

  test("flushAlerts gives up on its deadline rather than holding the shutdown open", async () => {
    arm();
    setAlertSender(
      () => new Promise(() => {}) as Promise<{ ok: boolean; status: number; retryAfter: number | null }>,
    );
    reportError({ error: new Error("a send that never lands"), path: "/x" });
    const started = Date.now();
    await flushAlerts(150);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

// -----------------------------------------------------------------------------------------------
// The real app
// -----------------------------------------------------------------------------------------------

describe("alerts — wired into the real app", () => {
  test("a genuine 500 on a real route reports exactly once", async () => {
    await cleanup();
    const admin = await testAdmin();
    arm();

    // A query parameter FastAPI never validated: it reaches Postgres as an unknown enum label
    // and crashes there. Externally reachable, which is precisely why it is worth an alert.
    const res = await get("/questions?domain=nonsense", {
      headers: authHeaders(await tokenFor(admin)),
    });
    await flushAlerts(2000);

    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("500 GET /api/v1/questions");
    expect(sent[0]).toContain(`user ${admin.id} (ADMIN)`);

    await cleanup();
  });

  test("every request through the real app carries a correlation id", async () => {
    const res = await realApp.request("/health");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f]{8}$/);
  });
});
