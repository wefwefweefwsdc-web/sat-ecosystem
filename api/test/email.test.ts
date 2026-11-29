/**
 * lib/email - nothing is ever mailed to a login the account generator made.
 *
 * Those addresses have no inbox behind them, and the default domain does not even resolve: whoever
 * registered it would receive every reset link sent to one and could take the account over. The
 * guard sits in `sendEmail`, the single sender, so reset, broadcast and score report are all
 * covered by it.
 *
 * `settings.resend_api_key` is blank for a test run (test/preload.ts). The cases that need to see
 * whether a message *would* have gone out set a fake key and replace `fetch` for the duration,
 * so no request ever leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { GENERATED_ACCOUNT_DEFAULT_DOMAIN } from "@sat/contracts";
import { settings } from "../src/config";
import { db, schema } from "../src/db/client";
import { isGeneratedLogin, sendEmail } from "../src/lib/email";
import { authHeaders, cleanup, createUser, post, testAdmin, tokenFor } from "./helpers";

const GEN_DOMAIN = "gen-email-fixture.test";

async function wipe(): Promise<void> {
  await db.delete(schema.users).where(like(schema.users.email, `%@${GEN_DOMAIN}`));
  await db.delete(schema.generated_account_batches).where(eq(schema.generated_account_batches.domain, GEN_DOMAIN));
  await cleanup();
}

beforeEach(wipe);
afterEach(wipe);

/** Generates `count` accounts on GEN_DOMAIN through the real route and returns their addresses. */
async function generated(count: number): Promise<string[]> {
  const admin = await testAdmin();
  const res = await post("/users/generate-accounts", {
    headers: authHeaders(await tokenFor(admin)),
    json: { count, domain: GEN_DOMAIN, password: "Generated1" },
  });
  expect(res.status).toBe(201);
  return (await res.json()).emails;
}

/** Runs `body` with a fake Resend key and a recording `fetch`; restores both whatever happens. */
async function withFakeResend(body: (calls: string[]) => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  const realKey = settings.resend_api_key;
  const calls: string[] = [];
  settings.resend_api_key = "re_fake_for_tests";
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify({ id: "fake" }), { status: 200 });
  }) as typeof fetch;
  try {
    await body(calls);
  } finally {
    globalThis.fetch = realFetch;
    settings.resend_api_key = realKey;
  }
}

describe("isGeneratedLogin", () => {
  test("an address a batch issued is a generated login, in any case and with stray spaces", async () => {
    const [first] = await generated(2);
    expect(await isGeneratedLogin(first!)).toBe(true);
    expect(await isGeneratedLogin(` ${first!.toUpperCase()} `)).toBe(true);
  });

  test("every address on the default domain is one, issued or not", async () => {
    expect(await isGeneratedLogin(`999999@${GENERATED_ACCOUNT_DEFAULT_DOMAIN}`)).toBe(true);
    expect(await isGeneratedLogin(`someone@${GENERATED_ACCOUNT_DEFAULT_DOMAIN.toUpperCase()}`)).toBe(true);
  });

  test("a real user on a domain someone once generated on is not silenced", async () => {
    await generated(1);
    await createUser({ email: `teacher@${GEN_DOMAIN}` });
    expect(await isGeneratedLogin(`teacher@${GEN_DOMAIN}`)).toBe(false);
    // Past the batch's range: the batch lists its own addresses, nothing else on the domain.
    expect(await isGeneratedLogin(`2@${GEN_DOMAIN}`)).toBe(false);
  });

  test("an ordinary address is not one", async () => {
    expect(await isGeneratedLogin("pupil@example.com")).toBe(false);
  });
});

describe("sendEmail", () => {
  test("a generated login is skipped before Resend is ever called", async () => {
    const [address] = await generated(1);
    const log = spyOn(console, "log");
    try {
      await withFakeResend(async (calls) => {
        await sendEmail(address!, "Subject", "<p>body</p>");
        await sendEmail(`7@${GENERATED_ACCOUNT_DEFAULT_DOMAIN}`, "Subject", "<p>body</p>");
        expect(calls).toHaveLength(0);
      });
      const lines = log.mock.calls.map((args) => String(args[0]));
      expect(lines.filter((l) => l === "[EMAIL] skipped: generated login")).toHaveLength(2);
      // The skip names no address: the log is not a list of generated logins.
      expect(lines.some((l) => l.includes(address!))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  test("any other address still goes out", async () => {
    await withFakeResend(async (calls) => {
      await sendEmail("pupil@example.com", "Subject", "<p>body</p>");
      expect(calls).toEqual(["https://api.resend.com/emails"]);
    });
  });
});

describe("POST /auth/forgot-password for a generated login", () => {
  test("answers exactly as for anyone else, and mails nothing", async () => {
    const [address] = await generated(1);
    await withFakeResend(async (calls) => {
      const res = await post("/auth/forgot-password", { json: { email: ` ${address!} ` } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ message: "If that email exists, a reset link has been sent", success: true });
      expect(calls).toHaveLength(0);
    });
  });
});
