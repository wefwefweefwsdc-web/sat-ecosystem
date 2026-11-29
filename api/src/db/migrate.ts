/**
 * Port of backend/migrate.py — run on every deploy before the server starts:
 *
 *   bun run src/db/migrate.ts && bun run src/index.ts
 *
 * Every statement is additive and safe to re-run. Each one runs in its own transaction with a
 * 5-second lock timeout so a busy table skips this deploy instead of blocking it; a statement
 * prefixed `__AUTOCOMMIT__:` (ALTER TYPE … ADD VALUE) runs outside any transaction because
 * Postgres refuses it inside one. Failures are logged and retried on the next deploy, exactly
 * like the Python version.
 */
import { flushAlerts, reportError } from "../lib/alerts";
import { generatePersonalCode } from "../lib/serialize";
import { sql } from "./client";
import { MIGRATIONS } from "./migrations";

type Conn = typeof sql;

const AUTOCOMMIT = "__AUTOCOMMIT__:";

function firstLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return (text.split("\n")[0] ?? "").slice(0, 120);
}

export async function runMigrations(conn: Conn = sql): Promise<{ skipped: number[] }> {
  console.log("[MIGRATE] Connecting to database...");
  const total = MIGRATIONS.length;
  const skipped: number[] = [];

  for (let i = 0; i < total; i++) {
    let statement = MIGRATIONS[i]!;
    const autocommit = statement.startsWith(AUTOCOMMIT);
    if (autocommit) statement = statement.slice(AUTOCOMMIT.length);
    const label = (statement.trim().split("\n")[0] ?? "").slice(0, 80);
    try {
      if (autocommit) {
        await conn.unsafe(statement);
      } else {
        await conn.begin(async (tx) => {
          await tx.unsafe("SET LOCAL lock_timeout = '5s'");
          await tx.unsafe(statement);
        });
      }
      console.log(`[MIGRATE] Step ${i + 1}/${total} OK`);
    } catch (err) {
      console.error(`[MIGRATE] Step ${i + 1}/${total} SKIP: ${JSON.stringify(label)} — ${firstLine(err)}`);
      skipped.push(i + 1);
    }
  }

  if (skipped.length > 0) {
    console.error(`[MIGRATE] ${skipped.length} step(s) skipped (will retry next deploy): [${skipped.join(", ")}]`);
  }

  const checkerRole = await conn.unsafe("SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='userrole' AND e.enumlabel='CHECKER'");
  if (!checkerRole.length) throw new Error('CHECKER role migration is missing; refusing to start');
  await assertRequiredColumns(conn);
  await assertRequiredRelations(conn);
  await assignPersonalCodes(conn);
  console.log("[MIGRATE] Done.");
  return { skipped };
}

/**
 * Columns this build cannot run without.
 *
 * A skipped statement is normally harmless — the next deploy retries it and nothing in the
 * meantime reads what it would have added. That stops being true the moment schema.ts declares
 * the column, because Drizzle builds every SELECT's column list from schema.ts and never emits
 * `SELECT *`. A users column named there but missing from the database turns every authenticated
 * request into a 42703, including the lookup middleware/auth.ts does on all of them. The site is
 * then up, healthy by /health (which never touches the database), and totally broken.
 *
 * So the pairing is the rule: when a migration adds a column that schema.ts names, its name goes
 * here in the same change. Throwing here costs a deploy; not throwing costs the site.
 *
 * Failing is the safe direction. The container's start command is `migrate.ts && index.ts`, so a
 * throw means the server never starts, the deploy never passes its health check, and Railway
 * leaves the previous deploy serving. A refused deploy is visible and recoverable. The 42703 is
 * neither.
 */
const REQUIRED_COLUMNS: [table: string, column: string][] = [
  ["content_activity", "actor_id"],
  ["content_activity", "actor_name"],
  ["content_activity", "actor_role"],
  ["content_activity", "entity_type"],
  ["content_activity", "entity_id"],
  ["content_activity", "action"],
  ["content_activity", "changed_fields"],
  ["content_activity", "created_at"],
  ["client_heartbeats", "platform"],
  ["client_heartbeats", "user_id"],
  ["client_heartbeats", "version"],
  ["client_heartbeats", "last_seen_at"],
  ["user_reports", "screenshot"],
  ["user_reports", "page_path"],

  ["users", "is_preview"],
  ["users", "trial_redeemed_at"],
  ["users", "parent_phone"],
  ["users", "region"],
  ["users", "district"],
  ["users", "school_or_center"],
  ["users", "entry_trial_at"],
  // Not in schema.ts - modules/manualSales writes the ledger with raw SQL - but POST
  // /orders/manual names these in every INSERT, and a sale failing on a 42703 fails after the
  // admin has taken the money.
  ["manual_sales", "receipt_or_transaction_id"],
  ["manual_sales", "operator_id"],
  ["manual_sales", "request_id"],
  ["manual_sales", "created_account"],
  ["promo_codes", "kind"],
  ["promo_codes", "duration_days"],
  ["promo_codes", "owner_user_id"],
  ["promo_codes", "attempt_id"],
  ["promo_codes", "max_uses"],
  ["promo_codes", "used_count"],
  ["promo_codes", "discount_amount_tiyin"],
  ["promo_codes", "starts_at"],
  ["promo_codes", "per_user_limit"],
  ["promo_codes", "scope"],
  ["promo_codes", "target_type"],
  ["promo_codes", "target_user_id"],
  ["promo_codes", "target_group_id"],
  ["promo_codes", "target_counselor_id"],
  // Read by every rules lookup; a missing column would read as "every rule Off", silently.
  ["promo_settings", "post_trial_code_id"],
  ["promo_redemptions", "id"],
  ["promo_redemptions", "promo_code_id"],
  ["promo_redemptions", "user_id"],
  ["promo_redemptions", "order_id"],
  ["promo_redemptions", "redeemed_at"],
  ["promo_redemptions", "released_at"],
  ["promo_settings", "id"],
  ["promo_settings", "mock_trial_enabled"],
  ["promo_settings", "post_trial_enabled"],
  ["promo_settings", "post_trial_percent"],
  ["promo_settings", "entry_trial_enabled"],
  ["offer_emails", "user_id"],
  ["offer_emails", "sent_by_user_id"],
  ["offer_emails", "provider_message_id"],
  ["offer_emails", "sent_at"],
  ["promo_settings", "updated_by_user_id"],
  ["promo_settings", "updated_at"],
  ["test_attempts", "share_token"],
  ["test_attempts", "share_expires_at"],
  ["test_attempts", "share_revoked_at"],
  ["investor_links", "id"],
  ["investor_links", "token_hash"],
  ["investor_links", "label"],
  ["investor_links", "created_by_user_id"],
  ["investor_links", "created_at"],
  ["investor_links", "expires_at"],
  ["investor_links", "revoked_at"],
  ["investor_links", "last_opened_at"],
  ["investor_links", "open_count"],
  // Not in schema.ts - modules/kassa reads and writes with raw SQL - but POST /kassa/payments
  // names these in every INSERT, and a payment failing on a 42703 fails after the cashier has
  // taken the money.
  ["kassa_payments", "id"],
  ["kassa_payments", "channel"],
  ["kassa_payments", "product"],
  ["kassa_payments", "student_name"],
  ["kassa_payments", "phone"],
  ["kassa_payments", "manager_name"],
  ["kassa_payments", "amount"],
  ["kassa_payments", "currency"],
  ["kassa_payments", "method"],
  ["kassa_payments", "paid_on"],
  ["kassa_payments", "note"],
  ["kassa_payments", "created_by_id"],
  ["kassa_payments", "created_at"],
  ["kassa_payments", "deleted_at"],
  ["kassa_payments", "deleted_by_id"],
  ["kassa_payments", "request_id"],
  ["vocab_quiz_results", "id"],
  ["vocab_quiz_results", "user_id"],
  ["vocab_quiz_results", "set_id"],
  ["vocab_quiz_results", "score_correct"],
  ["vocab_quiz_results", "score_total"],
  ["vocab_quiz_results", "completed_at"],
  ["course_topic_orders", "id"],
  ["course_topic_orders", "course_id"],
  ["course_topic_orders", "name"],
  ["course_topic_orders", "topic_ids"],
  ["course_topic_orders", "created_by_user_id"],
  ["course_topic_orders", "created_at"],
  ["course_topic_orders", "updated_at"],
  ["course_topic_order_students", "id"],
  ["course_topic_order_students", "order_id"],
  ["course_topic_order_students", "course_id"],
  ["course_topic_order_students", "user_id"],
  ["course_topic_order_students", "created_at"],
];

async function assertRequiredColumns(conn: Conn): Promise<void> {
  // The table names are the literals directly above, never input, so inlining them is safe.
  const tables = [...new Set(REQUIRED_COLUMNS.map(([table]) => table))].map((t) => `'${t}'`).join(", ");
  const rows = await conn.unsafe<{ table_name: string; column_name: string }[]>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (${tables})`,
  );
  const present = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  const missing = REQUIRED_COLUMNS.map(([t, c]) => `${t}.${c}`).filter((key) => !present.has(key));
  if (missing.length === 0) return;
  throw new Error(
    `this build reads column(s) the database does not have: ${missing.join(", ")}. ` +
      `The migration that adds them was skipped — look for a SKIP line above. Refusing to start: ` +
      `serving would answer every authenticated request with a 42703.`,
  );
}

/**
 * Indexes and sequences this build cannot run without, for the same reason as the columns above.
 * POST /orders/manual numbers a panel sale from `manual_sales_admin_row_seq`, and relies on
 * `uq_manual_sales_request_id` as the backstop that makes a retried sale the same sale. Missing,
 * the first is an error on every sale and the second is a sale that can be taken twice. POST
 * /kassa/payments leans on `uq_kassa_payments_request_id` the same way: without it, a retried
 * save can record one payment twice.
 */
const REQUIRED_RELATIONS: string[] = [
  "manual_sales_admin_row_seq",
  "uq_manual_sales_request_id",
  "uq_kassa_payments_request_id",
];

async function assertRequiredRelations(conn: Conn): Promise<void> {
  const missing: string[] = [];
  for (const name of REQUIRED_RELATIONS) {
    const [row] = await conn<{ present: boolean }[]>`SELECT to_regclass(${"public." + name}) IS NOT NULL AS present`;
    if (!row?.present) missing.push(name);
  }
  if (missing.length === 0) return;
  throw new Error(
    `this build needs relation(s) the database does not have: ${missing.join(", ")}. ` +
      `The migration that creates them was skipped — look for a SKIP line above. Refusing to start.`,
  );
}

/**
 * Give every user without a personal_code a unique one, then enforce uniqueness with an index.
 * One SELECT for the missing users, one for the taken codes, all codes generated in memory,
 * one bulk UPDATE — the same shape as the Python section, minus the string-built VALUES list.
 */
async function assignPersonalCodes(conn: Conn): Promise<void> {
  try {
    const missing = await conn.unsafe<{ id: number }[]>("SELECT id FROM users WHERE personal_code IS NULL ORDER BY id");
    if (missing.length > 0) {
      console.log(`[MIGRATE] Assigning personal codes to ${missing.length} users...`);
      const taken = await conn.unsafe<{ personal_code: string }[]>(
        "SELECT personal_code FROM users WHERE personal_code IS NOT NULL",
      );
      const existing = new Set(taken.map((row) => row.personal_code));
      const ids: number[] = [];
      const codes: string[] = [];
      for (const { id } of missing) {
        let assigned = false;
        for (let attempt = 0; attempt < 100_000; attempt++) {
          const code = generatePersonalCode();
          if (!existing.has(code)) {
            existing.add(code);
            ids.push(id);
            codes.push(code);
            assigned = true;
            break;
          }
        }
        if (!assigned) console.error(`[MIGRATE] WARNING: could not generate unique code for user ${id}`);
      }
      if (ids.length > 0) {
        await conn.unsafe(
          `UPDATE users AS u SET personal_code = v.code
             FROM (SELECT unnest($1::int[]) AS uid, unnest($2::text[]) AS code) AS v
            WHERE u.id = v.uid`,
          [ids, codes],
        );
        console.log(`[MIGRATE] Assigned ${ids.length} personal codes`);
      }
    }

    await conn.begin(async (tx) => {
      await tx.unsafe("SET LOCAL lock_timeout = '5s'");
      await tx.unsafe("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_personal_code ON users(personal_code)");
    });
  } catch (err) {
    console.error(`[MIGRATE] Personal-code section SKIP: ${firstLine(err)}`);
  }
}

if (import.meta.main) {
  runMigrations()
    .then(() => sql.end())
    .catch(async (err) => {
      console.error(`[MIGRATE] FAILED: ${firstLine(err)}`);
      // The container's start command is `migrate.ts && index.ts`, so this exit means the server
      // never starts and there is nothing left to notice it. A failed deploy that leaves the
      // previous one serving is the quietest kind of outage there is.
      reportError({ error: err, title: "MigrationFailed", status: 500, method: "-", path: "migrate" });
      await flushAlerts(3000);
      await sql.end();
      process.exit(1);
    });
}
