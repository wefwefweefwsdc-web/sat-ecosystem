/**
 * POST /api/v1/telemetry/client-error — the browser half of the crash alerts.
 *
 * No Python original: this route did not exist. The contract it has to keep is therefore its
 * own, and it is short — *always answer 204, never throw, never trust the body* — so most of
 * what is tested here is the set of bodies that must NOT produce anything but a 204.
 *
 * The alert module is armed in memory with a fake sender, exactly as test/alerts.test.ts does
 * it. Nothing here can reach Telegram: test/preload.ts pins both variables empty.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { configureAlerts, flushAlerts, resetAlerts, setAlertSender } from "../src/lib/alerts";
import { app } from "./helpers";

let sent: string[] = [];

function arm() {
  configureAlerts({ chatId: "-100123", botToken: "111:fake" });
  setAlertSender(async (_token, _chat, text) => {
    sent.push(text);
    return { ok: true, status: 200, retryAfter: null };
  });
}

/** The route takes the body as text, so these are sent as text — beacons are not HttpClient. */
async function post(body: string, contentType = "application/json"): Promise<Response> {
  return app.request("/api/v1/telemetry/client-error", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

async function postJson(value: unknown): Promise<Response> {
  const res = await post(JSON.stringify(value));
  await flushAlerts(2000);
  return res;
}

beforeEach(() => {
  sent = [];
  resetAlerts();
  arm();
});

afterEach(() => {
  resetAlerts();
});

describe("telemetry — the answer is always 204", () => {
  test("a well-formed report", async () => {
    const res = await postJson({ message: "Cannot read properties of null" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  test("a body that is not JSON", async () => {
    const res = await post("<html>not json at all");
    await flushAlerts(2000);
    expect(res.status).toBe(204);
    expect(sent).toHaveLength(0);
  });

  test("an empty body", async () => {
    const res = await post("");
    expect(res.status).toBe(204);
    expect(sent).toHaveLength(0);
  });

  test("JSON that is not an object", async () => {
    for (const value of ["a string", 42, null, true, ["an", "array"]]) {
      const res = await postJson(value);
      expect(res.status).toBe(204);
    }
    expect(sent).toHaveLength(0);
  });

  test("an object with no message, or a blank one", async () => {
    expect((await postJson({ stack: "at x (y.js:1)" })).status).toBe(204);
    expect((await postJson({ message: "   " })).status).toBe(204);
    expect((await postJson({ message: 12345 })).status).toBe(204);
    expect(sent).toHaveLength(0);
  });

  test("a body far larger than any real stack is dropped unread", async () => {
    const res = await post(JSON.stringify({ message: "x", stack: "f".repeat(20_000) }));
    await flushAlerts(2000);
    expect(res.status).toBe(204);
    expect(sent).toHaveLength(0);
  });

  test("a beacon's content type is not a reason to ignore it", async () => {
    // navigator.sendBeacon(url, string) sends text/plain, and browsers have not been consistent
    // about what they send for a Blob either. This route reads the body as text for that reason;
    // the test exists so nobody later "tidies" it into validate("json", …).
    const res = await post(JSON.stringify({ message: "sent as text/plain" }), "text/plain;charset=UTF-8");
    await flushAlerts(2000);
    expect(res.status).toBe(204);
    expect(sent).toHaveLength(1);
  });
});

describe("telemetry — what the alert says", () => {
  test("the message, the name and the page it happened on", async () => {
    await postJson({
      message: "Cannot read properties of null (reading 'score')",
      name: "TypeError",
      stack: "    at ExamPage.next (main-ABC123.js:2:4471)",
      url: "https://satecosystem.uz/exam/4812?resume=1",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("browser · /exam/4812");
    expect(sent[0]).toContain("Browser/TypeError: Cannot read properties of null");
    expect(sent[0]).toContain("main-ABC123.js:2:4471");
  });

  test("the query string of the page is not repeated", async () => {
    // `/reset-password?token=…` is a real route on this site and the token in it is a live
    // credential for sixty minutes. Only the path is ever printed.
    await postJson({
      message: "boom",
      url: "https://satecosystem.uz/reset-password?token=nqz-not-a-real-token-9f2",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("browser · /reset-password");
    expect(sent[0]!.includes("nqz-not-a-real-token-9f2")).toBe(false);
  });

  test("a claimed user is labelled as a claim, because the request carries no token", async () => {
    await postJson({ message: "boom", url: "/dashboard", userId: 4812, role: "STUDENT" });
    expect(sent[0]).toContain("claims user 4812 (STUDENT)");
  });

  test("a claimed user that is not a number does not appear at all", async () => {
    await postJson({ message: "boom", url: "/dashboard", userId: "4812' or 1=1", role: {} });
    expect(sent[0]!.includes("claims user")).toBe(false);
  });

  test("no status code is invented for it", async () => {
    await postJson({ message: "boom", url: "/dashboard" });
    // A crash in the SPA is not something the API answered. "500 BROWSER /dashboard" would read
    // as if it were.
    expect(sent[0]!.includes("500 ")).toBe(false);
  });

  test("two reports of the same crash are one message", async () => {
    const body = { message: "Cannot read properties of null", name: "TypeError", url: "/exam/1" };
    await postJson(body);
    await postJson({ ...body, url: "/exam/2" });
    expect(sent).toHaveLength(1);
  });
});

describe("telemetry — it is off when alerts are", () => {
  test("a report with no chat configured is still a 204, and goes nowhere", async () => {
    resetAlerts();
    const res = await postJson({ message: "nobody is listening" });
    expect(res.status).toBe(204);
    expect(sent).toHaveLength(0);
  });
});
