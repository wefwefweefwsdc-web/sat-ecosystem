import { settings } from "../../config";
import { sql } from "drizzle-orm";
import { db } from "../../db/client";
export async function operationalSnapshot() {
  const [editors, clients, [reports]] = await Promise.all([
    db.execute(sql`WITH latest_reviews AS (
    SELECT DISTINCT ON(actor_id,entity_type,entity_id) * FROM content_activity WHERE action IN ('reviewed','needs_work') ORDER BY actor_id,entity_type,entity_id,id DESC
  ), events AS (
    SELECT * FROM content_activity WHERE action='corrected' AND created_at>=now()-interval '24 hours'
    UNION ALL SELECT * FROM latest_reviews WHERE created_at>=now()-interval '24 hours'
  ) SELECT actor_id,max(actor_name) AS name,
    count(DISTINCT(entity_type,entity_id)) FILTER(WHERE action='corrected')::int AS corrected,
    count(DISTINCT(entity_type,entity_id)) FILTER(WHERE action='reviewed')::int AS reviewed,
    count(DISTINCT(entity_type,entity_id)) FILTER(WHERE action='needs_work')::int AS needs_work
    FROM events GROUP BY actor_id ORDER BY corrected DESC,reviewed DESC,name LIMIT 50`),
    db.execute(sql`SELECT platform,max(last_seen_at)::text AS last_seen_at,
    count(*) FILTER(WHERE last_seen_at>=now()-interval '24 hours')::int AS active_accounts_24h,
    (array_agg(version ORDER BY last_seen_at DESC))[1] AS latest_version
    FROM client_heartbeats GROUP BY platform ORDER BY platform`),
    db
      .execute(
        sql`SELECT status,count(*)::int AS count FROM user_reports GROUP BY status`,
      )
      .then((rows) => [
        Object.fromEntries(rows.map((r) => [r.status, r.count])),
      ]),
  ]);
  return {
    generated_at: new Date().toISOString(),
    window: "last 24 hours",
    editors,
    clients,
    reports: reports ?? {},
    build: {
      version: settings.app_version,
      commit: (
        process.env.RAILWAY_GIT_COMMIT_SHA ??
        process.env.GIT_COMMIT_SHA ??
        "unknown"
      ).slice(0, 40),
    },
  };
}
export function snapshotMessage(
  snapshot: Awaited<ReturnType<typeof operationalSnapshot>>,
) {
  const editors = snapshot.editors.map(
    (e) =>
      `${String(e.name)
        .replace(/[\r\n]/g, " ")
        .slice(
          0,
          80,
        )}: ${e.corrected} corrected / ${e.reviewed} reviewed / ${e.needs_work} need work`,
  );
  const clients = ["web", "android", "ios"].map((platform) => {
    const c = snapshot.clients.find((c) => c.platform === platform);
    return `${platform}: ${c ? `last check-in ${new Date(String(c.last_seen_at)).toLocaleString('en-GB',{timeZone:'Asia/Tashkent'})}; ${c.active_accounts_24h} accounts/24h; ${c.latest_version}` : "no client check-ins yet"}`;
  });
  return `Platform activity / ${snapshot.window}\n${new Date(snapshot.generated_at).toLocaleString("en-GB", { timeZone: "Asia/Tashkent" })} Tashkent\n\n${clients.join("\n")}\nCheck-ins show observed use, not device health.\n\nEditorial work\n${editors.join("\n") || "No recorded activity."}\n\nError reports: ${Object.entries(snapshot.reports as Record<string, unknown>).map(([status, count]) => `${status.replace(/_/g, " ")} ${count}`).join(" · ") || "none"}\nBuild: ${snapshot.build.commit}\nWebsite probes and Git counts are included in the scheduled external report.`;
}
