import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AppliedMigration,
  checkAgainstBase,
  checkNewMigration,
  compareWithApplied,
  compareWithBase,
  findBreakingStatements,
  hasApprovalMarker,
  main,
  migrationChecksum,
  readMigrations,
  splitStatements,
} from "../../scripts/check-migrations";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "prisma", "migrations");

function rules(sql: string): string[] {
  return findBreakingStatements(sql).map((finding) => finding.rule);
}

describe("splitStatements", () => {
  it("splits on semicolons and removes comments", () => {
    const sql = `-- DROP TABLE a;\nCREATE TABLE "b" (id int); /* RENAME /* nested */ x */ SELECT 1;`;
    expect(splitStatements(sql)).toEqual(['CREATE TABLE "" (id int)', "SELECT 1"]);
  });

  it("keeps string constants and dollar-quoted bodies (fail closed)", () => {
    const sql = `DO $$ BEGIN EXECUTE 'DROP TABLE x; --'; END $$; SELECT E'it\\'s;'`;
    const statements = splitStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("DROP TABLE x; --");
    expect(statements[1]).toBe("SELECT E'it\\'s;'");
  });

  it.each(["_café2", "étiquette", "📝"])("keeps a dollar-quoted string with tag %s", (tag) => {
    const statement = `SELECT $${tag}$one; two$${tag}$`;
    expect(splitStatements(`${statement}; SELECT 1;`)).toEqual([statement, "SELECT 1"]);
  });

  it("keeps dollar signs in an unquoted non-ASCII identifier", () => {
    expect(splitStatements("SELECT 1 AS é$label$; SELECT 2;")).toEqual([
      "SELECT 1 AS é$label$",
      "SELECT 2",
    ]);
  });

  it("does not treat a comment marker in a string as a comment", () => {
    expect(rules("SELECT '--'; DROP TABLE x;")).toEqual(["DROP"]);
  });

  it("removes the content of quoted identifiers", () => {
    expect(splitStatements(`ALTER TABLE "drop" ADD COLUMN "type" "WorkspaceType"`)).toEqual([
      'ALTER TABLE "" ADD COLUMN "" ""',
    ]);
  });
});

describe("findBreakingStatements", () => {
  it.each([
    ['DROP TABLE "User";', "DROP"],
    ['ALTER TABLE "User" DROP COLUMN "name";', "DROP"],
    ['drop index "x";', "DROP"],
    ['ALTER TABLE "User" RENAME COLUMN "a" TO "b";', "RENAME"],
    ['ALTER TABLE "User" ALTER COLUMN "name" SET DATA TYPE TEXT;', "ALTER ... TYPE"],
    ['alter table "User"\n  alter column "name" type varchar(10);', "ALTER ... TYPE"],
    ["ALTER TYPE \"WorkspaceRole\" ADD VALUE 'GUEST';", "ALTER ... TYPE"],
    ["DO $$ BEGIN DROP TABLE x; END $$;", "DROP"],
  ])("finds %s", (sql, rule) => {
    expect(rules(sql)).toContain(rule);
  });

  it.each([
    'CREATE TABLE "User" ("id" UUID NOT NULL, "type" "WorkspaceType" NOT NULL);',
    "CREATE TYPE \"WorkspaceType\" AS ENUM ('PERSONAL', 'TEAM');",
    'ALTER TABLE "Workspace" ADD COLUMN "dropReason" TEXT;',
    'ALTER TABLE "User" ADD COLUMN "x" INT;\n-- DROP TABLE "User";',
    '/* ALTER TABLE "User" ALTER COLUMN "x" TYPE TEXT; */ CREATE INDEX "i" ON "User"("x");',
    'CREATE INDEX "Session_userId_idx" ON "Session"("userId");',
    "SELECT 1; -- RENAME later",
  ])("accepts %s", (sql) => {
    expect(rules(sql)).toEqual([]);
  });

  it("does not combine ALTER and TYPE from two statements", () => {
    expect(rules('ALTER TABLE "a" ADD COLUMN "b" INT; CREATE TYPE "c" AS ENUM (\'x\');')).toEqual(
      [],
    );
  });

  it("numbers the statements from 1", () => {
    expect(findBreakingStatements("SELECT 1; DROP TABLE x;")).toEqual([
      { rule: "DROP", statement: 2 },
    ]);
  });
});

describe("approval marker", () => {
  it.each([
    "-- expand-contract-approved\nDROP TABLE x;",
    "DROP TABLE x;\n  --expand-contract-approved: column unused since v0.2",
    "-- EXPAND-CONTRACT-APPROVED\nDROP TABLE x;",
  ])("accepts %j", (sql) => {
    expect(hasApprovalMarker(sql)).toBe(true);
    expect(checkNewMigration("m", sql)).toEqual([]);
  });

  it.each([
    "DROP TABLE x; -- expand-contract-approved",
    "/* expand-contract-approved */ DROP TABLE x;",
    "-- expand-contract-approved-later\nDROP TABLE x;",
    "-- not expand-contract-approved\nDROP TABLE x;",
  ])("rejects %j", (sql) => {
    expect(hasApprovalMarker(sql)).toBe(false);
    expect(checkNewMigration("m", sql)).toHaveLength(1);
  });

  it.each([
    ["in a string constant", "SELECT '\n-- expand-contract-approved\n';\nDROP TABLE x;"],
    ["in an E string constant", "SELECT E'it\\'s\n-- expand-contract-approved\n';\nDROP TABLE x;"],
    ["in a block comment", "/*\n-- expand-contract-approved\n*/\nDROP TABLE x;"],
    ["in a nested block comment", "/* a /* b */\n-- expand-contract-approved\n*/\nDROP TABLE x;"],
    ["in a dollar-quoted body", "DO $$\n-- expand-contract-approved\nBEGIN DROP TABLE x; END $$;"],
    [
      "in a tagged dollar-quoted body",
      "DO $fn$\n-- expand-contract-approved\n$fn$;\nDROP TABLE x;",
    ],
    [
      "in a quoted identifier",
      'CREATE TABLE "a\n-- expand-contract-approved\n" (id INT);\nDROP TABLE x;',
    ],
    ["after a statement on the same line", "DROP TABLE x; -- expand-contract-approved"],
  ])("does not accept the marker %s", (_, sql) => {
    expect(hasApprovalMarker(sql)).toBe(false);
    expect(checkNewMigration("m", sql).length).toBeGreaterThan(0);
  });

  it("accepts the marker after the end of a string, a block comment and a dollar body", () => {
    const sql =
      "SELECT 'x';\n/* note */\nDO $$ BEGIN NULL; END $$;\n-- expand-contract-approved\nDROP TABLE x;";
    expect(hasApprovalMarker(sql)).toBe(true);
  });

  it("ends a line comment at a bare carriage return, as PostgreSQL does", () => {
    // Without the rule, `DROP TABLE x;` would be part of the comment and not be found.
    expect(splitStatements("-- c\rDROP TABLE x;")).toEqual(["DROP TABLE x"]);
    expect(findBreakingStatements("-- c\rDROP TABLE x;")).toEqual([{ rule: "DROP", statement: 1 }]);
    expect(findBreakingStatements("SELECT 1; -- c\rDROP TABLE x;")).toEqual([
      { rule: "DROP", statement: 2 },
    ]);
  });

  it("accepts a marker line that a bare carriage return ends, and finds the next statement", () => {
    const sql = "-- expand-contract-approved\rDROP TABLE x;";
    expect(hasApprovalMarker(sql)).toBe(true);
    expect(findBreakingStatements(sql)).toEqual([{ rule: "DROP", statement: 1 }]);
    expect(checkNewMigration("m", sql)).toEqual([]);
  });

  it("accepts a marker at the start of a line after a bare carriage return", () => {
    expect(hasApprovalMarker("SELECT 1;\r-- expand-contract-approved\rDROP TABLE x;")).toBe(true);
    expect(hasApprovalMarker("SELECT 1; -- x\r  -- expand-contract-approved")).toBe(true);
  });

  it("accepts the marker on the first line after a UTF-8 byte order mark", () => {
    const sql = "\uFEFF-- expand-contract-approved\nDROP TABLE x;";
    expect(hasApprovalMarker(sql)).toBe(true);
    expect(checkNewMigration("m", sql)).toEqual([]);
    expect(findBreakingStatements("\uFEFFDROP TABLE x;")).toEqual([{ rule: "DROP", statement: 1 }]);
  });

  it("accepts the marker with CRLF line ends", () => {
    expect(hasApprovalMarker("-- expand-contract-approved\r\nDROP TABLE x;\r\n")).toBe(true);
  });

  it("names the migration and the rule in the problem", () => {
    expect(checkNewMigration("20270101000000_x", 'ALTER TABLE "a" RENAME TO "b";')).toEqual([
      {
        migration: "20270101000000_x",
        message: expect.stringContaining("statement 1 contains RENAME"),
      },
    ]);
  });
});

describe("compareWithApplied (database mode)", () => {
  const safe = 'CREATE TABLE "a" ("id" INT);';
  const breaking = 'DROP TABLE "a";';
  const applied = (name: string, sql: string, extra: Partial<AppliedMigration> = {}) => ({
    name,
    checksum: migrationChecksum(sql),
    finished: true,
    rolledBack: false,
    ...extra,
  });

  it("treats all migrations as new on the first deploy", () => {
    const disk = new Map([
      ["1_a", safe],
      ["2_b", safe],
    ]);
    expect(compareWithApplied(disk, [])).toEqual({ newMigrations: ["1_a", "2_b"], problems: [] });
  });

  it("checks only migrations that are not applied", () => {
    const disk = new Map([
      ["1_a", breaking],
      ["2_b", breaking],
    ]);
    const result = compareWithApplied(disk, [applied("1_a", breaking)]);
    expect(result.newMigrations).toEqual(["2_b"]);
    expect(result.problems.map((p) => p.migration)).toEqual(["2_b"]);
  });

  it("treats a failed or rolled back migration as not applied", () => {
    const disk = new Map([["1_a", breaking]]);
    for (const row of [
      applied("1_a", breaking, { finished: false }),
      applied("1_a", breaking, { rolledBack: true }),
    ]) {
      expect(compareWithApplied(disk, [row]).newMigrations).toEqual(["1_a"]);
    }
  });

  it("fails when an applied migration was changed", () => {
    const disk = new Map([["1_a", `${safe}\n`]]);
    const result = compareWithApplied(disk, [applied("1_a", safe)]);
    expect(result.newMigrations).toEqual([]);
    expect(result.problems).toEqual([
      { migration: "1_a", message: expect.stringContaining("changed after it was applied") },
    ]);
  });

  it("fails when an applied migration is not in the commit", () => {
    const result = compareWithApplied(new Map([["1_a", safe]]), [
      applied("1_a", safe),
      applied("2_b", safe),
    ]);
    expect(result.problems).toEqual([
      { migration: "2_b", message: expect.stringContaining("not in this commit") },
    ]);
  });
});

describe("compareWithBase (base mode)", () => {
  const read = (sql: Record<string, string>) => (name: string) => sql[name] ?? "";

  it("checks a migration directory that is not in the base", () => {
    const result = compareWithBase(
      new Set(["1_a"]),
      [{ status: "A", path: "2_b/migration.sql" }],
      read({ "2_b": 'ALTER TABLE "a" DROP COLUMN "b";' }),
    );
    expect(result.newMigrations).toEqual(["2_b"]);
    expect(result.problems).toHaveLength(1);
  });

  it.each(["M", "D", "T"])("fails on status %s of a file in the base", (status) => {
    const result = compareWithBase(
      new Set(["1_a"]),
      [{ status, path: "1_a/migration.sql" }],
      read({}),
    );
    expect(result.problems).toEqual([
      { migration: "1_a/migration.sql", message: expect.stringContaining(`status ${status}`) },
    ]);
  });

  it("fails on a changed migration_lock.toml and a new file in an existing migration", () => {
    const result = compareWithBase(
      new Set(["1_a", "migration_lock.toml"]),
      [
        { status: "M", path: "migration_lock.toml" },
        { status: "A", path: "1_a/extra.sql" },
      ],
      read({}),
    );
    expect(result.problems.map((p) => p.migration)).toEqual([
      "1_a/extra.sql",
      "migration_lock.toml",
    ]);
  });
});

describe("the migrations in the repository", () => {
  it("pass the check as new migrations (first deploy)", () => {
    const disk = readMigrations(MIGRATIONS_DIR);
    expect([...disk.keys()].length).toBeGreaterThanOrEqual(2);
    expect(compareWithApplied(disk, []).problems).toEqual([]);
  });

  it("commits the Stripe enum addition separately from the table migration", () => {
    const disk = readMigrations(MIGRATIONS_DIR);
    const source = disk.get("20261218140000_stripe_plan_grant_source")!;
    const billing = disk.get("20261218141000_stripe_billing")!;
    expect(source).toContain(`ALTER TYPE "PlanGrantSource" ADD VALUE 'STRIPE';`);
    expect(splitStatements(source)).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '2s'",
      `ALTER TYPE "" ADD VALUE 'STRIPE'`,
      "COMMIT",
    ]);
    expect(splitStatements(billing).slice(0, 2)).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '2s'",
    ]);
    expect(splitStatements(billing).at(-1)).toBe("COMMIT");
    expect(findBreakingStatements(billing)).toEqual([]);
  });

  it("are not changed after they were applied (checksums of the applied files)", () => {
    // SHA-256 of the files as they were applied to the Neon databases in v0.0.2 and v0.0.3. The
    // same values are in `_prisma_migrations.checksum`. Never change an applied migration.
    const applied = [
      ["20261130170000_init", "b5eb1823d7bb0cb176de95885eb6d73010fb8d37e0bed467dad571d0ba30c032"],
      ["20261130200000_auth", "10696506a5da5eb7652513d66dab4fa4556970514c363cee9d23f59f58225ef9"],
    ].map(([name, checksum]) => ({
      name: name!,
      checksum: checksum!,
      finished: true,
      rolledBack: false,
    }));
    const disk = readMigrations(MIGRATIONS_DIR);
    for (const { name } of applied) expect(disk.has(name)).toBe(true);
    const result = compareWithApplied(disk, applied);
    expect(result.problems).toEqual([]);
  });
});

describe("checkAgainstBase with a Git repository", () => {
  let repo: string;
  let migrations: string;
  const run = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "pipe", encoding: "utf8" });
  const commitAll = (message: string) => {
    run("add", "-A");
    run(
      ...[
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
      ],
      ...["commit", "-q", "--no-verify", "-m", message],
    );
  };
  const write = (name: string, sql: string) => {
    mkdirSync(join(migrations, name), { recursive: true });
    writeFileSync(join(migrations, name, "migration.sql"), sql);
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "devws-migration-check-"));
    run("init", "-q");
    migrations = join(repo, "apps", "web", "prisma", "migrations");
    write("1_init", 'CREATE TABLE "a" ("id" INT);');
    writeFileSync(join(migrations, "migration_lock.toml"), 'provider = "postgresql"\n');
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("finds new, approved and changed migrations relative to the base", { timeout: 30_000 }, () => {
    commitAll("base");
    write("2_safe", 'ALTER TABLE "a" ADD COLUMN "b" INT;');
    write("3_drop", 'ALTER TABLE "a" DROP COLUMN "id";');
    write("4_approved", '-- expand-contract-approved\nALTER TABLE "a" RENAME TO "c";');
    write("1_init", 'CREATE TABLE "a" ("id" BIGINT);');
    commitAll("head");

    const result = checkAgainstBase(migrations, "HEAD^");
    expect(result.newMigrations).toEqual(["2_safe", "3_drop", "4_approved"]);
    expect(result.problems.map((p) => p.migration)).toEqual(["1_init/migration.sql", "3_drop"]);
  });

  it(
    "checks all committed migration paths and preserves non-ASCII names from the base",
    { timeout: 30_000 },
    () => {
      run("config", "core.quotePath", "true");
      write("5_café", "SELECT 1;");
      commitAll("base with a non-ASCII path");
      write("5_café", "SELECT 2;");
      writeFileSync(join(migrations, "5_café", "extra.sql"), "SELECT 5;");
      write("6_ascii", "SELECT 3;");
      write("7_café", "DROP TABLE example;");
      write("8_\tspaced", "SELECT 4;");
      write("9_\nnewline", "SELECT 6;");
      write("10_\uFFFD", "SELECT 7;");
      commitAll("head with ASCII and non-ASCII paths");

      const result = checkAgainstBase(migrations, "HEAD^");
      expect(result.newMigrations).toEqual([
        "10_\uFFFD",
        "6_ascii",
        "7_café",
        "8_\tspaced",
        "9_\nnewline",
      ]);
      expect(result.problems).toEqual([
        { migration: "5_café/extra.sql", message: expect.stringContaining("git status A") },
        { migration: "5_café/migration.sql", message: expect.stringContaining("git status M") },
        { migration: "7_café", message: expect.stringContaining("contains DROP") },
      ]);
    },
  );

  it.each(["base", "head"])(
    "rejects malformed UTF-8 in the %s commit",
    { timeout: 30_000 },
    (position) => {
      const malformedPath = Buffer.concat([Buffer.from(`${migrations}/2_`), Buffer.from([0xff])]);
      const malformedFile = Buffer.concat([malformedPath, Buffer.from("/migration.sql")]);
      const writeBoth = () => {
        write("2_\uFFFD", "SELECT 2;");
        mkdirSync(malformedPath);
        writeFileSync(malformedFile, "SELECT 3;");
      };
      if (position === "base") writeBoth();
      commitAll("base");
      if (position === "head") writeBoth();
      write("3_valid", "SELECT 4;");
      commitAll("head");

      expect(() => checkAgainstBase(migrations, "HEAD^")).toThrow(
        "A Git migration path is not valid UTF-8. Check the migration names in the base and head commits.",
      );
    },
  );

  it("stops with a usage error for an unknown or unsafe base", { timeout: 30_000 }, async () => {
    expect(() => checkAgainstBase(migrations, "0".repeat(40))).toThrow(/not available/);
    expect(() => checkAgainstBase(migrations, "--output=x")).toThrow(/not valid/);
    await expect(main([], {}, migrations)).rejects.toThrow(/Usage/);
    await expect(main(["--database"], {}, migrations)).rejects.toThrow(/DIRECT_URL/);
  });
});

describe("migration database identity", () => {
  const localUrl = "postgresql://dev:synthetic@direct.example.test/devws_dev?sslmode=verify-full";
  const endpoint = "ep-production.region.aws.neon.tech";
  const productionUrl = `postgresql://devws_prod_migrate:synthetic@${endpoint}/devws_prod?sslmode=verify-full`;
  const identity = vi.fn();

  beforeEach(() => {
    identity.mockClear();
    vi.spyOn(pg.Client.prototype, "connect").mockImplementation(function (this: pg.Client) {
      identity({ host: this.host, user: this.user, database: this.database });
      // Inspect the installed client without opening a connection.
      throw new Error("Synthetic connection stopped.");
    });
    vi.spyOn(pg.Client.prototype, "end").mockImplementation(() => Promise.resolve());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    {
      target: localUrl,
      host: "direct.example.test",
      user: "dev",
      database: "devws_dev",
      endpoint: undefined,
    },
    {
      target: productionUrl,
      host: endpoint,
      user: "devws_prod_migrate",
      database: "devws_prod",
      endpoint,
    },
  ])(
    "passes the checked identity $user@$host/$database to the installed client",
    async (fixture) => {
      await expect(
        main(
          ["--database"],
          {
            DIRECT_URL: fixture.target,
            PRODUCTION_DB_ENDPOINT: fixture.endpoint,
          },
          MIGRATIONS_DIR,
        ),
      ).rejects.toThrow("Synthetic connection stopped.");
      expect(identity).toHaveBeenCalledExactlyOnceWith({
        host: fixture.host,
        user: fixture.user,
        database: fixture.database,
      });
    },
  );

  it("rejects PG environment overrides even when the URL has a complete identity", async () => {
    vi.stubEnv("PGHOST", "override.example.test");
    await expect(
      main(
        ["--database"],
        {
          DIRECT_URL: productionUrl,
          PRODUCTION_DB_ENDPOINT: endpoint,
          PGHOST: process.env.PGHOST,
        },
        MIGRATIONS_DIR,
      ),
    ).rejects.toThrow("Unset PG environment variables");
    expect(identity).not.toHaveBeenCalled();
  });

  it("blocks target fallback and overrides that would give pg a production identity", async () => {
    vi.stubEnv("PGDATABASE", "devws_prod");
    const target = "postgresql://dev:synthetic@clone.example.test/?user=devws_prod_migrate";
    const client = new pg.Client({ connectionString: target });
    expect({ host: client.host, user: client.user, database: client.database }).toEqual({
      host: "clone.example.test",
      user: "devws_prod_migrate",
      database: "devws_prod",
    });
    await expect(
      main(
        ["--database"],
        {
          DIRECT_URL: target,
          PGDATABASE: process.env.PGDATABASE,
        },
        MIGRATIONS_DIR,
      ),
    ).rejects.toThrow("Unset PG environment variables");
    expect(identity).not.toHaveBeenCalled();
  });

  it.each([
    `${localUrl}&user=devws_prod_migrate`,
    `${localUrl}&dbname=devws_prod`,
    `${localUrl}&host=clone.example.test`,
    `${localUrl}&%68ost=clone.example.test`,
    `${localUrl}&options=-c+endpoint=ep-clone`,
    "postgresql://dev:synthetic@direct.example.test/",
    "postgresql://direct.example.test/devws_dev",
    "postgresql:///devws_dev",
    productionUrl.replace("devws_prod?", "devws%5Fprod?"),
    productionUrl.replace("devws_prod_migrate", "devws%5Fprod_migrate"),
  ])(
    "rejects ambiguous targets or production identities without an endpoint (%#)",
    async (target) => {
      await expect(main(["--database"], { DIRECT_URL: target }, MIGRATIONS_DIR)).rejects.toThrow(
        "Use an explicit migration URL",
      );
      expect(identity).not.toHaveBeenCalled();
    },
  );
});

it(
  "prints the documented fixed message for an unexpected migration check error",
  { timeout: 30_000 },
  () => {
    const web = join(import.meta.dirname, "../..");
    const pgEntry = import.meta.resolve("pg");
    const preload = `
    import pg from ${JSON.stringify(pgEntry)};
    pg.Client.prototype.connect = async () => {
      throw new Error("SYNTHETIC_DATABASE_ERROR_DETAIL");
    };
  `;
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(preload)}`,
        "scripts/check-migrations.ts",
        "--database",
      ],
      {
        cwd: web,
        env: {
          NODE_ENV: "test",
          DIRECT_URL: "postgresql://dev:synthetic@direct.example.test/devws_dev",
        },
        encoding: "utf8",
      },
    );
    const diagnostic = "Migration compatibility check stopped.";
    expect(child.status).toBe(2);
    expect(child.stdout).toBe("");
    expect(child.stderr).toBe(`${diagnostic}\n`);
    expect(readFileSync(join(web, "../../docs/deployment.md"), "utf8")).toContain(
      `For an unexpected error, it shows the fixed message \`${diagnostic}\``,
    );
  },
);
