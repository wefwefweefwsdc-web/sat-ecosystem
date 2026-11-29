import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
export function parseGitLog(log) {
  const commits = new Set(),
    files = new Set();
  let added = 0,
    removed = 0,
    binary = 0;
  for (const line of log.split("\n")) {
    if (/^COMMIT:[a-f0-9]+$/.test(line)) commits.add(line.slice(7));
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (match) {
      files.add(match[3]);
      if (match[1] === "-" || match[2] === "-") binary++;
      else {
        added += Number(match[1]);
        removed += Number(match[2]);
      }
    }
  }
  return {
    commits: commits.size,
    files: files.size,
    lines_added: added,
    lines_removed: removed,
    binary_changes: binary,
  };
}
export function gitStats(cwd = process.cwd(), author = "") {
  const git = (args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
  const escaped = author.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const filter = author
    ? ["--extended-regexp", "--author=^" + escaped + " <"]
    : [];
  try {
    return {
      author: author || "all repository authors",
      scope: "published repository history",
      total_commits: Number(
        git(["rev-list", "--count", "HEAD", ...filter]).trim(),
      ),
      ...parseGitLog(
        git([
          "log",
          "--since=24 hours ago",
          "--format=COMMIT:%H",
          "--numstat",
          ...filter,
        ]),
      ),
      commit: git(["rev-parse", "--short", "HEAD"]).trim(),
    };
  } catch {
    return { unavailable: true, author: author || "not configured" };
  }
}
export function formatStatus({
  website,
  readiness,
  snapshot,
  git,
  at = new Date().toISOString(),
}) {
  const stamp = new Date(at).toLocaleString("en-GB", {
    timeZone: "Asia/Tashkent",
  });
  const lines = [
    `SAT Ecosystem status / ${stamp} Tashkent`,
    `Website HTTP: ${website.up === undefined ? "NOT PROBED" : website.up ? "UP" : "UNAVAILABLE"}${website.ms !== undefined ? " / " + website.ms + " ms" : ""}`,
    `API + database probe: ${readiness.up === undefined ? "NOT PROBED" : readiness.up ? "READY" : "UNAVAILABLE"}`,
    "",
    "App observations",
  ];
  for (const platform of ["android", "ios"]) {
    const client = snapshot?.clients?.find((c) => c.platform === platform);
    lines.push(
      `${platform}: backend ${readiness.up === undefined ? "not probed" : readiness.up ? "reachable" : "unavailable"}; ${client ? `last check-in ${new Date(client.last_seen_at).toLocaleString('en-GB',{timeZone:'Asia/Tashkent'})}; ${client.active_accounts_24h} accounts/24h; version ${client.latest_version}` : "no check-in data"}`,
    );
  }
  lines.push(
    "Client check-ins show observed use, not the health of every installed app.",
    "",
    "Editorial work / last 24h",
  );
  for (const editor of (snapshot?.editors ?? []).slice(0, 20))
    lines.push(
      `${String(editor.name)
        .replace(/[\r\n]/g, " ")
        .slice(
          0,
          60,
        )}: ${editor.corrected} items corrected; ${editor.reviewed} reviewed; ${editor.needs_work} need work`,
    );
  if (!snapshot) lines.push("Activity snapshot unavailable.");
  else if (!snapshot.editors?.length)
    lines.push("No recorded editorial activity.");
  if (snapshot?.reports)
    lines.push(
      "Error reports: " +
        Object.entries(snapshot.reports)
          .map(([status, n]) => `${status} ${n}`)
          .join(", "),
    );
  lines.push("", "Git activity / last 24h");
  if (git.unavailable) lines.push("Git history unavailable.");
  else
    lines.push(
      `Author: ${git.author}`,
      `${git.commits} commits / ${git.files} distinct changed file paths / +${git.lines_added} -${git.lines_removed} lines`,
      `${git.total_commits} total commits by this author; checkout ${git.commit}`,
    );
  lines.push(
    "Published history only. Local uncommitted edits are not visible to this monitor.",
  );
  if (snapshot?.build) lines.push("API build: " + snapshot.build.commit);
  return lines.join("\n").slice(0, 3900);
}
export async function probe(url, options = {}) {
  const start = Date.now();
  try {
    const response = await fetch(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    return { up: response.ok, ms: Date.now() - start, response };
  } catch {
    return { up: false, ms: Date.now() - start };
  }
}
export async function run({ dryRun = false, gitOnly = false } = {}) {
  let defaultAuthor = "";
  try {
    defaultAuthor =
      JSON.parse(
        readFileSync(new URL("../.status-owner.json", import.meta.url), "utf8"),
      ).gitAuthor || "";
  } catch {}
  const git = gitStats(
    resolve(fileURLToPath(new URL("..", import.meta.url))),
    process.env.STATUS_GIT_AUTHOR || defaultAuthor,
  );
  if (gitOnly) {
    console.log(JSON.stringify(git, null, 2));
    return;
  }
  if (dryRun) {
    console.log(
      formatStatus({
        website: {},
        readiness: {},
        git,
        snapshot: null,
      }),
    );
    return;
  }
  const base = new URL(
    process.env.STATUS_WEBSITE_URL || "https://satecosystem.uz",
  );
  if (base.protocol !== "https:" || base.username || base.password)
    throw new Error("STATUS_WEBSITE_URL must be an HTTPS origin");
  const token = process.env.STATUS_REPORT_TOKEN;
  const [website, readiness, report] = await Promise.all([
    probe(base.origin + "/"),
    probe(base.origin + "/api/v1/operations/readiness"),
    token
      ? probe(base.origin + "/api/v1/operations/report", {
          headers: { authorization: "Bearer " + token },
        })
      : Promise.resolve({ up: false }),
  ]);
  if (
    website.up &&
    !website.response.headers.get("content-type")?.includes("text/html")
  )
    website.up = false;
  if (readiness.up) {
    try {
      const data = await readiness.response.json();
      readiness.up = data.status === "ready" && data.database === "ready";
    } catch {
      readiness.up = false;
    }
  }
  let snapshot = null;
  if (report.up) {
    try {
      snapshot = await report.response.json();
    } catch {}
  }
  const text = formatStatus({ website, readiness, snapshot, git });
  const bot = process.env.TELEGRAM_BOT_TOKEN;
  const chats = (process.env.TELEGRAM_ORDER_CHAT_ID || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!bot || !chats.length)
    throw new Error("Orders bot token and chat ID must be configured");
  let failed = 0;
  for (const chat_id of chats) {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${bot}/sendMessage`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id,
            text,
            reply_markup: {
              inline_keyboard: [
                [
                  { text: "System status", callback_data: "system_status" },
                  { text: "All errors", callback_data: "errors" },
                ],
              ],
            },
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok || !(await response.json()).ok) failed++;
    } catch {
      failed++;
    }
  }
  if (failed)
    throw new Error(
      "Status delivery failed for " + failed + " configured chats",
    );
  console.log("Status report delivered.");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  run({
    dryRun: process.argv.includes("--dry-run"),
    gitOnly: process.argv.includes("--git-only"),
  }).catch(() => {
    console.error(
      "Status report failed. Verify monitor configuration and service availability.",
    );
    process.exitCode = 1;
  });
}
