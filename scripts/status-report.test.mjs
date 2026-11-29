import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGitLog, formatStatus } from "./status-report.mjs";
test("Git metrics count unique commits and paths, and handle binary files", () => {
  assert.deepEqual(
    parseGitLog(
      "COMMIT:abc123\n10\t2\tfile.ts\nCOMMIT:def456\n3\t1\tfile.ts\n-\t-\tasset.png\n",
    ),
    {
      commits: 2,
      files: 2,
      lines_added: 13,
      lines_removed: 3,
      binary_changes: 1,
    },
  );
});
test("missing heartbeats are not called dead apps", () => {
  const text = formatStatus({
    website: { up: false },
    readiness: { up: false },
    snapshot: { clients: [], editors: [] },
    git: { unavailable: true },
    at: "2026-11-14T20:00:00Z",
  });
  assert.match(text, /Website HTTP: UNAVAILABLE/);
  assert.match(text, /no check-in data/);
  assert.doesNotMatch(text, /android: DOWN/);
  assert.match(text, /Tashkent/);
});
test("editor report separates reviews from corrections", () => {
  const text = formatStatus({
    website: { up: true },
    readiness: { up: true },
    snapshot: {
      clients: [],
      editors: [{ name: "Demo", corrected: 3, reviewed: 5, needs_work: 1 }],
    },
    git: { unavailable: true },
  });
  assert.match(text, /3 items corrected; 5 reviewed; 1 need work/);
});
