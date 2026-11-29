import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { activeUser, getUser, type AuthEnv } from "../../middleware/auth";
import { validate } from "../../lib/validation";
import { forbidden } from "../../lib/errors";
import { spaDir } from "../../static";
import { operationalSnapshot } from "./service";
export function validStatusToken(
  header: string | undefined,
  expected: string | undefined,
) {
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from("Bearer " + expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
let readiness: Promise<boolean> | null = null;
let expires = 0;
async function databaseReady() {
  if (readiness && Date.now() < expires) return readiness;
  expires = Date.now() + 15000;
  readiness = Promise.race([
    db
      .execute(sql`SELECT 1`)
      .then(() => true)
      .catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
  ]);
  return readiness;
}
export const operationsRoutes = new Hono<AuthEnv>()
  .get("/readiness", async (c) => {
    const database = await databaseReady();
    const website = !!spaDir;
    return c.json(
      {
        status: database ? "ready" : "degraded",
        database: database ? "ready" : "unavailable",
        web_assets: website,
        checked_at: new Date().toISOString(),
      },
      database ? 200 : 503,
      { "cache-control": "no-store" },
    );
  })
  .get("/report", async (c) => {
    if (
      !validStatusToken(
        c.req.header("authorization"),
        process.env.STATUS_REPORT_TOKEN,
      )
    )
      throw forbidden("Invalid status-report token");
    return c.json(await operationalSnapshot(), 200, {
      "cache-control": "private, no-store",
    });
  })
  .post(
    "/heartbeat",
    activeUser,
    validate(
      "json",
      z.object({
        platform: z.enum(["web", "android", "ios"]),
        version: z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9][A-Za-z0-9._+ ()-]*$/),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const user = getUser(c);
      await db.execute(sql`INSERT INTO client_heartbeats(platform,user_id,version) VALUES(${body.platform},${user.id},${body.version})
 ON CONFLICT(platform,user_id) DO UPDATE SET version=EXCLUDED.version,last_seen_at=now() WHERE client_heartbeats.last_seen_at<now()-interval '4 minutes'`);
      return c.body(null, 204, { "cache-control": "no-store" });
    },
  );
