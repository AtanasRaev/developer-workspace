import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  breakingChangesDigest,
  findBreakingChanges,
  hasApprovalMarker,
} from "./openapi-compatibility.ts";

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8" });
const root = git(["rev-parse", "--show-toplevel"]).trim();
const generator = resolve(root, "apps/web/scripts/generate-openapi.ts");
const generate = (checkout: string) =>
  JSON.parse(
    execFileSync(process.execPath, [generator, join(checkout, "packages/contracts/src")], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );

function main() {
  if (process.argv.length !== 4 || process.argv[2] !== "--base")
    throw new Error("Usage: check-openapi.ts --base <commit>");
  const base = git([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${process.argv[3]}^{commit}`,
  ]).trim();
  const temporary = mkdtempSync(join(tmpdir(), "devws-openapi-"));
  const checkout = join(temporary, "base");
  let created = false;
  try {
    execFileSync("git", ["worktree", "add", "--detach", checkout, base], { stdio: "ignore" });
    created = true;
    // Use the installed dependencies when the base has the same dependency inputs.
    // When these inputs change, generate with the base's own locked dependencies.
    const dependencyChanges = git([
      "diff",
      "--name-only",
      base,
      "--",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      "package.json",
      "packages/contracts/package.json",
    ]);
    if (dependencyChanges.trim()) {
      execFileSync(
        "pnpm",
        ["install", "--filter", "@devws/contracts", "--ignore-scripts", "--frozen-lockfile"],
        { cwd: checkout, stdio: "inherit" },
      );
    } else {
      symlinkSync(
        join(root, "packages/contracts/node_modules"),
        join(checkout, "packages/contracts/node_modules"),
        "dir",
      );
    }
    const findings = findBreakingChanges(generate(checkout), generate(root));
    if (findings.length === 0) {
      console.log("OpenAPI compatibility check passed.");
      return;
    }
    for (const finding of findings) console.error(finding);
    const digest = breakingChangesDigest(findings);
    console.error(`Breaking change digest: sha256:${digest}`);
    if (
      hasApprovalMarker(
        readFileSync(join(checkout, "CHANGELOG.md"), "utf8"),
        readFileSync(join(root, "CHANGELOG.md"), "utf8"),
        digest,
      )
    ) {
      console.log(
        "OpenAPI compatibility exception declared in CHANGELOG.md. Owner review required.",
      );
      return;
    }
    console.error("OpenAPI compatibility check failed.");
    process.exitCode = 1;
  } finally {
    if (created)
      execFileSync("git", ["worktree", "remove", "--force", checkout], { stdio: "ignore" });
    rmSync(temporary, { recursive: true, force: true });
  }
}

main();
