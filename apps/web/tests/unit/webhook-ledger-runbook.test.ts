import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const runbook = readFileSync(join(repo, "docs/github-merge-webhook.md"), "utf8");
const blocks = [...runbook.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((match) => match[1]!);
const verifier = blocks.find((block) => block.includes("reviewed_ledger() {"));
const reset = blocks.find((block) => block.includes("reset_reviewed_owner() {"));
const transfer = blocks.find((block) => block === "reviewed_ledger transfer");
const migrationPath = "apps/web/prisma/migrations";
const url = "postgresql://neondb_owner:synthetic@direct.example.test/devws_dev?sslmode=verify-full";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

it.for([
  { revision: "08d40c1b0b21188744f69e1aa6e9355401df6ed4", migrationCount: 14, hasHelper: false },
  { revision: "b071e46cc3f980d1799ca119bc9e150272a32cd1", migrationCount: 37, hasHelper: false },
  { revision: "HEAD", hasHelper: true },
])(
  "gates the reset and transfer on the migration ledger at $revision",
  { timeout: 30_000 },
  ({ revision, migrationCount, hasHelper }, context) => {
    expect(verifier).toBeDefined();
    expect(reset).toBeDefined();
    expect(transfer).toBeDefined();

    const shallow = git(repo, "rev-parse", "--is-shallow-repository") === "true";
    if (
      revision !== "HEAD" &&
      shallow &&
      spawnSync("git", ["cat-file", "-e", revision], {
        cwd: repo,
        stdio: "ignore",
      }).status === 1
    ) {
      context.skip(
        `Revision ${revision} is absent in this shallow clone. Run git fetch --unshallow.`,
      );
    }

    const sandbox = mkdtempSync(join(tmpdir(), "webhook-ledger-"));
    try {
      const checkout = join(sandbox, "checkout");
      const reviewedSha = git(repo, "rev-parse", "--verify", `${revision}^{commit}`);
      git(
        sandbox,
        "clone",
        "--quiet",
        "--shared",
        "--no-checkout",
        "--single-branch",
        "--no-tags",
        repo,
        checkout,
      );
      if (shallow && revision !== "HEAD") {
        // A single-branch clone can omit a historical commit fetched by SHA.
        git(checkout, "fetch", "--quiet", "--depth", "1", repo, reviewedSha);
      }
      git(
        checkout,
        "sparse-checkout",
        "set",
        "apps/web/prisma",
        "apps/web/scripts",
        "apps/web/src/lib/env",
      );
      git(
        checkout,
        "-c",
        "core.hooksPath=/dev/null",
        "checkout",
        "--quiet",
        "--detach",
        reviewedSha,
      );
      expect(existsSync(join(checkout, "apps/web/scripts/hosted-targets.ts"))).toBe(hasHelper);

      const ledger = git(checkout, "ls-files", "--", migrationPath)
        .split("\n")
        .filter((file) => file.endsWith("/migration.sql"))
        .map((file) => ({
          migration_name: relative(migrationPath, dirname(file)),
          checksum: createHash("sha256")
            .update(readFileSync(join(checkout, file)))
            .digest("hex"),
          finished: true,
          rolled_back: false,
        }));
      expect(ledger.length).toBeGreaterThan(0);
      if (migrationCount !== undefined) expect(ledger).toHaveLength(migrationCount);

      const pg = join(checkout, "apps/web/node_modules/pg");
      mkdirSync(pg, { recursive: true });
      writeFileSync(
        join(pg, "index.js"),
        `
      const { readFileSync } = require("node:fs");
      const { EventEmitter } = require("node:events");
      module.exports.Client = class extends EventEmitter {
        async connect() {}
        async query(sql) {
          if (sql.startsWith("SET ")) return {};
          if (sql.startsWith("SELECT to_regclass")) return { rows: [{ exists: true }] };
          if (sql.includes("FROM _prisma_migrations")) {
            return { rows: JSON.parse(readFileSync(process.env.TEST_LEDGER, "utf8")) };
          }
          throw new Error("Unexpected query");
        }
        async end() {}
      };
    `,
      );

      const bin = join(sandbox, "bin");
      mkdirSync(bin);
      symlinkSync(process.execPath, join(bin, "node"));
      writeFileSync(
        join(bin, "neon"),
        `#!/bin/bash
case "$*" in
  'connection-string br-synthetic-branch --project-id synthetic-project --role-name neondb_owner --database-name devws_dev --endpoint-type read_write --ssl verify-full')
    printf '%s\\n' "$TEST_OWNER_URL" ;;
  'roles reset-password neondb_owner --project-id synthetic-project --branch br-synthetic-branch')
    printf 'reset\\n' >> "$TEST_WRITES" ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      );
      writeFileSync(
        join(bin, "gh"),
        `#!/bin/bash
[[ "$*" == 'secret set NEON_DEVELOPMENT_DIRECT_URL --app actions --repo github.com/AtanasRaev/developer-workspace' ]] || exit 1
IFS= read -r value
[[ "$value" == "$TEST_OWNER_URL" ]] || exit 1
printf 'transfer\\n' >> "$TEST_WRITES"
`,
        { mode: 0o700 },
      );

      const ledgerPath = join(sandbox, "ledger.json");
      const writes = join(sandbox, "writes");
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: "test",
        PATH: `${bin}:${process.env.PATH}`,
        TEST_LEDGER: ledgerPath,
        TEST_OWNER_URL: url,
        TEST_WRITES: writes,
        WEBHOOK_NEON_PROJECT_ID: "synthetic-project",
        WEBHOOK_NEON_BRANCH_ID: "br-synthetic-branch",
        WEBHOOK_REVIEWED_REVISION: reviewedSha,
        WEBHOOK_DEVELOPMENT_DB_HOST: "direct.example.test",
      };
      const run = (block: string) => {
        const result = spawnSync("bash", ["-c", `${verifier}\n${block}`], {
          cwd: checkout,
          env,
          encoding: "utf8",
          timeout: 15_000,
        });
        expect(result.error).toBeUndefined();
        return { status: result.status, stderr: result.stderr };
      };

      writeFileSync(ledgerPath, JSON.stringify(ledger));
      expect(run(reset!)).toEqual({ status: 0, stderr: "" });
      expect(readFileSync(writes, "utf8")).toBe("reset\n");
      expect(run(transfer!)).toEqual({ status: 0, stderr: "" });
      expect(readFileSync(writes, "utf8")).toBe("reset\ntransfer\n");

      ledger[0]!.checksum = "0".repeat(64);
      writeFileSync(ledgerPath, JSON.stringify(ledger));
      const rejected = { status: 1, stderr: "Stop: target or migration ledger check.\n" };
      expect(run(reset!)).toEqual(rejected);
      expect(run(transfer!)).toEqual(rejected);
      expect(readFileSync(writes, "utf8")).toBe("reset\ntransfer\n");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  },
);
