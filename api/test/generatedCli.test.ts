/**
 * check:generated-accounts - checks that every account the generator issued still opens with its
 * batch password, and recreates the ones that are gone.
 *
 * The CLI runs as a child process, exactly as an operator runs it. The child reads api/.env the way
 * this test run does, so it lands on the same local database. Every case works on CLI_DOMAIN,
 * wiped before and after, and names its batch with --batch so a batch left in the development
 * database by something else never changes what a case sees.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, ilike, inArray, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { hashPassword } from "../src/lib/password";
import { numbers, parseArgs } from "../src/modules/users/generatedCli";
import { authHeaders, cleanup, post, testAdmin, tokenFor } from "./helpers";

const CLI_DOMAIN = "gen-cli-fixture.test";
const CLI_PASSWORD = "CliFixture9x";

async function wipe(): Promise<void> {
  // ilike: one case renames an account to an upper-case spelling of its address.
  await db.delete(schema.users).where(ilike(schema.users.email, `%@${CLI_DOMAIN}`));
  await db.delete(schema.generated_account_batches).where(eq(schema.generated_account_batches.domain, CLI_DOMAIN));
  await cleanup();
}

beforeEach(wipe);
afterEach(wipe);

/** Generates `count` accounts on CLI_DOMAIN through the real route; returns the batch id. */
async function generated(count: number, label: string | null = null): Promise<number> {
  const admin = await testAdmin();
  const res = await post("/users/generate-accounts", {
    headers: authHeaders(await tokenFor(admin)),
    json: { count, domain: CLI_DOMAIN, password: CLI_PASSWORD, label },
  });
  expect(res.status).toBe(201);
  return (await res.json()).id;
}

async function cli(args: string[], env: Record<string, string> = {}) {
  const run = Bun.spawn([process.execPath, "run", "src/modules/users/generatedCli.ts", ...args], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  const [code, stdout, stderr] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

const account = (n: number) => eq(schema.users.email, `${n}@${CLI_DOMAIN}`);

async function accounts() {
  return db.select().from(schema.users).where(like(schema.users.email, `%@${CLI_DOMAIN}`));
}

describe("the check", () => {
  test("counts what became of every account, lists them by number, and changes nothing", async () => {
    const id = await generated(5, "Room 4");
    await db.delete(schema.users).where(inArray(schema.users.email, [`4@${CLI_DOMAIN}`, `5@${CLI_DOMAIN}`]));
    await db.update(schema.users).set({ is_active: false }).where(account(2));
    await db.update(schema.users).set({ password_hash: await hashPassword("Different1x") }).where(account(3));
    expect((await post("/auth/login", { json: { email: `1@${CLI_DOMAIN}`, password: CLI_PASSWORD } })).status).toBe(200);
    const before = await accounts();

    const { code, stdout } = await cli(["--batch", String(id)]);
    expect(code).toBe(0);
    expect(stdout).toContain("check only - nothing will be changed");
    expect(stdout).toMatch(new RegExp(`#${id} "Room 4" gen-cli-fixture\\.test \\d{4}-\\d{2}-\\d{2}: `));
    expect(stdout).toContain(
      "5 issued · 1 ok · 2 missing · 1 inactive · 1 password changed · 2 never logged in · 1 not opened by the batch password",
    );
    expect(stdout).toContain("    missing: 4-5");
    expect(stdout).toContain("    inactive: 2");
    expect(stdout).toContain("    batch password does not open: 3");
    expect(stdout).toContain(`To recreate the missing accounts: bun run check:generated-accounts -- --commit --batch ${id}`);

    // A batch id, counts and numbers - never an address or the shared password.
    expect(stdout).not.toContain("@");
    expect(stdout).not.toContain(CLI_PASSWORD);

    const after = await accounts();
    expect(after.map((a) => [a.id, a.is_active, a.password_hash]).sort()).toEqual(
      before.map((a) => [a.id, a.is_active, a.password_hash]).sort(),
    );
  });

  test("a whole batch says so, and offers nothing to repair", async () => {
    const id = await generated(3);
    const { code, stdout } = await cli(["--batch", String(id)]);
    expect(code).toBe(0);
    expect(stdout).toContain("3 issued · 3 ok · 0 missing");
    expect(stdout).not.toContain("    missing:");
    expect(stdout).toContain("Nothing was changed.");
    expect(stdout).not.toContain("--commit --batch");
  });
});

describe("--commit", () => {
  // Two accounts survive, one on the shared hash and one on a changed one - a tie. The repair must
  // still pick the hash the batch password opens.
  test("recreates exactly the missing accounts, which open with the batch password", async () => {
    const id = await generated(4);
    const [first] = await db.select().from(schema.users).where(account(1));
    const changed = await hashPassword("Changed123x");
    await db.delete(schema.users).where(inArray(schema.users.email, [`2@${CLI_DOMAIN}`, `4@${CLI_DOMAIN}`]));
    await db.update(schema.users).set({ is_active: false }).where(account(1));
    await db.update(schema.users).set({ password_hash: changed }).where(account(3));

    const { code, stdout } = await cli(["--commit", "--batch", String(id)]);
    expect(code).toBe(0);
    expect(stdout).toContain("COMMIT - missing accounts will be recreated");
    expect(stdout).toContain(`#${id}: recreated 2 (2, 4)`);
    expect(stdout).toContain("Recreated 2 account(s). Committed.");
    expect(stdout).not.toContain("@");
    expect(stdout).not.toContain(CLI_PASSWORD);

    const rows = await accounts();
    expect(rows).toHaveLength(4);
    const byNumber = new Map(rows.map((r) => [Number(r.email.split("@")[0]), r]));

    // What somebody decided is left as they decided it.
    expect(byNumber.get(1)!.id).toBe(first!.id);
    expect(byNumber.get(1)!.is_active).toBe(false);
    expect(byNumber.get(3)!.password_hash).toBe(changed);

    // The recreated ones are built as the generator builds them, on the batch's own hash.
    for (const n of [2, 4]) {
      const row = byNumber.get(n)!;
      expect(row.role).toBe("STUDENT");
      expect(row.is_active).toBe(true);
      expect(row.is_verified).toBe(true);
      expect(row.personal_code).toHaveLength(8);
      expect(row.password_hash).toBe(first!.password_hash);
      const [sub] = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.user_id, row.id));
      expect(sub).toMatchObject({ plan: "FREE", status: "ACTIVE" });

      const login = await post("/auth/login", { json: { email: `${n}@${CLI_DOMAIN}`, password: CLI_PASSWORD } });
      expect(login.status).toBe(200);
    }

    const again = await cli(["--commit", "--batch", String(id)]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Nothing to recreate.");
    expect(await accounts()).toHaveLength(4);
  });

  test("an address held under another spelling is left alone", async () => {
    const id = await generated(2);
    await db.update(schema.users).set({ email: `2@${CLI_DOMAIN.toUpperCase()}` }).where(account(2));

    const dry = await cli(["--batch", String(id)]);
    expect(dry.stdout).toContain("1 missing");
    expect(dry.stdout).toContain("missing, but held under another spelling (left alone): 2");
    expect(dry.stdout).not.toContain("To recreate");

    const { code, stdout } = await cli(["--commit", "--batch", String(id)]);
    expect(code).toBe(0);
    expect(stdout).toContain("Nothing to recreate.");
    expect(await accounts()).toHaveLength(1);
  });

  test("without --batch it refuses and changes nothing", async () => {
    await generated(2);
    await db.delete(schema.users).where(account(2));

    const { code, stdout, stderr } = await cli(["--commit"]);
    expect(code).toBe(1);
    expect(stderr).toContain("--commit needs --batch");
    expect(stdout).not.toContain("Recreated");
    expect(await accounts()).toHaveLength(1);
  });
});

describe("refusals", () => {
  test("a batch that does not exist stops it before anything else is read", async () => {
    const { code, stderr } = await cli(["--batch", "987654321"]);
    expect(code).toBe(1);
    expect(stderr).toContain("No batch 987654321");
  });

  test("a database on another machine is refused unless named, without connecting to it", async () => {
    const remote = { DATABASE_URL: "postgresql://someone:not-a-secret@db.example.invalid:5432/sat" };
    for (const args of [[], ["--allow-remote", "other.example.invalid"]]) {
      const { code, stdout, stderr } = await cli(args, remote);
      expect(code).toBe(2);
      expect(stderr).toContain("Refusing: db.example.invalid is not this machine");
      // Host, port and database only: the credentials in the URL are never repeated.
      expect(stdout).toContain("Database: db.example.invalid:5432/sat");
      expect(stdout + stderr).not.toContain("not-a-secret");
      expect(stdout + stderr).not.toContain("someone");
    }
  });
});

describe("parseArgs", () => {
  test("defaults to a check of every batch", () => {
    expect(parseArgs([])).toEqual({ batchIds: null, commit: false, allowRemote: null });
  });

  test("collects batch ids from every --batch, once each, in either spelling", () => {
    expect(parseArgs(["--batch", "3,1, 3", "--batch=7"]).batchIds).toEqual([3, 1, 7]);
    expect(parseArgs(["--commit", "--batch", "2"])).toEqual({ batchIds: [2], commit: true, allowRemote: null });
    expect(parseArgs(["--allow-remote=db.example.com"]).allowRemote).toBe("db.example.com");
  });

  test("refuses what it cannot read rather than guessing", () => {
    const refused: [string[], string][] = [
      [["--commit"], "--commit needs --batch"],
      [["--commit=false", "--batch", "1"], "--commit takes no value"],
      [["--batch", "0"], "--batch takes batch ids"],
      [["--batch", "abc"], "--batch takes batch ids"],
      [["--batch", "1.5"], "--batch takes batch ids"],
      [["--batch", ","], "--batch takes batch ids"],
      [["--batch"], "--batch needs a value"],
      [["--batch="], "--batch needs a value"],
      [["--allow-remote"], "--allow-remote needs a value"],
      [["--all"], "Unknown option --all"],
    ];
    for (const [argv, message] of refused) expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe("numbers", () => {
  test("collapses consecutive numbers into ranges, in order", () => {
    expect(numbers(["7@x.uz", "1@x.uz", "2@x.uz", "3@x.uz", "5@x.uz", "8@x.uz"])).toBe("1-3, 5, 7-8");
    expect(numbers([])).toBe("");
  });

  test("never prints an address that is not a number, only counts it", () => {
    const out = numbers(["alice@x.uz", "1@x.uz", "bob@x.uz"]);
    expect(out).toBe("1 + 2 address(es) that are not numbered");
    expect(out).not.toContain("alice");
  });

  test("cuts a long list and says how much was left out", () => {
    const odd = Array.from({ length: 201 }, (_, i) => `${i * 2 + 1}@x.uz`);
    const out = numbers(odd);
    expect(out.endsWith(" ... and 1 more")).toBe(true);
    expect(out.split(", ")).toHaveLength(200);
  });
});
