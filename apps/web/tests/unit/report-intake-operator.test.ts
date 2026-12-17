import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/report-intake-operator.ts", import.meta.url));
const workspaceId = "9a7c53ba-d24c-4c7a-8f72-9b4a1f162a4a";
const projectId = "b631cff5-2b41-4f3d-bbb5-a5c55cae2787";
const otherId = "cb30f387-e435-4293-a86b-8c8a572605ba";
const secret = "42".repeat(32);
let cwd: string;
let bindingFile: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "report-intake-"));
  bindingFile = join(cwd, ".env.development.local");
});

afterEach(() => rmSync(cwd, { force: true, recursive: true }));

function run(args: string[], env: NodeJS.Dict<string> = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...env, NODE_ENV: "test" },
    encoding: "utf8",
  });
}

it(
  "saves only the normalized binding and checks it without a signing key",
  { timeout: 30_000 },
  () => {
    const bind = run(["bind", workspaceId.toUpperCase(), projectId.toUpperCase()], {
      REPORT_INTAKE_SECRET: secret,
    });
    expect(bind.status).toBe(0);
    expect(bind.stdout).toBe("Saved the local report intake binding.\n");
    expect(readFileSync(bindingFile, "utf8")).toBe(
      `REPORT_INTAKE_WORKSPACE_ID=${workspaceId}\nREPORT_INTAKE_PROJECT_ID=${projectId}\n`,
    );
    const check = run(["check", workspaceId, projectId]);
    expect(check.status).toBe(0);
    expect(check.stdout).toBe("The local report intake binding matches.\n");
  },
);

it("preserves an existing file and omits the signing key from output", { timeout: 30_000 }, () => {
  const original = `REPORT_INTAKE_SECRET=${secret}\n`;
  writeFileSync(bindingFile, original);
  const bind = run(["bind", workspaceId, projectId]);
  expect(bind.status).toBe(1);
  expect(bind.stderr).toBe("The local development file already exists.\n");
  expect(readFileSync(bindingFile, "utf8")).toBe(original);
  const check = run(["check", workspaceId, projectId]);
  expect(check.status).toBe(1);
  expect(check.stderr).toBe("The saved report intake binding does not match.\n");
  expect(bind.stdout + check.stdout).toBe("");
});

it(
  "rejects missing configuration, an invalid UUID, or a different project",
  { timeout: 30_000 },
  () => {
    expect(run(["check", workspaceId, projectId]).stderr).toBe(
      "Could not read the local development file.\n",
    );
    const invalid = run(["bind", secret, projectId]);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).not.toContain(secret);
    expect(run(["bind", workspaceId, projectId]).status).toBe(0);
    const mismatch = run(["check", workspaceId, otherId]);
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toBe("The saved report intake binding does not match.\n");
  },
);

it("rejects a shell override that changes the bind target", { timeout: 30_000 }, () => {
  expect(run(["bind", workspaceId, projectId]).status).toBe(0);
  const override = run(["check", workspaceId, projectId], {
    REPORT_INTAKE_PROJECT_ID: otherId,
    REPORT_INTAKE_SECRET: secret,
  });
  expect(override.status).toBe(1);
  expect(override.stderr).toBe("Shell variables override the saved report intake binding.\n");
  expect(override.stdout).toBe("");
});

it("uses the same dotenv assignment syntax as Next.js", { timeout: 30_000 }, () => {
  expect(run(["bind", workspaceId, projectId]).status).toBe(0);
  appendFileSync(bindingFile, `REPORT_INTAKE_PROJECT_ID: ${otherId}\n`);

  const check = run(["check", workspaceId, projectId]);
  expect(check.status).toBe(1);
  expect(check.stderr).toBe("The saved report intake binding does not match.\n");
  expect(run(["check", workspaceId, otherId]).status).toBe(0);
});
