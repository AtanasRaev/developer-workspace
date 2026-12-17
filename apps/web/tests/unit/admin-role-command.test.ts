import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const email = "SYNTHETIC-admin@example.com";

it("keeps the address out of pnpm output and refuses marked runtimes", { timeout: 30_000 }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "devws-admin-role-command-"));
  try {
    const pkg: { scripts: Record<string, string> } = JSON.parse(
      readFileSync("package.json", "utf8"),
    );
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ type: "module", scripts: { "admin:role": pkg.scripts["admin:role"] } }),
    );
    mkdirSync(join(cwd, "scripts"));
    copyFileSync("scripts/admin-role.ts", join(cwd, "scripts/admin-role.ts"));
    // The launcher test uses a mock database operation. The integration test runs the real module.
    writeFileSync(
      join(cwd, "scripts/admin-role-operation.ts"),
      `export async function changePlatformRole(options) {
        if (options.email !== ${JSON.stringify(email + "\n")}) throw new Error(options.email);
        if (options.role === "USER") throw new Error(options.email);
        return options.apply ? { userId: "fixture", auditId: "audit" } : { userId: "fixture" };
      }`,
    );
    const run = (args: string[], marker?: string) => {
      const result = spawnSync("pnpm", ["admin:role", "--", ...args], {
        cwd,
        encoding: "utf8",
        input: email + "\n",
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "test",
          ADMIN_ROLE_DATABASE_URL: "fixture",
          ADMIN_ROLE_CONFIRM_TARGET: "fixture",
          ...(marker ? { [marker]: "true" } : {}),
        },
      });
      expect(result.error).toBeUndefined();
      for (const stream of [result.stdout, result.stderr]) {
        expect(stream.toLowerCase()).not.toContain(email.toLowerCase());
      }
      return result;
    };

    const dryRun = run(["--role", "ADMIN"]);
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain('{"userId":"fixture"}');

    const write = run(["--role", "ADMIN", "--apply"]);
    expect(write.status).toBe(0);
    expect(write.stdout).toContain('{"userId":"fixture","auditId":"audit"}');

    const failure = run(["--role", "USER"]);
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain("Role operation failed.");
    expect(failure.stdout).not.toContain('"userId"');

    for (const marker of [
      "CI",
      "VERCEL",
      "DEVWS_RUNTIME",
      "DEVWS_STANDALONE",
      "__NEXT_PRIVATE_STANDALONE_CONFIG",
    ]) {
      const blocked = run(["--role", "ADMIN", "--apply"], marker);
      expect(blocked.status).toBe(1);
      expect(blocked.stderr).toContain("Run the role command from a local checkout.");
      expect(blocked.stdout).not.toContain('"userId"');
    }
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});
