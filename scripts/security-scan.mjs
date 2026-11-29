import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// A local heuristic scan, not a replacement for GitHub secret scanning. Values are never logged.
const git = (args, encoding = "utf8") => execFileSync("git", args, { encoding, maxBuffer: 40 * 1024 * 1024 });
const base = process.argv.find((arg) => arg.startsWith("--base="))?.slice(7);
const patterns = [
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{70,})\b/g],
  ["Telegram bot token", /\b[0-9]{8,12}:[A-Za-z0-9_-]{35}\b/g],
  ["provider secret", /\b(?:sk_live_[A-Za-z0-9]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{40,}|AKIA[0-9A-Z]{16})\b/g],
  ["credential-bearing service URL", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:]+:([^\s@]+)@(?!localhost\b|127\.0\.0\.1\b|\[::1\])/g],
];
const forbidden = /(?:^|\/)(?:Creditentials|credentials|\.ssh)(?:\/|$)|(?:^|\/)\.env(?:\.[^/]*)?$|\.(?:dump(?:[ .].*)?|pgdump|jks|keystore|p8|p12|pem)$/i;
const findings = [], seen = new Set();
let files = 0, historicalBlobs = 0;
function scan(path, buffer, revision = "index") {
  const key = revision + ":" + path;
  if (seen.has(key)) return;
  seen.add(key);
  if (/\.env(?:\.[^/]*)?\.example$|(?:^|\/)\.env\.example$/.test(path)) return;
  if (forbidden.test(path)) {
    findings.push({ path, revision, type: "sensitive file path (contents not opened)" });
    return;
  }
  if (buffer.includes(0) || buffer.length > 2 * 1024 * 1024) return;
  files++;
  const text = buffer.toString("utf8");
  for (const [type, expression] of patterns) {
    expression.lastIndex = 0;
    for (const match of text.matchAll(expression)) {
      // Published fixtures deliberately use non-production database/example credentials.
      if (type === "credential-bearing service URL" && /(?:example|test|your[_-]?|placeholder|\$\{|%7B)/i.test(match[0])) continue;
      findings.push({ path, revision, type, line: text.slice(0, match.index).split("\n").length });
    }
  }
}
for (const path of git(["ls-files", "-z"]).split("\0").filter(Boolean)) {
  if (forbidden.test(path)) { scan(path, Buffer.alloc(0)); continue; }
  scan(path, git(["show", ":" + path], null));
}
if (base) {
  // Include intermediate outgoing blobs, so removing a secret in the last commit cannot hide it.
  for (const line of git(["rev-list", "--objects", `${base}..HEAD`]).split("\n")) {
    const space = line.indexOf(" ");
    if (space < 0) continue;
    const oid = line.slice(0, space), path = line.slice(space + 1);
    if (git(["cat-file", "-t", oid]).trim() !== "blob") continue;
    historicalBlobs++;
    if (forbidden.test(path)) { scan(path, Buffer.alloc(0), oid.slice(0, 12)); continue; }
    scan(path, git(["cat-file", "blob", oid], null), oid.slice(0, 12));
  }
}
console.log(JSON.stringify({ scanned_text_files_and_blobs: files, historical_blobs: historicalBlobs, findings, note: "Heuristic patterns; secret values never printed. Excluded binary/large files. Does not certify old remote history." }, null, 2));
if (findings.length) process.exitCode = 1;
