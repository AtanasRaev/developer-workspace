import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards for the GitHub workflows (docs/deployment.md). The checks read the YAML text. The
 * project has no YAML parser dependency, and these lines are simple `key: value` lines.
 */

const WORKFLOWS = join(import.meta.dirname, "..", "..", "..", "..", ".github", "workflows");
const ci = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");

/** The values of each `key:` line in the text. */
function values(text: string, key: string): string[] {
  const pattern = new RegExp(`^\\s*${key}:\\s*(.*?)\\s*$`, "gm");
  return [...text.matchAll(pattern)].map((match) => match[1]!);
}

describe("ci.yml", () => {
  it("checks out the full history, so the pull request migration check has the base commit", () => {
    // Regression (v0.0.7 review): `${{ github.event_name == 'pull_request' && 0 || 1 }}` is
    // always 1, because 0 is falsy in GitHub expressions. A depth-1 checkout of the merge commit
    // has no base commit, and `check-migrations.ts --base` stops with exit code 2.
    expect(values(ci, "fetch-depth")).toEqual(["0"]);
  });

  it("runs the migration check of a pull request against the base commit", () => {
    expect(ci).toMatch(/BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
    expect(ci).toContain('db:check-migrations --base "${BASE_SHA}"');
  });

  it("gives each commit on main its own concurrency group", () => {
    const [group] = values(ci, "group");
    expect(group).toContain("format('ci-main-{0}', github.sha)");
    expect(group).toContain("format('ci-{0}', github.ref)");
  });

  it("keeps the job name Verify (the required status check)", () => {
    expect(values(ci, "name")).toContain("Verify");
  });
});

describe("all workflows", () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));

  it.each(files)("%s has no `&& <falsy literal> ||` expression", (file) => {
    // `cond && 0 || x`, `cond && '' || x`, `cond && false || x` and `cond && null || x` always
    // give x in GitHub expressions.
    const code = readFileSync(join(WORKFLOWS, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(code).not.toMatch(/&&\s*(0|''|""|false|null)\s*\|\|/);
  });

  it.each(files)("%s has top-level permissions contents: read", (file) => {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    expect(text).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it.each(files)("%s pins each action to a full commit SHA", (file) => {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    for (const action of values(text, "uses")) {
      expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });
});
