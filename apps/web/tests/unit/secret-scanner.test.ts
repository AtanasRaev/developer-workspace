import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TaskReadTokenSecret, TerminalTokenSecret } from "@devws/contracts";
import { HerdrCredential } from "@devws/contracts/herdr-values";
import { expect, it } from "vitest";

const scanner = fileURLToPath(
  new URL("../../../../.github/scripts/scan-secrets.mjs", import.meta.url),
);
const repo = fileURLToPath(new URL("../../../../", import.meta.url));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function scan(cwd: string, base: string, head: string) {
  return spawnSync(process.execPath, [scanner, base, head], { cwd, encoding: "utf8" });
}

function emptyTree(cwd: string): string {
  return git(cwd, "hash-object", "-t", "tree", "-w", "--stdin");
}

function withTestRepo(run: (cwd: string) => void): void {
  const cwd = mkdtempSync(join(tmpdir(), "devws-secret-scan-"));
  try {
    git(cwd, "init", "--quiet");
    run(cwd);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

it(
  "reports project credentials and config assignments without printing their values",
  { timeout: 30_000 },
  () => {
    withTestRepo((cwd) => {
      const id = randomUUID();
      const material = randomBytes(32).toString("base64url");
      const timer = TerminalTokenSecret.parse(`dwst_${id}_${material}`);
      const task = TaskReadTokenSecret.parse(`dwsq_${id}_${material}`);
      const herdr = HerdrCredential.parse(`herdr1.${id}.${material}`);
      const key = "BETTER_AUTH_SECRET";
      const value = randomBytes(24).toString("hex");
      writeFileSync(join(cwd, "samples.txt"), `Bearer ${timer}\nBearer ${task}\nBearer ${herdr}\n`);
      writeFileSync(join(cwd, ".env"), `export ${key}=${value}\n${key}="${value}"\n`);
      writeFileSync(join(cwd, "config.yml"), `env:\n  ${key}: ${value} # fixture\n`);
      writeFileSync(join(cwd, "config.yaml"), `'${key}': '${value}'\n`);
      writeFileSync(join(cwd, "config.json"), JSON.stringify({ [key]: value }) + "\n");
      writeFileSync(join(cwd, "example.env"), `${key}=\n${key}=\${AUTH_SECRET}\n`);
      git(cwd, "add", "--force", ".");
      const result = scan(cwd, emptyTree(cwd), git(cwd, "write-tree"));
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr.trim().split("\n")).toEqual([
        '".env":1 possible secret (unquoted-env-secret)',
        '".env":2 possible secret (assigned-secret)',
        '"config.json":1 possible secret (assigned-secret)',
        '"config.yaml":1 possible secret (assigned-secret)',
        '"config.yml":2 possible secret (unquoted-yaml-secret)',
        '"samples.txt":1 possible secret (timer-token)',
        '"samples.txt":2 possible secret (task-read-token)',
        '"samples.txt":3 possible secret (herdr-credential)',
      ]);
    });
  },
);

it("finds no secrets in the full repository tree", { timeout: 30_000 }, () => {
  const result = scan(repo, emptyTree(repo), git(repo, "rev-parse", "HEAD"));
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe("");
  expect(result.status).toBe(0);
});

it("accepts reviewed fixtures only at the exact path, rule and value", { timeout: 30_000 }, () => {
  withTestRepo((cwd) => {
    const path = ".github/workflows/ci.yml";
    const fixture = readFileSync(join(repo, path), "utf8");
    const passwordLine = /^\s*POSTGRES_PASSWORD: ([\w-]+)$/m.exec(fixture);
    expect(passwordLine).not.toBeNull();
    const password = passwordLine![1]!;

    mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
    writeFileSync(join(cwd, path), fixture);
    git(cwd, "add", "--force", ".");
    const base = git(cwd, "write-tree");
    const accepted = scan(cwd, emptyTree(cwd), base);
    expect(accepted.stderr).toBe("");
    expect(accepted.status).toBe(0);

    const different = randomBytes(24).toString("hex");
    writeFileSync(
      join(cwd, path),
      `POSTGRES_PASSWORD: ${different}\nPOSTGRES_PASSWORD: "${password}"\n`,
    );
    writeFileSync(join(cwd, ".github/workflows/other.yml"), `POSTGRES_PASSWORD: ${password}\n`);
    git(cwd, "add", "--force", ".");
    const rejected = scan(cwd, base, git(cwd, "write-tree"));
    expect(rejected.status).toBe(1);
    expect(rejected.stdout).toBe("");
    expect(rejected.stderr.trim().split("\n")).toEqual([
      `"${path}":1 possible secret (unquoted-yaml-secret)`,
      `"${path}":2 possible secret (assigned-secret)`,
      '".github/workflows/other.yml":1 possible secret (unquoted-yaml-secret)',
    ]);
  });
});
