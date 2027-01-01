import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

// Mean file times of at least 12 s in runs 52145935023, 52136928476, 52133298379 and 52129549116.
// Of the 516 s for workspace-switch, the two edge tests took 174 s each.
const seconds = {
  "herdr-activity.test.ts": 360,
  "fresh-migration.test.ts": 146,
  "github-saved-lists.test.ts": 109,
  "authorization-matrix-controls.test.ts": 106,
  "github-saved-items.test.ts": 97,
  "github-flow.test.ts": 92,
  "invoices.test.ts": 77,
  "herdr-monitoring.test.ts": 65,
  "authorization-matrix-sessions.test.ts": 62,
  "tasks.test.ts": 57,
  "herdr-profiles.test.ts": 56,
  "auth-email.test.ts": 49,
  "herdr-durations.test.ts": 45,
  "github-repository.test.ts": 45,
  "api-v1.test.ts": 41,
  "herdr-history.test.ts": 39, // Local run with 24 cases.
  "authorization-matrix.test.ts": 34,
  "viewer-access.test.ts": 30, // Local run with the full Viewer matrix.
  "herdr-intake.test.ts": 26,
  "herdr-history-api.test.ts": 26, // Local run with 18 cases.
  "auth-client-ip.test.ts": 25,
  "billing-sessions.test.ts": 24,
  "github-webhook.test.ts": 21,
  "herdr-alerts.test.ts": 21, // Local run with 12 cases.
  "github-team-items.test.ts": 20,
  "team-project-timers.test.ts": 20,
  "projects.test.ts": 20,
  "authorization.test.ts": 19,
  "manual-links.test.ts": 17,
  "platform-plans.test.ts": 17,
  "feedback.test.ts": 17,
  "work-history.test.ts": 16, // Local run with 10 cases.
  "team-invitations.test.ts": 15,
  "completed-timer-sessions.test.ts": 14,
  "data-export.test.ts": 14,
  "github-attachment-api.test.ts": 14,
  "time-entries.test.ts": 14,
  "project-timers.test.ts": 13,
  "work-status.test.ts": 12,
  "workspace-switch-edges.spec.ts": 348,
  "workspace-switch.spec.ts": 168,
  "github-page.spec.ts": 377,
  "app-shell.spec.ts": 149,
  "accessibility.spec.ts": 58,
  "herdr-monitoring.spec.ts": 39,
  "github-repository.spec.ts": 32,
  "feedback.spec.ts": 26,
  "team-presence.spec.ts": 19,
  "projects.spec.ts": 17,
  "time-summary.spec.ts": 14,
  "team-invitations.spec.ts": 12,
};
const weight = (file) => seconds[basename(file)] ?? 5;
const [number, kind = "integration"] = process.argv.slice(2);
assert(["integration", "e2e"].includes(kind), "Expected integration or e2e");
const browser = kind === "e2e";

function list(files = []) {
  const output = execFileSync(
    browser ? "playwright" : "vitest",
    browser
      ? ["test", "--list", "--reporter=json", ...files]
      : ["list", "--project", "integration", "--filesOnly", ...files, "--json"],
    { encoding: "utf8" },
  );
  const report = JSON.parse(output);
  const entries = browser ? report.suites : report;
  return entries.map(({ file }) => file).sort();
}

// Break ties by path, then by shard number. Each runner computes the same partition.
const all = list();
const shards = Array.from({ length: browser ? 3 : 4 }, () => ({ files: [], seconds: 0 }));
for (const file of all.toSorted((a, b) => weight(b) - weight(a))) {
  const shard = shards.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
  shard.files.push(file);
  shard.seconds += weight(file);
}
assert.deepEqual(shards.flatMap(({ files }) => files).sort(), all);
assert(all.length && new Set(all).size === all.length, "Expected distinct test files");

function filters({ files }) {
  // Playwright matches regular expressions against absolute paths.
  return browser ? files.map((file) => "/" + RegExp.escape(file) + "$") : files;
}

function check(shard) {
  assert(shard?.files.length, "Expected a nonempty shard");
  const args = filters(shard);
  assert.deepEqual(list(args), shard.files.toSorted());
  return args;
}

if (number === "--list") {
  for (const shard of shards) check(shard);
  console.log(JSON.stringify(shards));
} else {
  const args = check(shards[Number(number) - 1]);
  execFileSync(
    browser ? "playwright" : "vitest",
    browser ? ["test", "--workers=1", ...args] : ["run", "--project", "integration", ...args],
    { stdio: "inherit" },
  );
}
