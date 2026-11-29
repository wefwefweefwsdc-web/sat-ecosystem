/**
 * The Postgres error behind a failed query, wherever the driver put it.
 *
 * Drizzle 0.45 wraps every driver error in a DrizzleQueryError whose `cause` is the postgres.js
 * error, so the SQLSTATE is one level down; a raw `sql` query throws the postgres.js error
 * itself. Both levels are read, the wrapped one first.
 *
 * Read the code from here and never the message: a DrizzleQueryError's message is
 * `Failed query: <sql>\nparams: <values>`, and the values are whatever the request carried -
 * names, phone numbers, addresses. A handler that rethrows it unmapped sends all of that to
 * console.error and the crash-alert chat.
 */
export interface PgError {
  /** SQLSTATE, e.g. "23505" for a unique violation. */
  code: string;
  /** The constraint (or unique index) that refused the write, when Postgres names one. */
  constraint: string | null;
}

type Raw = { code?: unknown; constraint_name?: unknown; cause?: unknown } | null | undefined;

export function pgErrorOf(err: unknown): PgError | null {
  const top = err as Raw;
  for (const e of [top?.cause as Raw, top]) {
    if (typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
      return { code: e.code, constraint: typeof e.constraint_name === "string" ? e.constraint_name : null };
    }
  }
  return null;
}
