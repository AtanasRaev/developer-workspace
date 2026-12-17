/**
 * Migration compatibility check (docs/deployment.md, "Migration policy").
 *
 * The deployment applies the migrations before the new app version starts. During this time, the
 * running app version uses the new schema. Thus a new migration must not remove or change objects
 * that the running version uses. This script stops a deployment when a NEW migration contains
 * `DROP`, `RENAME` or `ALTER ... TYPE`, unless the file has the line comment
 * `-- expand-contract-approved`. It also stops a deployment when a migration that is already
 * applied (or already in the base commit) was changed.
 *
 * Modes:
 *
 *   --database        "New" = not applied to the database in DIRECT_URL (`_prisma_migrations`).
 *                     The deployment uses this mode. It reads only; it does not change data.
 *   --base <git-ref>  "New" = not in <git-ref>. CI uses this mode for pull requests.
 *
 * Node.js runs this file with type stripping. Do not use enums, namespaces or parameter properties.
 * The output contains migration names and rule names only. It never contains a URL, a host, a user
 * name or SQL.
 */
import { withGuardedClient } from "./guarded-pg-client.ts";
import { matchesProductionMigrationEndpoint } from "../src/lib/env/production.ts";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withUtcDatabaseUrl } from "../prisma/postgres-time-zone.ts";

export const APPROVAL_MARKER = "expand-contract-approved";
export const MIGRATION_FILE = "migration.sql";

/** The text of a `--` comment (from `--` to the end of the line) that approves the file. */
const APPROVAL_COMMENT = new RegExp(`^--[ \\t]*${APPROVAL_MARKER}(?![\\w-])`, "i");

// PostgreSQL accepts non-ASCII UTF-8 bytes in identifiers and dollar-quote tags.
const IDENTIFIER_CONTINUATION = /[\w$\u0080-\uFFFF]/;
const DOLLAR_QUOTE = /^\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/;

export type Rule = "DROP" | "RENAME" | "ALTER ... TYPE";

const RULES: ReadonlyArray<{ rule: Rule; pattern: RegExp }> = [
  { rule: "DROP", pattern: /\bDROP\b/i },
  { rule: "RENAME", pattern: /\bRENAME\b/i },
  // Also matches `ALTER TYPE ... ADD VALUE` (a new enum value). The running app version cannot
  // read an enum value that it does not know. Thus it needs the marker too.
  { rule: "ALTER ... TYPE", pattern: /\bALTER\b[\s\S]*\bTYPE\b/i },
];

/** A breaking pattern in one statement. `statement` starts at 1. */
export type Finding = { rule: Rule; statement: number };

/** A reason to stop the deployment. */
export type Problem = { migration: string; message: string };

/** The result of `scanSql`. */
export type ScannedSql = {
  /** The statements without comments. */
  statements: string[];
  /**
   * The `--` comments that start a line (only spaces or tabs before `--`), from `--` to the end
   * of the line. Text in strings, quoted identifiers, block comments and dollar-quoted bodies is
   * never a comment.
   */
  lineComments: string[];
};

/**
 * Splits SQL into statements and removes the comments (`--` and nested block comments).
 *
 * - String constants (`'...'`, `E'...'`) and dollar-quoted bodies (`$$...$$`, `$tag$...$tag$`)
 *   stay unchanged. A `DO` block or an `EXECUTE 'DROP ...'` thus still matches (fail closed).
 * - The content of a quoted identifier (`"..."`) is removed, because a name such as `"type"` or
 *   `"dropReason"` cannot run a statement.
 * - A semicolon splits statements only outside strings, identifiers and dollar quotes.
 */
export function scanSql(input: string): ScannedSql {
  // A UTF-8 byte order mark at the start is not SQL. Without this step, a marker on the first
  // line would not be at the start of its line.
  const sql = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const statements: string[] = [];
  const lineComments: string[] = [];
  let current = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      // PostgreSQL ends a `--` comment at a newline, and a newline is `\n` or `\r`. Thus `\r`
      // (also alone) ends the comment and starts a new line here too.
      let stop = i + 2;
      while (stop < n && sql[stop] !== "\n" && sql[stop] !== "\r") stop += 1;
      const lineStart = Math.max(sql.lastIndexOf("\n", i - 1), sql.lastIndexOf("\r", i - 1)) + 1;
      if (/^[ \t]*$/.test(sql.slice(lineStart, i))) {
        lineComments.push(sql.slice(i, stop));
      }
      i = stop;
      current += " ";
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      current += " ";
      continue;
    }
    if (c === "'") {
      const escapes =
        /[eE]/.test(sql[i - 1] ?? "") && !IDENTIFIER_CONTINUATION.test(sql[i - 2] ?? "");
      let j = i + 1;
      while (j < n) {
        if (escapes && sql[j] === "\\") {
          j += 2;
          continue;
        }
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      current += '""';
      i = j + 1;
      continue;
    }
    if (c === "$" && !IDENTIFIER_CONTINUATION.test(sql[i - 1] ?? "")) {
      const tag = DOLLAR_QUOTE.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        const stop = end === -1 ? n : end + tag[0].length;
        current += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (c === ";") {
      statements.push(current);
      current = "";
      i += 1;
      continue;
    }
    current += c;
    i += 1;
  }
  statements.push(current);
  return {
    statements: statements.map((s) => s.trim()).filter((s) => s.length > 0),
    lineComments,
  };
}

/** The statements of `scanSql`. */
export function splitStatements(sql: string): string[] {
  return scanSql(sql).statements;
}

/**
 * True when the SQL has the line comment `-- expand-contract-approved` at the start of a line.
 * The marker in a string, a quoted identifier, a block comment, a dollar-quoted body or after a
 * statement on the same line does not count.
 */
export function hasApprovalMarker(sql: string): boolean {
  return scanSql(sql).lineComments.some((comment) => APPROVAL_COMMENT.test(comment));
}

/** Returns each breaking pattern in the SQL. Comments do not count. */
export function findBreakingStatements(sql: string): Finding[] {
  const findings: Finding[] = [];
  splitStatements(sql).forEach((statement, index) => {
    for (const { rule, pattern } of RULES) {
      if (pattern.test(statement)) findings.push({ rule, statement: index + 1 });
    }
  });
  return findings;
}

/** Problems of one new migration: breaking statements without the approval marker. */
export function checkNewMigration(name: string, sql: string): Problem[] {
  if (hasApprovalMarker(sql)) return [];
  return findBreakingStatements(sql).map(({ rule, statement }) => ({
    migration: name,
    message: `statement ${statement} contains ${rule}. Use expand-and-contract, or add the line "-- ${APPROVAL_MARKER}" after review.`,
  }));
}

/** Prisma stores the SHA-256 (hex) of `migration.sql` in `_prisma_migrations.checksum`. */
export function migrationChecksum(sql: string | Buffer): string {
  return createHash("sha256").update(sql).digest("hex");
}

export type AppliedMigration = {
  name: string;
  checksum: string;
  finished: boolean;
  rolledBack: boolean;
};

export type CheckResult = { newMigrations: string[]; problems: Problem[] };

/**
 * Database mode. A migration is new when it has no finished, not rolled back row in
 * `_prisma_migrations`. An applied migration must have the same checksum as the file. An applied
 * migration must also exist in the repository (else the code is older than the database).
 */
export function compareWithApplied(
  onDisk: ReadonlyMap<string, string>,
  applied: readonly AppliedMigration[],
): CheckResult {
  const done = new Map<string, Set<string>>();
  for (const row of applied) {
    if (!row.finished || row.rolledBack) continue;
    const checksums = done.get(row.name) ?? new Set<string>();
    checksums.add(row.checksum);
    done.set(row.name, checksums);
  }
  const problems: Problem[] = [];
  const newMigrations: string[] = [];
  for (const [name, sql] of [...onDisk].sort(([a], [b]) => a.localeCompare(b))) {
    const checksums = done.get(name);
    if (!checksums) {
      newMigrations.push(name);
      problems.push(...checkNewMigration(name, sql));
    } else if (!checksums.has(migrationChecksum(sql))) {
      problems.push({
        migration: name,
        message: "was changed after it was applied. Do not change an applied migration.",
      });
    }
  }
  for (const name of [...done.keys()].sort()) {
    if (!onDisk.has(name)) {
      problems.push({
        migration: name,
        message:
          "is applied to the database, but it is not in this commit. Do not deploy an older commit.",
      });
    }
  }
  return { newMigrations, problems };
}

/** One record from `git diff --name-status -z --no-renames`, relative to the migrations directory. */
export type GitChange = { status: string; path: string };

/**
 * Base mode. A migration is new when its directory is not in the base commit. Each change to a
 * file of a migration that is in the base commit is a problem (also `migration_lock.toml`).
 */
export function compareWithBase(
  baseMigrations: ReadonlySet<string>,
  changes: readonly GitChange[],
  readSql: (name: string) => string,
): CheckResult {
  const problems: Problem[] = [];
  const newMigrations: string[] = [];
  for (const { status, path } of [...changes].sort((a, b) => a.path.localeCompare(b.path))) {
    const [directory, ...rest] = path.split("/");
    const name = directory ?? path;
    const isNew = !baseMigrations.has(name) && status === "A";
    if (isNew && rest.join("/") === MIGRATION_FILE) {
      newMigrations.push(name);
      problems.push(...checkNewMigration(name, readSql(name)));
    } else if (!isNew) {
      problems.push({
        migration: path,
        message: `is in the base commit and was changed (git status ${status}). Do not change an applied migration.`,
      });
    }
  }
  return { newMigrations, problems };
}

/** The migrations in a directory: each subdirectory that contains `migration.sql`. */
export function readMigrations(directory: string): Map<string, string> {
  const migrations = new Map<string, string>();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(directory, entry.name, MIGRATION_FILE);
    if (existsSync(file)) migrations.set(entry.name, readFileSync(file, "utf8"));
  }
  return migrations;
}

function git(directory: string, args: string[]): string {
  const output = execFileSync("git", ["-C", directory, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!isUtf8(output)) {
    throw new UsageError(
      "A Git migration path is not valid UTF-8. Check the migration names in the base and head commits.",
    );
  }
  return output.toString("utf8");
}

/** Base mode with the real Git repository. */
export function checkAgainstBase(directory: string, base: string): CheckResult {
  if (!/^[\w./^~-]+$/.test(base) || base.startsWith("-")) {
    throw new UsageError("The base ref is not valid.");
  }
  try {
    git(directory, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  } catch {
    throw new UsageError("The base commit is not available. Fetch it first (fetch-depth: 0).");
  }
  const baseMigrations = new Set(
    git(directory, ["ls-tree", "-z", "-d", "--name-only", base, "--", "."])
      .split("\0")
      .slice(0, -1),
  );
  const fields = git(directory, [
    "diff",
    "-z",
    "--name-status",
    "--no-renames",
    "--relative",
    base,
    "HEAD",
    "--",
    ".",
  ]).split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) {
    throw new Error("The migration diff does not contain complete status and path records.");
  }
  const changes: GitChange[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    changes.push({ status: fields[i]!, path: fields[i + 1]! });
  }
  return compareWithBase(baseMigrations, changes, (name) =>
    readFileSync(join(directory, name, MIGRATION_FILE), "utf8"),
  );
}

/** Reads `_prisma_migrations` (read-only). Returns an empty list when the table does not exist. */
export async function readAppliedMigrations(databaseUrl: string): Promise<AppliedMigration[]> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({
    connectionString: withUtcDatabaseUrl(databaseUrl),
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
  });
  return withGuardedClient(client, async () => {
    // Each statement of this session is read-only.
    await client.query("SET default_transaction_read_only = on");
    const table = await client.query<{ exists: boolean }>(
      "SELECT to_regclass(format('%I._prisma_migrations', current_schema())) IS NOT NULL AS exists",
    );
    if (!table.rows[0]?.exists) return [];
    const rows = await client.query<{
      migration_name: string;
      checksum: string;
      finished: boolean;
      rolled_back: boolean;
    }>(
      `SELECT migration_name, checksum, finished_at IS NOT NULL AS finished,
              rolled_back_at IS NOT NULL AS rolled_back
         FROM _prisma_migrations`,
    );
    return rows.rows.map((row) => ({
      name: row.migration_name,
      checksum: row.checksum,
      finished: row.finished,
      rolledBack: row.rolled_back,
    }));
  });
}

export class UsageError extends Error {
  override name = "UsageError";
}

const USAGE =
  "Usage: node scripts/check-migrations.ts --database | --base <git-ref>\n" +
  "  --database        compare with _prisma_migrations in the database in DIRECT_URL (read-only)\n" +
  "  --base <git-ref>  compare with a Git commit";

function report(result: CheckResult, source: string): number {
  // Git paths can contain line breaks. Keep each message on one line.
  const logPath = (path: string) => JSON.stringify(path).slice(1, -1);
  const names =
    result.newMigrations.length > 0 ? result.newMigrations.map(logPath).join(", ") : "none";
  console.log(`New migrations (${source}): ${names}`);
  if (result.problems.length === 0) {
    console.log("Migration compatibility check passed.");
    return 0;
  }
  for (const { migration, message } of result.problems) {
    console.error(`Migration ${logPath(migration)} ${message}`);
  }
  console.error(
    `Migration compatibility check failed (${result.problems.length} problems). Refer to docs/deployment.md, "Migration policy".`,
  );
  return 1;
}

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  directory: string,
): Promise<number> {
  const [mode, value, ...extra] = argv;
  if (mode === "--base" && value && extra.length === 0) {
    return report(checkAgainstBase(directory, value), `not in ${value}`);
  }
  if (mode === "--database" && value === undefined) {
    const url = env.DIRECT_URL;
    if (!url) throw new UsageError("DIRECT_URL is not set.");
    if (Object.entries(env).some(([key, value]) => key.startsWith("PG") && value !== undefined)) {
      throw new UsageError("Unset PG environment variables before checking the migration ledger.");
    }
    if (!matchesProductionMigrationEndpoint(url, env.PRODUCTION_DB_ENDPOINT)) {
      throw new UsageError(
        "Use an explicit migration URL without target overrides. Production requires PRODUCTION_DB_ENDPOINT.",
      );
    }
    const applied = await readAppliedMigrations(url);
    if (applied.length === 0) console.log("The database has no applied migrations (first deploy).");
    return report(compareWithApplied(readMigrations(directory), applied), "not applied");
  }
  throw new UsageError(USAGE);
}

if (import.meta.main) {
  const directory = join(import.meta.dirname, "..", "prisma", "migrations");
  main(process.argv.slice(2), process.env, directory)
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      if (error instanceof UsageError) {
        console.error(error.message);
      } else {
        console.error("Migration compatibility check stopped.");
      }
      process.exit(2);
    });
}
