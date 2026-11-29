import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./src/config";

// `bun run db:pull` introspects the live Postgres and writes src/db/schema.ts.
// The schema is owned by backend/migrate.py + Alembic until cutover; we only read it.
export default defineConfig({
  dialect: "postgresql",
  out: "./src/db",
  schema: "./src/db/schema.ts",
  dbCredentials: { url: databaseUrl },
  introspect: { casing: "preserve" },
  verbose: true,
  strict: true,
});
