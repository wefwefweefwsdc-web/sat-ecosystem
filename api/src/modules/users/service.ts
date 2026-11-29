/**
 * Bulk account generation.
 *
 * A learning centre sells to pupils who cannot work a sign-up form, so the centre signs them up:
 * a stack of numbered addresses on one domain, all sharing one password that goes on the board.
 *
 * The rule that makes the feature safe to use twice is that a number is never re-issued. The
 * watermark is the greater of "highest number in `users` on this domain" and "highest number any
 * past batch consumed" — the second half is why the batch table exists, because deleting a
 * generated account must not quietly free its address for somebody else.
 *
 * Two admins generating on the same domain at once would both read the same watermark, so a batch
 * takes a per-domain advisory lock first and does all of its reading and writing behind it.
 */
import { desc, eq, inArray, sql } from "drizzle-orm";
import type { GeneratedAccountBatch, GeneratedBatchHealth } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { ApiError, conflict } from "../../lib/errors";
import { hashPassword } from "../../lib/password";
import { pgErrorOf } from "../../lib/pgError";
import { generatePersonalCode, iso } from "../../lib/serialize";

const { users, subscriptions, generated_account_batches: batches } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ex = typeof db | Tx;

/**
 * Serialises every generation on `domain` until the caller's transaction ends. Run it first,
 * under READ COMMITTED, so each statement after it sees the batch the previous holder committed.
 */
export async function lockDomain(tx: Tx, domain: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`generate-accounts:${domain}`}))`);
}

/** Nine digits keeps the cast below inside a 32-bit int with room to spare. */
const NUMERIC_LOCAL_PART = "^[0-9]{1,9}$";

/**
 * The highest number ever issued on `domain`, whether or not the account still exists.
 *
 * The `users` half is a sequential scan — `LIKE '%@domain'` cannot use `ix_users_email` — but it
 * runs once per batch, not once per account, and the alternative is trusting that nobody has
 * ever created one of these addresses by hand.
 */
async function watermark(ex: Ex, domain: string): Promise<number> {
  const live = await ex.execute(sql`
    SELECT COALESCE(MAX(
      CASE WHEN split_part(email, '@', 1) ~ ${NUMERIC_LOCAL_PART}
           THEN CAST(split_part(email, '@', 1) AS INTEGER) END
    ), 0) AS n
    FROM users
    WHERE lower(email) LIKE ${`%@${domain}`}
  `);
  const [issued] = await ex
    .select({ n: sql<number>`COALESCE(MAX(${batches.last_number}), 0)` })
    .from(batches)
    .where(eq(batches.domain, domain));

  const fromUsers = Number((live as unknown as { n: number }[])[0]?.n ?? 0);
  return Math.max(fromUsers, Number(issued?.n ?? 0));
}

/**
 * Walk up from `start` collecting `count` addresses nobody holds.
 *
 * Above the watermark there should be nothing to skip, so the loop normally runs once. It exists
 * because the admin asked for the addresses to be checked rather than assumed, and because an
 * address created by hand outside this feature is exactly the case the watermark cannot see.
 */
async function claimEmails(
  ex: Ex,
  domain: string,
  count: number,
  start: number,
): Promise<{ emails: string[]; last: number }> {
  const emails: string[] = [];
  let next = start;

  for (let round = 0; emails.length < count && round < 20; round++) {
    const candidates: string[] = [];
    for (let i = emails.length; i < count; i++) candidates.push(`${next++}@${domain}`);

    const rows = await ex
      .select({ email: sql<string>`lower(${users.email})` })
      .from(users)
      .where(inArray(sql`lower(${users.email})`, candidates));
    const taken = new Set(rows.map((r) => r.email));

    for (const candidate of candidates) if (!taken.has(candidate)) emails.push(candidate);
  }

  if (emails.length < count) {
    throw conflict(`Could not find ${count} free addresses on ${domain}`);
  }
  // `next - 1`, not the last email issued: a number skipped because somebody already held it is
  // still spent. If that account is later deleted, its address must not come back round.
  return { emails, last: next - 1 };
}

/** `uq_users_personal_code` aborts the whole insert on a collision, so check before inserting. */
async function freePersonalCodes(ex: Ex, count: number): Promise<string[]> {
  const codes = new Set<string>();

  for (let round = 0; round < 10; round++) {
    while (codes.size < count) codes.add(generatePersonalCode());
    const rows = await ex
      .select({ code: users.personal_code })
      .from(users)
      .where(inArray(users.personal_code, [...codes]));
    if (rows.length === 0) return [...codes];
    for (const row of rows) codes.delete(row.code);
  }
  throw conflict("Could not allocate personal codes for this batch");
}

/**
 * Inserts one generated pupil per address - STUDENT, active, verified, on a FREE subscription -
 * all sharing `passwordHash`. The generator and the repair CLI both come through here, so an
 * account recreated later is built exactly like the one first issued. Returns the new ids.
 */
export async function insertGeneratedUsers(
  tx: Tx,
  emails: string[],
  passwordHash: string,
  now: string,
): Promise<number[]> {
  if (emails.length === 0) return [];
  const codes = await freePersonalCodes(tx, emails.length);

  const inserted = await tx
    .insert(users)
    .values(
      emails.map((email, i) => ({
        email,
        password_hash: passwordHash,
        full_name: null,
        phone: null,
        role: "STUDENT" as const,
        is_active: true,
        // Nobody is ever going to open the inbox of 7@satecosystem.com, so the account has to
        // arrive already verified or it is a login that cannot be used.
        is_verified: true,
        total_points: 0,
        level: 1,
        personal_code: codes[i]!,
        created_at: now,
        updated_at: now,
      })),
    )
    .returning({ id: users.id });

  await tx.insert(subscriptions).values(
    inserted.map((u) => ({
      user_id: u.id,
      plan: "FREE" as const,
      status: "ACTIVE" as const,
      created_at: now,
      updated_at: now,
    })),
  );
  return inserted.map((u) => u.id);
}

export interface GenerateAccountsInput {
  count: number;
  domain: string;
  password: string;
  label: string | null;
  adminId: number;
}

export async function generateAccounts(input: GenerateAccountsInput): Promise<GeneratedAccountBatch> {
  const { count, domain, password, label, adminId } = input;

  // One hash for the whole batch. Per-row salts would buy nothing — every account here has the
  // same password and it is read aloud to the room — and at cost 12 they would turn a
  // five-hundred-account batch into several minutes of CPU inside one request. It is computed
  // before the lock so the lock is held for queries only.
  const password_hash = await hashPassword(password);
  const now = new Date().toISOString();

  let batch: BatchRow;
  try {
    batch = await db.transaction(
      async (tx) => {
        await lockDomain(tx, domain);
        const start = (await watermark(tx, domain)) + 1;
        const { emails, last } = await claimEmails(tx, domain, count, start);
        await insertGeneratedUsers(tx, emails, password_hash, now);

        const [row] = await tx
          .insert(batches)
          .values({
            label,
            domain,
            password,
            first_number: start,
            last_number: last,
            emails,
            created_by: adminId,
            created_at: now,
          })
          .returning();
        return row!;
      },
      { isolationLevel: "read committed" },
    );
  } catch (e) {
    // claimEmails and freePersonalCodes refuse with a conflict of their own; it says nothing secret.
    if (e instanceof ApiError) throw e;
    const pg = pgErrorOf(e);
    // The lock serialises generators, not a pupil registering one of these addresses by hand or
    // taking a personal code in the same instant. Nothing was written; a second try goes past it.
    if (pg?.code === "23505") throw conflict("An address or code in this batch was taken meanwhile. Try again.");
    // The batch insert's parameters carry the shared password in plain text, and a Drizzle error's
    // message prints them - whether or not its cause carries a SQLSTATE pgErrorOf recognises. Only
    // the code, if there is one, leaves this function.
    const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
    const code = pg?.code ?? (typeof cause?.code === "string" ? cause.code : "none");
    throw new Error(`generate_accounts failed: SQLSTATE ${code}`);
  }

  const [admin] = await db.select({ full_name: users.full_name, email: users.email }).from(users).where(eq(users.id, adminId));
  const health = await batchHealth(db, [batch.id]);
  return toBatch(batch, admin?.full_name ?? admin?.email ?? null, health.get(batch.id));
}

/** Past generations, newest first — what the admin re-opens to copy a list out again. */
export async function listGeneratedBatches(): Promise<GeneratedAccountBatch[]> {
  const rows = await db
    .select({ batch: batches, creator_name: users.full_name, creator_email: users.email })
    .from(batches)
    .leftJoin(users, eq(batches.created_by, users.id))
    .orderBy(desc(batches.created_at));

  const health = await batchHealth(db);
  return rows.map((r) => toBatch(r.batch, r.creator_name ?? r.creator_email ?? null, health.get(r.batch.id)));
}

/**
 * What became of each batch's addresses since they were issued: one statement over the batches'
 * own address lists, each looked up by exact address - the way login looks it up, and so through
 * `ix_users_email`.
 *
 * `password_changed` is measured against the hash most of the batch still shares. Every account
 * in a batch was inserted with one hash string, so an account whose hash differs has had its
 * password changed since - by the pupil, or by an admin. It cannot say whether the shared password
 * still opens the rest; that takes bcrypt, and `check:generated-accounts` does it.
 *
 * `ids` narrows it to those batches; without it every batch is counted. A batch with no row here
 * (an empty address list) has nothing to report.
 */
export async function batchHealth(ex: Ex, ids?: number[]): Promise<Map<number, GeneratedBatchHealth>> {
  if (ids && ids.length === 0) return new Map();
  const only = ids ? sql`WHERE b.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const rows = (await ex.execute(sql`
    WITH issued AS (
      SELECT b.id AS batch_id, e.email
      FROM generated_account_batches b
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(b.emails) = 'array' THEN b.emails ELSE '[]'::jsonb END
      ) AS e(email)
      ${only}
    ),
    held AS (
      SELECT i.batch_id, u.id, u.is_active, u.last_login_at, u.password_hash
      FROM issued i
      LEFT JOIN users u ON u.email = i.email
    ),
    modal AS (
      SELECT DISTINCT ON (batch_id) batch_id, password_hash
      FROM held
      WHERE id IS NOT NULL
      GROUP BY batch_id, password_hash
      ORDER BY batch_id, count(*) DESC, password_hash
    )
    SELECT h.batch_id,
           count(h.id)::int AS found,
           (count(*) - count(h.id))::int AS missing,
           count(*) FILTER (WHERE h.id IS NOT NULL AND NOT h.is_active)::int AS inactive,
           count(*) FILTER (WHERE h.id IS NOT NULL AND h.last_login_at IS NULL)::int AS never_logged_in,
           count(*) FILTER (
             WHERE h.id IS NOT NULL AND h.password_hash IS DISTINCT FROM m.password_hash
           )::int AS password_changed
    FROM held h
    LEFT JOIN modal m USING (batch_id)
    GROUP BY h.batch_id
  `)) as unknown as (GeneratedBatchHealth & { batch_id: number })[];

  const out = new Map<number, GeneratedBatchHealth>();
  for (const { batch_id, found, missing, inactive, never_logged_in, password_changed } of rows) {
    out.set(Number(batch_id), {
      found: Number(found),
      missing: Number(missing),
      inactive: Number(inactive),
      never_logged_in: Number(never_logged_in),
      password_changed: Number(password_changed),
    });
  }
  return out;
}

type BatchRow = typeof schema.generated_account_batches.$inferSelect;

const NO_ACCOUNTS: GeneratedBatchHealth = { found: 0, missing: 0, inactive: 0, never_logged_in: 0, password_changed: 0 };

function toBatch(row: BatchRow, createdByName: string | null, health?: GeneratedBatchHealth): GeneratedAccountBatch {
  const emails = Array.isArray(row.emails) ? (row.emails as string[]) : [];
  return {
    id: row.id,
    label: row.label,
    domain: row.domain,
    password: row.password,
    first_number: row.first_number,
    last_number: row.last_number,
    emails,
    count: emails.length,
    created_by_name: createdByName,
    created_at: iso(row.created_at) ?? row.created_at,
    health: health ?? NO_ACCOUNTS,
  };
}
