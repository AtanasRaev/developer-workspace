import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

// Mean file times of at least 12 s in main run 50949877304 and PR run 51165257748.
// These weights affect scheduling only. Vitest discovers all files, including new ones.
const seconds = {
  "authorization-matrix-controls.test.ts": 89,
  "fresh-migration.test.ts": 81,
  "invoices.test.ts": 75,
  "herdr-activity.test.ts": 68,
  "auth-email.test.ts": 50,
  "authorization-matrix-sessions.test.ts": 45,
  "api-v1.test.ts": 39,
  "github-repository.test.ts": 35,
  "tasks.test.ts": 33,
  "authorization-matrix.test.ts": 31,
  "herdr-monitoring.test.ts": 29,
  "herdr-intake.test.ts": 24,
  "billing-sessions.test.ts": 24,
  "auth-client-ip.test.ts": 24,
  "projects.test.ts": 19,
  "platform-plans.test.ts": 18,
  "feedback.test.ts": 18,
  "authorization.test.ts": 17,
  "team-project-timers.test.ts": 16,
  "team-invitations.test.ts": 16,
  "manual-links.test.ts": 15,
  "time-entries.test.ts": 13,
  "data-export.test.ts": 13,
  "completed-timer-sessions.test.ts": 12,
};
const weight = (file) => seconds[basename(file)] ?? 5;

function list(files = []) {
  const output = execFileSync(
    "vitest",
    ["list", "--project", "integration", "--filesOnly", ...files, "--json"],
    { encoding: "utf8" },
  );
  return JSON.parse(output)
    .map(({ file }) => file)
    .sort();
}

// Break ties by path, then by shard number. Each runner computes the same partition.
const all = list();
const shards = Array.from({ length: 4 }, () => ({ files: [], seconds: 0 }));
for (const file of all.toSorted((a, b) => weight(b) - weight(a))) {
  const shard = shards.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
  shard.files.push(file);
  shard.seconds += weight(file);
}
assert.deepEqual(shards.flatMap(({ files }) => files).sort(), all);
const shard = shards[Number(process.argv[2]) - 1];
assert(shard?.files.length, "Expected a nonempty integration shard");
// A Vitest path filter can match more than one file. Check the actual selection.
assert.deepEqual(list(shard.files), shard.files.toSorted());
execFileSync("vitest", ["run", "--project", "integration", ...shard.files], { stdio: "inherit" });
