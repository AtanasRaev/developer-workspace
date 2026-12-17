import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const allowlist = JSON.parse(
  readFileSync(new URL("../security/secret-allowlist.json", import.meta.url), "utf8"),
);
const rules = [
  ["private-key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["aws-key-id", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36,}\b/g],
  ["resend-key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{20,}\b/g],
  ["stripe-key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g],
  ["openai-key", /\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{32,}\b/g],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{15,}\b/g],
  [
    "timer-token",
    /\bdwst_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
  ],
  [
    "task-read-token",
    /\bdwsq_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
  ],
  [
    "herdr-credential",
    /\bherdr1\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
  ],
  [
    "unquoted-env-secret",
    /^\s*(?:export[ \t]+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY)[A-Z0-9_]*=([A-Za-z0-9_+/=-]{20,})(?:[ \t]+#.*)?[ \t]*$/g,
  ],
  ["database-password", /\b(?:postgres(?:ql)?|mysql|redis(?:s)?):\/\/[^\s:/@]+:[^\s/@]+@/g],
  [
    "assigned-secret",
    /\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY)[A-Z0-9_]*["']?\s*[:=]\s*["']([A-Za-z0-9_+/=-]{20,})["']/gi,
  ],
  [
    "unquoted-yaml-secret",
    /(?:^|[{,])\s*(?:-\s+)?["']?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY)[A-Z0-9_]*["']?:[ \t]+([A-Za-z0-9_+/=-]{20,})(?=[ \t]*(?:$|[#,}]))/gi,
  ],
];

const [base, head] = process.argv.slice(2);
if (!/^[a-f0-9]{40}$/.test(base ?? "") || !/^[a-f0-9]{40}$/.test(head ?? "")) {
  throw new Error("Pass the full base and head commit or tree SHAs.");
}

const diff = (...args) =>
  execFileSync("git", ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" },
  });

const paths = diff("--name-only", "-z", "--diff-filter=AMT", base, head)
  .split("\0")
  .filter(Boolean);
for (const path of paths) {
  const patch = diff("--unified=0", "--text", base, head, "--", path);
  let lineNumber = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      lineNumber = Number(hunk[1]);
      inHunk = true;
    } else if (inHunk && line.startsWith("+")) {
      for (const [rule, pattern] of rules) {
        for (const [match, value = match] of line.slice(1).matchAll(pattern)) {
          const digest = createHash("sha256").update(value).digest("hex");
          // A PEM header identifies a key type. It does not identify a specific key.
          if (
            rule !== "private-key" &&
            allowlist.some(
              (entry) => entry.path === path && entry.rule === rule && entry.sha256 === digest,
            )
          ) {
            continue;
          }
          console.error(`${JSON.stringify(path)}:${lineNumber} possible secret (${rule})`);
          process.exitCode = 1;
        }
      }
      lineNumber++;
    }
  }
}
