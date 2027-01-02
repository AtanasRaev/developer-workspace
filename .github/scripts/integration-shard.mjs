import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

// Mean integration file times of at least 12 s in runs 52145935023, 52136928476, 52133298379 and 52129549116.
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

  // Mean E2E file times of at least 12 s in runs 53248551786, 53243505871 and 53224966264.
  "team-management.spec.ts": 398,
  "github-page.spec.ts": 376,
  "workspace-switch-edges.spec.ts": 356,
  "project-frame.spec.ts": 234,
  "team-page.spec.ts": 218,
  "workspace-switch.spec.ts": 156,
  "page-account.spec.ts": 153,
  "settings.spec.ts": 149,
  "app-shell.spec.ts": 132,
  "overview.spec.ts": 91,
  "account-switch.spec.ts": 87,
  "tasks-page.spec.ts": 87,
  "project-overview.spec.ts": 86,
  "herdr-monitoring.spec.ts": 72,
  "accessibility.spec.ts": 69,
  "projects-page.spec.ts": 67,
  "invoice-detail.spec.ts": 59,
  "herdr-details.spec.ts": 52,
  "time-timer.spec.ts": 46,
  "time-sessions.spec.ts": 41,
  "tasks.spec.ts": 41,
  "herdr-history.spec.ts": 39,
  "workspace-invoices.spec.ts": 39,
  "finances.spec.ts": 39,
  "clients-budgets.spec.ts": 35,
  "github-repository.spec.ts": 35,
  "herdr-devices.spec.ts": 35,
  "overview-activity.spec.ts": 33,
  "herdr-names.spec.ts": 31,
  "herdr-alerts.spec.ts": 30,
  "time-entries.spec.ts": 29,
  "feedback.spec.ts": 28,
  "project-history.spec.ts": 28,
  "session-page.spec.ts": 27,
  "draft-warnings.spec.ts": 26,
  "manual-time.spec.ts": 25,
  "auth-flow.spec.ts": 25,
  "invoice-prepare.spec.ts": 24,
  "projects.spec.ts": 21,
  "time-summary.spec.ts": 20,
  "project-timers.spec.ts": 17,
  "onboarding.spec.ts": 16,
  "invoices.spec.ts": 16,
  "team-invitations.spec.ts": 14,
  "authorization-pages.spec.ts": 12,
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
const shards = Array.from({ length: browser ? 5 : 4 }, () => ({ files: [], seconds: 0 }));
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
