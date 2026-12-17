import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TaskReadTokenSecret, TerminalTokenSecret } from "@devws/contracts";
import { HerdrCredential } from "@devws/contracts/herdr-values";
import { expect, it } from "vitest";

const scanner = fileURLToPath(
  new URL("../../../../.github/scripts/scan-secrets.mjs", import.meta.url),
);

it("reports project credentials and config assignments without printing their values", () => {
  const cwd = mkdtempSync(join(tmpdir(), "devws-secret-scan-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  try {
    git("init", "--quiet");
    git("config", "user.name", "Synthetic fixture");
    git("config", "user.email", "fixture@example.test");
    git("commit", "--allow-empty", "-m", "Start fixture");
    const base = git("rev-parse", "HEAD");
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
    git("add", "--force", ".");
    git("commit", "-m", "Add generated samples");

    const result = spawnSync(process.execPath, [scanner, base, git("rev-parse", "HEAD")], {
      cwd,
      encoding: "utf8",
    });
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
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});
