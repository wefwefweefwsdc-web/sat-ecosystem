import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../../db/client";
import type { DbUser } from "../../middleware/auth";
type Executor = Pick<typeof db, "execute">;
export async function recordContentActivity(
  tx: Executor,
  actor: Pick<DbUser, "id" | "full_name" | "role">,
  entity: string,
  id: number,
  action: "corrected" | "reviewed" | "needs_work",
  fields: string[] = [],
  note: string | null = null,
) {
  await tx.execute(sql`INSERT INTO content_activity (actor_id, actor_name, actor_role, entity_type, entity_id, action, changed_fields, note)
    VALUES (${actor.id}, ${actor.full_name || "Editor #" + actor.id}, ${actor.role}, ${entity}, ${id}, ${action}, ${JSON.stringify(fields)}::jsonb, ${note})`);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const contentVersion = (data: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(data)))
    .digest("hex");
