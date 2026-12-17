import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const allowlist = JSON.parse(
  readFileSync(new URL("../security/audit-allowlist.json", import.meta.url)),
);
const audit = spawnSync("pnpm", ["audit", "--json"], {
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
});

if (audit.error || audit.signal || ![0, 1].includes(audit.status)) {
  throw new Error("pnpm audit did not complete.");
}

const { advisories, metadata } = JSON.parse(audit.stdout);
const counts = metadata?.vulnerabilities;
if (!advisories || !Number.isInteger(counts?.high) || !Number.isInteger(counts?.critical)) {
  throw new Error("pnpm audit did not return an advisory report.");
}

const high = Object.values(advisories).filter(({ severity }) => severity === "high");
const critical = Object.values(advisories).filter(({ severity }) => severity === "critical");
if (high.length !== counts.high || critical.length !== counts.critical) {
  throw new Error("The advisory report counts do not match.");
}

const today = new Date().toISOString().slice(0, 10);
for (const advisory of [...high, ...critical]) {
  const { github_advisory_id: id, severity, module_name: pkg, findings } = advisory;
  const reviewed =
    findings?.length > 0 &&
    findings.every(
      ({ version, paths }) =>
        paths.length > 0 &&
        paths.every((path) =>
          allowlist.some(
            (item) =>
              item.id === id &&
              item.package === pkg &&
              item.severity === severity &&
              item.version === version &&
              item.path === path &&
              item.reviewBy >= today &&
              item.reason,
          ),
        ),
    );
  console.log(`${reviewed ? "Allowed" : "Unreviewed"} ${severity} advisory ${id} in ${pkg}`);
  if (!reviewed) process.exitCode = 1;
}
