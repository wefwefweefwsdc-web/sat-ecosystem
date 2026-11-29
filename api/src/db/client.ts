/**
 * One postgres.js pool + one Drizzle instance for the whole process.
 * Mirrors backend/app/core/database.py: sslmode=require → TLS without certificate verification.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseUrl, settings } from "../config";
import * as schema from "./schema";

function splitSsl(url: string): { url: string; ssl: false | { rejectUnauthorized: false } } {
  const u = new URL(url);
  const mode = u.searchParams.get("sslmode");
  if (mode) u.searchParams.delete("sslmode");
  const wantsSsl = mode === "require" || mode === "prefer" || mode === "verify-ca" || mode === "verify-full";
  return { url: u.toString(), ssl: wantsSsl ? { rejectUnauthorized: false } : false };
}

const { url, ssl } = splitSsl(databaseUrl);

export const sql = postgres(url, {
  max: settings.db_pool_size,
  ssl,
  onnotice: () => {},
  // A connection that is never going to establish should fail visibly rather than hang a
  // request until something else times out first.
  connect_timeout: 10,
  // Free, and it is what makes pg_stat_activity legible while three hundred pupils submit.
  connection: { application_name: "sat-api" },
});

/*
 * Two options are deliberately absent.
 *
 * `statement_timeout`: during a sitting a module submit can legitimately wait on a row lock,
 * and a statement timeout cannot tell that apart from a runaway query. Any value picked from
 * intuition rather than a measured tail is aimed at a pupil's submit — the setting meant to
 * prevent an outage would be the one causing it.
 *
 * `idle_timeout`: the traffic here is a handful of synchronised bursts separated by half an
 * hour of near-silence, so closing idle connections would empty the pool between modules and
 * force twenty simultaneous TLS handshakes at precisely the worst moment.
 */

export const db = drizzle(sql, { schema });
export type Db = typeof db;
export { schema };
