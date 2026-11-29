/**
 * bun run check:generated-accounts -- [--batch <id,...>] [--commit] [--allow-remote <host>]
 *
 * Checks that every account the generator issued still works, and puts back the ones that are
 * gone. Without --commit it only reads.
 *
 *   --batch <id,...>         only these batches (default: every batch)
 *   --commit                 recreate the missing accounts of the batches named by --batch
 *   --allow-remote <host>    permit a database that is not on this machine, named exactly
 *
 * The database is whatever the API would use: DATABASE_URL if set, else POSTGRES_* from api/.env.
 *
 * For each batch it reports how many addresses were issued and, looked up exactly the way login
 * looks them up, how many still open with the batch's password: missing, deactivated, a password
 * that is no longer the batch's, never signed in. The batch password is checked with bcrypt, once
 * per distinct hash, so "opens with the batch password" is a fact and not an inference.
 *
 * --commit puts back only what is missing. It never resets a password a pupil changed and never
 * reactivates an account somebody switched off - both of those were somebody's decision. An
 * address that some account now holds under another spelling is left alone too, and said so.
 * Running it twice recreates nothing the second time.
 *
 * Nothing this prints is an address, a name or a password. The shared password is in plain text
 * in the batch row and a terminal is a place things get copied from, so every line is a batch
 * id, a count or an account's number within its batch.
 */
import { inArray, sql as dsql } from "drizzle-orm";
import { databaseUrl } from "../../config";
import { db, schema, sql } from "../../db/client";
import { hashPassword, verifyPassword } from "../../lib/password";
import { pgErrorOf } from "../../lib/pgError";
import { insertGeneratedUsers, lockDomain } from "./service";

const { users, generated_account_batches: batches } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

/** A long list is cut here, with a count of the rest. */
const LIST_LIMIT = 200;

interface Args {
  batchIds: number[] | null;
  commit: boolean;
  allowRemote: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { batchIds: null, commit: false, allowRemote: null };
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i]!;
    let value: string | undefined;
    const eq = flag.indexOf("=");
    if (flag.startsWith("--") && eq > 0) {
      value = flag.slice(eq + 1);
      flag = flag.slice(0, eq);
    }
    const next = (): string => {
      const v = value ?? argv[++i];
      if (v === undefined || v === "") throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--batch": {
        const ids = next()
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
        if (ids.length === 0 || ids.some((s) => !/^[1-9][0-9]{0,8}$/.test(s))) {
          throw new Error("--batch takes batch ids separated by commas, e.g. --batch 12,15");
        }
        args.batchIds = [...new Set([...(args.batchIds ?? []), ...ids.map(Number)])];
        break;
      }
      // A switch, not a setting: --commit=false must not read as --commit.
      case "--commit":
        if (value !== undefined) throw new Error(`${flag} takes no value`);
        args.commit = true;
        break;
      case "--allow-remote":
        args.allowRemote = next();
        break;
      default:
        throw new Error(`Unknown option ${flag}`);
    }
  }
  // Recreating accounts across every batch at once is not something to reach by leaving a flag off.
  if (args.commit && !args.batchIds) throw new Error("--commit needs --batch <id,...>: name the batches to repair");
  return args;
}

type Batch = typeof batches.$inferSelect;

interface Account {
  id: number;
  is_active: boolean;
  last_login_at: string | null;
  password_hash: string;
}

interface BatchReport {
  batch: Batch;
  /** Every issued address, in issue order. */
  emails: string[];
  /** Issued addresses no account holds under exactly that spelling. */
  missing: string[];
  /** Of `missing`, those some account holds under another spelling - not recreatable. */
  heldElsewhere: string[];
  inactive: string[];
  /** Existing accounts the batch password does not open. */
  refused: string[];
  passwordChanged: number;
  neverLoggedIn: number;
  ok: number;
  /** The hash most of the batch shares, when the batch password opens it. */
  sharedHash: string | null;
}

function issuedEmails(batch: Batch): string[] {
  return Array.isArray(batch.emails) ? (batch.emails as unknown[]).filter((e): e is string => typeof e === "string") : [];
}

/** Exact lookups, as login does them. */
async function accountsByEmail(emails: string[]): Promise<Map<string, Account>> {
  const found = new Map<string, Account>();
  for (let i = 0; i < emails.length; i += 1000) {
    const rows = await db
      .select({
        email: users.email,
        id: users.id,
        is_active: users.is_active,
        last_login_at: users.last_login_at,
        password_hash: users.password_hash,
      })
      .from(users)
      .where(inArray(users.email, emails.slice(i, i + 1000)));
    for (const { email, ...account } of rows) found.set(email, account);
  }
  return found;
}

/**
 * Of `emails`, those an account holds under a different spelling. The generator refuses to issue
 * such an address (claimEmails compares lower-cased) and so does the repair: `ix_users_email` is
 * case-sensitive, so recreating it would put two accounts behind one login.
 */
async function heldUnderAnotherSpelling(ex: typeof db | Tx, emails: string[]): Promise<Set<string>> {
  if (emails.length === 0) return new Set();
  const lowered = emails.map((e) => e.toLowerCase());
  const rows = await ex
    .select({ email: dsql<string>`lower(${users.email})` })
    .from(users)
    .where(inArray(dsql`lower(${users.email})`, lowered));
  const taken = new Set(rows.map((r) => r.email));
  return new Set(emails.filter((e) => taken.has(e.toLowerCase())));
}

async function inspect(batch: Batch): Promise<BatchReport> {
  const emails = issuedEmails(batch);
  const accounts = await accountsByEmail(emails);

  // One bcrypt verify per distinct hash: a batch shares one, plus one per pupil who changed theirs.
  const opens = new Map<string, boolean>();
  const tally = new Map<string, number>();
  for (const a of accounts.values()) tally.set(a.password_hash, (tally.get(a.password_hash) ?? 0) + 1);
  for (const hash of tally.keys()) opens.set(hash, await verifyPassword(batch.password, hash));

  // The hash every account was issued with. It is one the batch password opens, so those rank
  // first - otherwise a batch of two with one password changed is a coin toss - then the most
  // shared, then the string, so the answer never depends on row order.
  const [modal = null] = [...tally]
    .sort(
      (a, b) =>
        Number(opens.get(b[0])) - Number(opens.get(a[0])) ||
        b[1] - a[1] ||
        (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )
    .map(([hash]) => hash);

  const report: BatchReport = {
    batch,
    emails,
    missing: [],
    heldElsewhere: [],
    inactive: [],
    refused: [],
    passwordChanged: 0,
    neverLoggedIn: 0,
    ok: 0,
    sharedHash: modal !== null && opens.get(modal) ? modal : null,
  };
  for (const email of emails) {
    const a = accounts.get(email);
    if (!a) {
      report.missing.push(email);
      continue;
    }
    if (!a.is_active) report.inactive.push(email);
    if (!opens.get(a.password_hash)) report.refused.push(email);
    if (a.password_hash !== modal) report.passwordChanged++;
    if (a.last_login_at === null) report.neverLoggedIn++;
    if (a.is_active && opens.get(a.password_hash)) report.ok++;
  }
  const elsewhere = await heldUnderAnotherSpelling(db, report.missing);
  report.heldElsewhere = report.missing.filter((e) => elsewhere.has(e));
  return report;
}

/**
 * An account's number within its batch - the local part, which for a generated address is the
 * number written on the board. Consecutive numbers collapse into ranges.
 */
function numbers(emails: string[]): string {
  const nums: number[] = [];
  let odd = 0;
  for (const e of emails) {
    const local = e.slice(0, e.lastIndexOf("@"));
    if (/^[0-9]{1,9}$/.test(local)) nums.push(Number(local));
    else odd++;
  }
  nums.sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
    parts.push(j > i ? `${nums[i]}-${nums[j]}` : `${nums[i]}`);
    i = j + 1;
  }
  const shown = parts.slice(0, LIST_LIMIT).join(", ");
  const rest = parts.length > LIST_LIMIT ? ` ... and ${parts.length - LIST_LIMIT} more` : "";
  // A non-numeric address is not listed at all: its local part could be a name.
  const other = odd ? `${shown ? " + " : ""}${odd} address(es) that are not numbered` : "";
  return `${shown}${rest}${other}`;
}

function printReport(r: BatchReport): void {
  const { batch } = r;
  const label = batch.label ? ` "${batch.label}"` : "";
  const date = String(batch.created_at).slice(0, 10);
  console.log(
    `\n#${batch.id}${label} ${batch.domain} ${date}: ${r.emails.length} issued · ${r.ok} ok · ` +
      `${r.missing.length} missing · ${r.inactive.length} inactive · ${r.passwordChanged} password changed · ` +
      `${r.neverLoggedIn} never logged in · ${r.refused.length} not opened by the batch password`,
  );
  const recreatable = r.missing.filter((e) => !r.heldElsewhere.includes(e));
  if (recreatable.length) console.log(`    missing: ${numbers(recreatable)}`);
  if (r.heldElsewhere.length) console.log(`    missing, but held under another spelling (left alone): ${numbers(r.heldElsewhere)}`);
  if (r.inactive.length) console.log(`    inactive: ${numbers(r.inactive)}`);
  if (r.refused.length) console.log(`    batch password does not open: ${numbers(r.refused)}`);
}

interface Repair {
  batchId: number;
  created: string[];
}

/**
 * Recreates the missing accounts of `reports`' batches in one transaction: all of them or none.
 * Each domain is locked the way the generator locks it, in a fixed order, so a repair and a
 * generation on the same domain run one after the other.
 */
async function repair(reports: BatchReport[]): Promise<Repair[]> {
  // bcrypt before the locks, so the locks are held for queries only. The batch's own shared hash
  // is reused when the batch password still opens it: the repaired accounts then read as part of
  // the batch rather than as "password changed".
  const hashes = new Map<number, string>();
  for (const r of reports) {
    if (r.missing.length === 0) continue;
    hashes.set(r.batch.id, r.sharedHash ?? (await hashPassword(r.batch.password)));
  }
  if (hashes.size === 0) return [];

  const now = new Date().toISOString();
  try {
    return await db.transaction(
      async (tx) => {
        const domains = [...new Set(reports.filter((r) => hashes.has(r.batch.id)).map((r) => r.batch.domain))].sort();
        for (const domain of domains) await lockDomain(tx, domain);

        const done: Repair[] = [];
        for (const r of reports) {
          const hash = hashes.get(r.batch.id);
          if (!hash) continue;
          // Read again behind the lock: what was missing a moment ago may not be now.
          const present = await tx
            .select({ email: users.email })
            .from(users)
            .where(inArray(users.email, r.missing));
          const held = new Set(present.map((p) => p.email));
          const elsewhere = await heldUnderAnotherSpelling(tx, r.missing.filter((e) => !held.has(e)));
          const todo = r.missing.filter((e) => !held.has(e) && !elsewhere.has(e));
          await insertGeneratedUsers(tx, todo, hash, now);
          done.push({ batchId: r.batch.id, created: todo });
        }
        return done;
      },
      { isolationLevel: "read committed" },
    );
  } catch (e) {
    const pg = pgErrorOf(e);
    if (!pg) throw e;
    // The insert's parameters are addresses and a password hash; only the SQLSTATE leaves here.
    throw new Error(`recreating accounts failed, nothing was written: SQLSTATE ${pg.code}${pg.constraint ? ` (${pg.constraint})` : ""}`);
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // Where this is about to read or write, said before anything is read - host, port and database only.
  const target = new URL(databaseUrl);
  const host = target.hostname;
  console.log(`Database: ${host}:${target.port || "5432"}${target.pathname}`);
  console.log(`Mode:     ${args.commit ? "COMMIT - missing accounts will be recreated" : "check only - nothing will be changed"}`);
  if (!LOCAL_HOSTS.includes(host) && args.allowRemote !== host) {
    console.error(`\nRefusing: ${host} is not this machine. Pass --allow-remote ${host} if that is really where this belongs.`);
    return 2;
  }

  const rows = await db
    .select()
    .from(batches)
    .where(args.batchIds ? inArray(batches.id, args.batchIds) : undefined)
    .orderBy(batches.id);
  if (args.batchIds) {
    const unknown = args.batchIds.filter((id) => !rows.some((b) => b.id === id));
    if (unknown.length) {
      console.error(`\nNo batch ${unknown.join(", ")} - nothing was read further.`);
      return 1;
    }
  }
  if (rows.length === 0) {
    console.log("\nNo batches have been generated.");
    return 0;
  }

  const reports: BatchReport[] = [];
  for (const batch of rows) {
    const r = await inspect(batch);
    reports.push(r);
    printReport(r);
  }

  const sum = (f: (r: BatchReport) => number) => reports.reduce((n, r) => n + f(r), 0);
  const recreatable = reports.filter((r) => r.missing.length > r.heldElsewhere.length);
  console.log(
    `\n${reports.length} batch(es), ${sum((r) => r.emails.length)} address(es): ${sum((r) => r.ok)} ok, ` +
      `${sum((r) => r.missing.length)} missing, ${sum((r) => r.inactive.length)} inactive, ` +
      `${sum((r) => r.refused.length)} not opened by their batch password.`,
  );

  if (!args.commit) {
    if (recreatable.length) {
      const ids = recreatable.map((r) => r.batch.id).join(",");
      console.log(`Nothing was changed. To recreate the missing accounts: bun run check:generated-accounts -- --commit --batch ${ids}`);
    } else {
      console.log("Nothing was changed.");
    }
    return 0;
  }

  const done = await repair(reports.map((r) => ({ ...r, missing: r.missing.filter((e) => !r.heldElsewhere.includes(e)) })));
  const created = done.reduce((n, d) => n + d.created.length, 0);
  for (const d of done) {
    if (d.created.length) console.log(`#${d.batchId}: recreated ${d.created.length} (${numbers(d.created)})`);
  }
  console.log(created ? `\nRecreated ${created} account(s). Committed.` : "\nNothing to recreate.");
  return 0;
}

if (import.meta.main) {
  let code = 1;
  try {
    code = await main();
  } catch (err) {
    // A driver error can quote the statement's parameters; print only its first line.
    console.error(`\nFailed: ${((err as Error).message ?? String(err)).split("\n")[0]}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
  process.exit(code);
}

export { parseArgs, numbers };
