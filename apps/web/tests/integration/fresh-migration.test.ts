import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { hashPassword } from "better-auth/crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { POST as linkHerdr } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/associations/route";
import { DELETE as unlinkHerdr } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/associations/[associationId]/route";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { createAuth } from "@/lib/auth";
import * as database from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { uuidv7 } from "@/lib/uuidv7";
import { ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import {
  compareWithApplied,
  readMigrations,
  type AppliedMigration,
} from "../../scripts/check-migrations";
import { herdrBaseline, herdrObservation, herdrSignal } from "../fixtures/herdr-monitoring";
import * as authorization from "@/modules/workspaces/authorization";
import { authRequest, BASE_URL, sessionCookie } from "../setup/auth-request";
import { createTeamWorkspace, PASSWORD } from "../setup/users";

const run = promisify(execFile);
const { getDb, poolConfig } = database;
const db = getDb();

/** A new, empty schema in the test database. The test drops it at the end. */
const SCHEMA = `fresh_migration_${randomBytes(6).toString("hex")}`;
const UPGRADE_SCHEMA = `upgrade_migration_${randomBytes(6).toString("hex")}`;
const TIMER_LOCK_MIGRATIONS = [
  { migration: "20261204120000_billable_earnings", ownershipTransfer: false },
  { migration: "20261214120000_team_project_timers", ownershipTransfer: false },
  { migration: "20261214121000_team_timer_active_membership", ownershipTransfer: true },
].map((item) => ({ ...item, schema: `timer_lock_${randomBytes(6).toString("hex")}` }));
const BASELINE_MIGRATIONS = ["20261130170000_init", "20261130200000_auth"];
// Compare only the columns present in both schemas.
const projectMarkColumns = { color: true, icon: true } as const;
const pilotColumns = {
  workspaceId: true,
  projectId: true,
  revision: true,
  binding: true,
  repositoryId: true,
  name: true,
  url: true,
  verifiedAt: true,
  accessLost: true,
} as const;
const baselineMembership = {
  workspaceId: true,
  userId: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;
const PROJECTS_BASELINE_MIGRATIONS = [...BASELINE_MIGRATIONS, "20261202120000_projects"];
const TASKS_BASELINE_MIGRATIONS = [...PROJECTS_BASELINE_MIGRATIONS, "20261202130000_tasks"];
const COMPLETED_TIMER_SESSIONS_MIGRATION = "20261210120000_completed_timer_sessions";
const MERGE_OUTBOX_MIGRATION = "20261214123000_merge_outbox";
const PROJECT_CLIENTS_MIGRATION = "20261215120000_project_clients";
const MIGRATIONS = readdirSync("prisma/migrations", { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const PROJECT_UPGRADES = [
  {
    slice: "Projects",
    schema: `projects_upgrade_migration_${randomBytes(6).toString("hex")}`,
    migrations: PROJECTS_BASELINE_MIGRATIONS,
    preserveTasks: false,
    preserveTimeEntries: false,
  },
  {
    slice: "Tasks",
    schema: `tasks_upgrade_migration_${randomBytes(6).toString("hex")}`,
    migrations: TASKS_BASELINE_MIGRATIONS,
    preserveTasks: true,
    preserveTimeEntries: false,
  },
  {
    slice: "Manual Time",
    schema: `manual_time_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [...TASKS_BASELINE_MIGRATIONS, "20261202220000_manual_time"],
    preserveTasks: true,
    preserveTimeEntries: true,
  },
  {
    slice: "Time summaries",
    schema: `earnings_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
  },
  {
    slice: "Monthly Dashboard",
    schema: `links_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
      "20261204120000_billable_earnings",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
  },
  {
    slice: "Manual Links",
    schema: `terminal_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
      "20261204120000_billable_earnings",
      "20261205120000_manual_links",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
  },
  {
    slice: "Terminal Start",
    schema: `terminal_control_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
      "20261204120000_billable_earnings",
      "20261205120000_manual_links",
      "20261206120000_terminal_start",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
  },
  {
    slice: "Terminal Timer Lifecycle",
    schema: `terminal_tasks_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
      "20261204120000_billable_earnings",
      "20261205120000_manual_links",
      "20261206120000_terminal_start",
      "20261207120000_terminal_timer_control",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
  },
  {
    slice: "CLI Login",
    schema: `github_repository_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: [
      ...TASKS_BASELINE_MIGRATIONS,
      "20261202220000_manual_time",
      "20261203120000_project_timers",
      "20261204120000_billable_earnings",
      "20261205120000_manual_links",
      "20261206120000_terminal_start",
      "20261207120000_terminal_timer_control",
      "20261208120000_terminal_task_read",
    ],
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
    githubRepositoryUpgrade: true,
  },
  {
    slice: "Task PR Picker",
    schema: `completed_timer_sessions_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: MIGRATIONS.filter((migration) => migration < COMPLETED_TIMER_SESSIONS_MIGRATION),
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
    preserveGitHubConnection: true,
  },
  {
    slice: "GitHub Issues",
    schema: `webhook_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: MIGRATIONS.filter((migration) => migration <= COMPLETED_TIMER_SESSIONS_MIGRATION),
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
    preserveGitHubConnection: true,
    preserveCompletedSessions: true,
  },
  {
    slice: "GitHub merge receiver",
    schema: `outbox_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: MIGRATIONS.filter((migration) => migration < MERGE_OUTBOX_MIGRATION),
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
    preserveGitHubConnection: true,
    preserveCompletedSessions: true,
    preserveMergeFact: true,
  },
  {
    slice: "Project clients",
    schema: `project_clients_upgrade_${randomBytes(6).toString("hex")}`,
    migrations: MIGRATIONS.filter((migration) => migration < PROJECT_CLIENTS_MIGRATION),
    preserveTasks: true,
    preserveTimeEntries: true,
    preserveTimers: true,
    preservePrices: true,
    preserveLinks: true,
    preserveTerminal: true,
    preserveControl: true,
    preserveGitHubConnection: true,
    preserveCompletedSessions: true,
  },
];

async function assertTestDatabase(): Promise<void> {
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assertConnectedToTestDatabase(row?.name ?? "");
}

afterAll(async () => {
  try {
    // The guard runs again before the DROP: the DROP must also occur only in the test database.
    await assertTestDatabase();
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${UPGRADE_SCHEMA}" CASCADE`);
    for (const { schema } of TIMER_LOCK_MIGRATIONS) {
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    for (const { schema } of PROJECT_UPGRADES) {
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
  } finally {
    await db.$disconnect();
  }
});

/**
 * The environment for the Prisma CLI. DB_TARGET=test makes prisma.config.ts use TEST_DATABASE_URL
 * after the test database guard. The URL gets `schema=<SCHEMA>`, so the CLI applies the migrations
 * to the empty schema only.
 *
 * The integration setup sets DATABASE_URL to the test URL. The guard rejects a TEST_DATABASE_URL
 * that is equal to DATABASE_URL, so the child process does not get the changed values.
 * prisma.config.ts loads DATABASE_URL and DIRECT_URL from apps/web/.env again (if the file
 * exists), and the guard compares the test URL with them.
 */
function prismaEnv(schema: string): NodeJS.ProcessEnv {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set("schema", schema);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DATABASE_URL;
  delete env.DIRECT_URL;
  return { ...env, DB_TARGET: "test", TEST_DATABASE_URL: url.toString() };
}

async function deployMigrations(schema: string, config?: string) {
  const args = ["migrate", "deploy", ...(config ? ["--config", config] : [])];
  // The CLI output can contain the host name. Do not print it, also not on failure.
  let exitCode = 0;
  try {
    await run("node_modules/.bin/prisma", args, { env: prismaEnv(schema), timeout: 170_000 });
  } catch (error) {
    exitCode = (error as { code?: number }).code ?? 1;
  }
  expect(exitCode, "prisma migrate deploy failed (output not shown)").toBe(0);
}

async function appliedMigrations(schema: string) {
  const rows = await db.$queryRawUnsafe<{ migration_name: string }[]>(
    `SELECT migration_name FROM "${schema}"."_prisma_migrations"
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
  );
  return rows.map((row) => row.migration_name);
}

async function deployBaseline(schema: string, directory: string, migrations: string[]) {
  const baseline = join(directory, "migrations");
  await mkdir(baseline);
  for (const migration of [...migrations, "migration_lock.toml"]) {
    await cp(join("prisma/migrations", migration), join(baseline, migration), { recursive: true });
  }
  const config = join(directory, "prisma.config.ts");
  // Keep the connection settings and use the old migrations for the test schema.
  await writeFile(
    config,
    `import config from ${JSON.stringify(resolve("prisma.config.ts"))};
export default {
  ...config,
  schema: ${JSON.stringify(resolve("prisma/schema.prisma"))},
  migrations: { path: ${JSON.stringify(baseline)} },
};`,
  );
  await deployMigrations(schema, config);
  expect(await appliedMigrations(schema)).toEqual(migrations);
}

describe("fresh migration", () => {
  it(
    "applies all migrations to an empty schema with prisma migrate deploy",
    { timeout: 180_000 },
    async () => {
      await assertTestDatabase();
      expect(MIGRATIONS.length).toBeGreaterThan(0);

      await db.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
      const before = await db.$queryRaw<{ count: bigint }[]>`
        SELECT count(*) AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${SCHEMA}`;
      expect(Number(before[0]!.count)).toBe(0);

      await deployMigrations(SCHEMA);
      expect(await appliedMigrations(SCHEMA)).toEqual(MIGRATIONS);
      const applied = await db.$queryRawUnsafe<AppliedMigration[]>(
        `SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished,
           rolled_back_at IS NOT NULL AS "rolledBack" FROM "${SCHEMA}"."_prisma_migrations"`,
      );
      expect(compareWithApplied(readMigrations("prisma/migrations"), applied)).toEqual({
        newMigrations: [],
        problems: [],
      });

      // Prisma reports the existing database-owned defaults as differences from dbgenerated().
      // Require the rest of the deployed schema to match the Prisma schema.
      const { stdout: drift } = await run(
        "node_modules/.bin/prisma",
        [
          "migrate",
          "diff",
          "--from-config-datasource",
          "--to-schema",
          "prisma/schema.prisma",
          "--script",
        ],
        { env: prismaEnv(SCHEMA), timeout: 30_000 },
      ).catch(() => {
        throw new Error("prisma migrate diff failed (output not shown)");
      });
      expect(
        drift
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("--")),
      ).toEqual([
        `ALTER TABLE "Feedback" ALTER COLUMN "status" SET DEFAULT 'NEW'::"FeedbackStatus";`,
        'ALTER TABLE "HerdrAgentProfile" ALTER COLUMN "revision" SET DEFAULT 1;',
        'ALTER TABLE "HerdrAssociation" ALTER COLUMN "automatic" SET DEFAULT false;',
        'ALTER TABLE "HerdrDevice" ALTER COLUMN "needsBaseline" SET DEFAULT true;',
        `ALTER TABLE "User" ALTER COLUMN "platformRole" SET DEFAULT 'USER'::"PlatformRole";`,
        'ALTER TABLE "UserPreferences" ALTER COLUMN "onboardingHidden" SET DEFAULT false,',
        'ALTER COLUMN "notifyAttention" SET DEFAULT true,',
        'ALTER COLUMN "notifyErrors" SET DEFAULT true,',
        'ALTER COLUMN "notifyFinished" SET DEFAULT false,',
        `ALTER COLUMN "appearance" SET DEFAULT 'SYSTEM'::text;`,
        'ALTER TABLE "WorkspaceMember" ALTER COLUMN "shareWorkStatus" SET DEFAULT false,',
        'ALTER COLUMN "shareOnlinePresence" SET DEFAULT false,',
        'ALTER COLUMN "shareWorkProject" SET DEFAULT false,',
        'ALTER COLUMN "shareLastActive" SET DEFAULT false;',
      ]);

      expect(
        await db.$queryRaw`
        SELECT column_default FROM information_schema.columns
        WHERE table_schema = ${SCHEMA} AND table_name = 'HerdrAgentProfile' AND column_name = 'revision'
      `,
      ).toEqual([{ column_default: "1" }]);
      expect(
        await db.$queryRaw`
        SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_schema = ${SCHEMA} AND table_name = 'HerdrAssociation' AND column_name = 'automatic'
      `,
      ).toEqual([{ column_default: "false", is_nullable: "NO" }]);
      const routines = await db.$queryRaw<{ name: string; config: string[] | null }[]>`
        SELECT proname AS name, proconfig AS config FROM pg_proc
        WHERE pronamespace = ${SCHEMA}::regnamespace
          AND (prosecdef OR proname = 'record_herdr_agent_identities')`;
      expect(routines.map(({ name }) => name)).toEqual(
        expect.arrayContaining(["guard_herdr_observation_ids", "record_herdr_agent_identities"]),
      );
      for (const { name, config } of routines) {
        expect(config, name).toContainEqual(
          expect.stringMatching(new RegExp(`^search_path=(pg_catalog, )?${SCHEMA}, pg_temp$`)),
        );
      }

      const tables = await db.$queryRaw<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = ${SCHEMA} ORDER BY table_name`;
      expect(tables.map((t) => t.table_name)).toEqual(
        [
          "Account",
          "BillingCustomer",
          "BillingSubscription",
          "Client",
          "CompletedTimerSession",
          "CompletedTimerSessionPullRequest",
          "ExternalReport",
          "Feedback",
          "GitHubAppPullRequestMerge",
          "GitHubAttachment",
          "GitHubConnectionFlow",
          "GitHubPause",
          "GitHubPullRequestMerge",
          "GitHubWebhookBinding",
          "GitHubWebhookDelivery",
          "Invoice",
          "InvoiceLine",
          "HerdrAgentIdentity",
          "HerdrAgentProfile",
          "HerdrAgentSession",
          "HerdrAgentState",
          "HerdrAlert",
          "HerdrAssociation",
          "HerdrCoverage",
          "HerdrDevice",
          "HerdrHistoryDay",
          "HerdrHistorySession",
          "HerdrObservationId",
          "HerdrSubmission",
          "InvoicePayment",
          "InvoicePaymentRecordId",
          "InvoicePaymentReversal",
          "OutboxEvent",
          "OutboxConsumerCompletion",
          "OutboxReplay",
          "PlanGrant",
          "PlatformAuditEvent",
          "ProcessedStripeEvent",
          "Project",
          "ProjectRate",
          "ProjectRepositoryLink",
          "ProjectGitHubRepository",
          "ProjectTerminalToken",
          "ProjectTimer",
          "ProjectTimerRequest",
          "ProjectTimerSegment",
          "RateLimit",
          "ReceivedReport",
          "ReportNotification",
          "Session",
          "Task",
          "TaskPullRequestLink",
          "TeamInvitation",
          "TeamProjectTimer",
          "TeamProjectTimerSegment",
          "TeamTaskAssignment",
          "AccountEmailVerification",
          "AuthEmailToken",
          "TimeEntry",
          "TimeEntryPriceSegment",
          "User",
          "UserPreferences",
          "Verification",
          "Workspace",
          "WorkspaceMember",
          "_prisma_migrations",
        ].sort(),
      );

      const webhook = await db.$queryRaw<{ count: bigint }[]>`
        SELECT count(*) AS count FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ${SCHEMA} AND p.proname = 'github_webhook_ingest'`;
      expect(webhook).toEqual([{ count: 0n }]);

      // The manual constraints (docs/database.md) exist in the new schema.
      const index = await db.$queryRaw<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes
        WHERE schemaname = ${SCHEMA} AND indexname = 'workspace_one_personal_per_owner'`;
      expect(index).toHaveLength(1);
      expect(index[0]!.indexdef).toMatch(/UNIQUE INDEX .* WHERE \(type = 'PERSONAL'/);

      const attachmentIndexes = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
        SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = ${SCHEMA} AND tablename = 'GitHubAttachment'
          AND indexdef LIKE '% WHERE %'`;
      expect(attachmentIndexes).toHaveLength(6);
      for (const parent of ["task", "session"]) {
        const scope = `"workspaceId", "projectId", "${parent}Id"`;
        const predicate = `("${parent}Id" IS NOT NULL)`;
        for (const [suffix, unique, columns, where] of [
          ["receipt", true, '"creationKey"', predicate],
          [
            "target",
            true,
            '"repositoryId", kind, "targetKey"',
            `(${predicate} AND ("removedAt" IS NULL))`,
          ],
          ["list", false, '"removedAt", "createdAt", id', predicate],
        ] as const) {
          const name = `GitHubAttachment_${parent}_${suffix}`;
          const definition = attachmentIndexes.find((row) => row.indexname === name)?.indexdef;
          expect(definition?.replaceAll('"', ""), name).toBe(
            `CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON ${SCHEMA}.GitHubAttachment USING btree (${scope}, ${columns}) WHERE ${where}`.replaceAll(
              '"',
              "",
            ),
          );
        }
      }

      const check = await db.$queryRaw<{ conname: string }[]>`
        SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = ${SCHEMA} AND c.conname = 'UserPreferences_currency_iso4217_check'`;
      expect(check).toHaveLength(1);
      expect(
        await db.$queryRaw`
        SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_schema = ${SCHEMA} AND table_name = 'UserPreferences' AND column_name = 'appearance'
      `,
      ).toEqual([{ column_default: "'SYSTEM'::text", is_nullable: "NO" }]);
      expect(
        await db.$queryRaw`
        SELECT c.convalidated FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = ${SCHEMA} AND c.conname = 'UserPreferences_appearance_check'
      `,
      ).toEqual([{ convalidated: true }]);

      const terminalConstraints = await db.$queryRaw<{ conname: string }[]>`
        SELECT c.conname FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = ${SCHEMA} AND t.relname IN ('ProjectTerminalToken', 'ProjectTimerRequest')
          AND c.contype IN ('c', 'f')
        ORDER BY c.conname`;
      expect(terminalConstraints.map(({ conname }) => conname)).toEqual([
        "ProjectTerminalToken_digest_check",
        "ProjectTerminalToken_expiry_check",
        "ProjectTerminalToken_purpose_control_check",
        "ProjectTerminalToken_userId_fkey",
        "ProjectTerminalToken_workspaceId_projectId_fkey",
        "ProjectTimerRequest_action_check",
        "ProjectTimerRequest_billable_check",
        "ProjectTimerRequest_git_context_check",
        "ProjectTimerRequest_member_scope_check",
        "ProjectTimerRequest_revision_check",
        "ProjectTimerRequest_terminal_control_check",
        "ProjectTimerRequest_workspaceId_fkey",
      ]);
      const terminalIndexes = await db.$queryRaw<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes WHERE schemaname = ${SCHEMA}
        AND indexname IN ('ProjectTerminalToken_scope_validity_idx', 'ProjectTimerRequest_scope_transition_idx')
        ORDER BY indexname`;
      expect(terminalIndexes.map(({ indexname }) => indexname)).toEqual([
        "ProjectTerminalToken_scope_validity_idx",
        "ProjectTimerRequest_scope_transition_idx",
      ]);

      const timeConstraints = await db.$queryRaw<{ conname: string }[]>`
        SELECT c.conname FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = ${SCHEMA} AND t.relname = 'TimeEntry' AND c.contype IN ('c', 'f')
        ORDER BY c.conname`;
      expect(timeConstraints.map(({ conname }) => conname)).toEqual([
        "TimeEntry_description_check",
        "TimeEntry_details_check",
        "TimeEntry_positive_interval_check",
        "TimeEntry_revision_check",
        "TimeEntry_session_fkey",
        "TimeEntry_task_fkey",
        "TimeEntry_whole_seconds_check",
        "TimeEntry_workspaceId_projectId_fkey",
      ]);

      const guards = await db.$queryRaw<
        {
          table_name: string;
          trigger_name: string;
          initially_deferred: boolean;
          function_volatility: string;
        }[]
      >`
        SELECT t.relname AS table_name, g.tgname AS trigger_name,
               g.tginitdeferred AS initially_deferred, p.provolatile::text AS function_volatility
        FROM pg_trigger g
        JOIN pg_class t ON t.oid = g.tgrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_proc p ON p.oid = g.tgfoid
        WHERE n.nspname = ${SCHEMA} AND NOT g.tgisinternal AND g.tgenabled = 'O'
          AND t.relname IN ('Invoice', 'InvoiceLine', 'Project', 'TimeEntry')
        ORDER BY t.relname, g.tgname`;
      expect(guards).toEqual([
        {
          table_name: "Invoice",
          trigger_name: "Invoice_state_guard",
          initially_deferred: false,
          function_volatility: "v",
        },
        {
          table_name: "InvoiceLine",
          trigger_name: "InvoiceLine_snapshot_guard",
          initially_deferred: false,
          function_volatility: "v",
        },
        {
          table_name: "Project",
          trigger_name: "Project_unfinished_timer_guard",
          initially_deferred: false,
          function_volatility: "v",
        },
        {
          table_name: "TimeEntry",
          trigger_name: "TimeEntry_price_coverage_guard",
          initially_deferred: true,
          function_volatility: "v",
        },
        {
          table_name: "TimeEntry",
          trigger_name: "TimeEntry_project_timer_guard",
          initially_deferred: false,
          function_volatility: "v",
        },
        {
          table_name: "TimeEntry",
          trigger_name: "TimeEntry_team_project_timer_guard",
          initially_deferred: false,
          function_volatility: "v",
        },
      ]);
    },
  );
});

function schemaClient(schema: string) {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  const options = url.searchParams.get("options") ?? "";
  url.searchParams.set("options", `${options} -c search_path=${schema}`.trim());
  return new PrismaClient({ adapter: new PrismaPg(poolConfig(url.toString()), { schema }) });
}

async function insertBaselineUser(client: PrismaClient, email: string, name: string) {
  const id = uuidv7();
  await client.$executeRaw`
    INSERT INTO "User" (id, name, email, "emailVerified", "updatedAt")
    VALUES (${id}::uuid, ${name}, ${email}, true, now())
  `;
  return { id };
}

async function seedBaselineAccount(client: PrismaClient, email: string, name: string) {
  const { id } = await insertBaselineUser(client, email, name);
  await client.account.create({
    data: {
      userId: id,
      accountId: id,
      providerId: "credential",
      password: await hashPassword(PASSWORD),
    },
  });
  await ensurePersonalWorkspace(id, client);
  await client.user.update({ where: { id }, data: { emailVerified: false }, select: { id: true } });
  return id;
}

it(
  "limits the platform role lock and builds the email index separately",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `platform_role_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-platform-role-upgrade-"));
    const client = schemaClient(schema);
    const migration = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const rolesMigration = "20261217160000_platform_roles_and_plans";
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.slice(0, MIGRATIONS.indexOf(rolesMigration)),
      );
      const user = await insertBaselineUser(client, "migration-plan@example.com", "Plan user");
      await migration.connect();
      const { rows } = await migration.query<{ name: string }>("SELECT current_database() AS name");
      assertConnectedToTestDatabase(rows[0]?.name ?? "");
      await migration.query(`SET search_path TO "${schema}"`);
      const sql = await readFile(
        join("prisma/migrations", rolesMigration, "migration.sql"),
        "utf8",
      );

      await client.$transaction(
        async (reader) => {
          await reader.$queryRaw`SELECT id FROM "User"`;
          await expect(migration.query(sql)).rejects.toMatchObject({ code: "55P03" });
          await migration.query("ROLLBACK");
        },
        { timeout: 15_000 },
      );

      await migration.query(sql);
      expect(
        await client.$queryRaw`SELECT to_regclass('"User_email_prefix_idx"')::text AS name`,
      ).toEqual([{ name: null }]);
      const indexMigration = await readFile(
        join("prisma/migrations", "20261217161000_platform_email_prefix_index", "migration.sql"),
        "utf8",
      );
      expect(indexMigration.trim()).toMatch(/^CREATE INDEX CONCURRENTLY [^;]+;$/);
      await migration.query(indexMigration);
      expect(
        await client.$queryRaw`
      SELECT indisvalid FROM pg_index
      WHERE indexrelid = to_regclass('"User_email_prefix_idx"')
    `,
      ).toEqual([{ indisvalid: true }]);
      expect(
        await client.user.findUnique({
          where: { id: user.id },
          select: { email: true, platformRole: true },
        }),
      ).toEqual({ email: "migration-plan@example.com", platformRole: "USER" });
    } finally {
      await migration.end();
      await client.$disconnect();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "adds feedback to a populated platform audit schema and preserves old events",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `feedback_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-feedback-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.slice(0, MIGRATIONS.indexOf("20261217162500_feedback")),
      );
      const user = await insertBaselineUser(
        client,
        "migration-feedback@example.test",
        "Feedback user",
      );
      const roleEvent = uuidv7();
      const grantEvent = uuidv7();
      const grant = uuidv7();
      await client.$executeRaw`
      INSERT INTO "PlatformAuditEvent" (id, "targetUserId", action, "previousRole", "newRole")
      VALUES (${roleEvent}::uuid, ${user.id}::uuid, 'ROLE_CHANGED', 'USER', 'ADMIN')
    `;
      await client.$executeRaw`
      INSERT INTO "PlatformAuditEvent" (id, "actorId", "targetUserId", action, "grantId")
      VALUES (${grantEvent}::uuid, ${user.id}::uuid, ${user.id}::uuid, 'PLAN_GRANTED', ${grant}::uuid)
    `;
      await deployMigrations(schema);

      expect(
        await client.platformAuditEvent.findUnique({ where: { id: roleEvent } }),
      ).toMatchObject({
        targetUserId: user.id,
        action: "ROLE_CHANGED",
        previousRole: "USER",
        newRole: "ADMIN",
        feedbackId: null,
      });
      expect(
        await client.platformAuditEvent.findUnique({ where: { id: grantEvent } }),
      ).toMatchObject({
        actorId: user.id,
        targetUserId: user.id,
        action: "PLAN_GRANTED",
        grantId: grant,
        feedbackId: null,
      });
      expect(
        await client.$queryRaw`
      SELECT conname, convalidated FROM pg_constraint
      WHERE conrelid = '"PlatformAuditEvent"'::regclass
        AND conname IN ('PlatformAuditEvent_metadata', 'PlatformAuditEvent_action_metadata')
    `,
      ).toEqual([{ conname: "PlatformAuditEvent_action_metadata", convalidated: true }]);
      const feedback = await client.feedback.create({
        data: { userId: user.id, category: "BUG", message: "UTF-8 fixture — café" },
      });
      const sql = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
      try {
        await sql.connect();
        await expect(
          sql.query(
            `INSERT INTO "${schema}"."PlatformAuditEvent" (id, "actorId", "targetUserId", action, "feedbackId")
           VALUES ($1, $2, $2, 'FEEDBACK_STATUS_CHANGED', $3)`,
            [uuidv7(), user.id, feedback.id],
          ),
        ).rejects.toMatchObject({
          code: "23514",
          constraint: "PlatformAuditEvent_action_metadata",
        });
      } finally {
        await sql.end();
      }

      await client.user.delete({ where: { id: user.id } });
      expect(await client.feedback.count()).toBe(0);
      expect(await client.platformAuditEvent.count()).toBe(2);
    } finally {
      await client.$disconnect();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "adds Stripe billing to a populated plan schema and preserves the admin grant",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `stripe_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-stripe-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.slice(0, MIGRATIONS.indexOf("20261218140000_stripe_plan_grant_source")),
      );
      const user = await insertBaselineUser(client, "migration-stripe@example.test", "Plan user");
      const grant = await client.planGrant.create({
        data: {
          userId: user.id,
          grantedBy: user.id,
          plan: "PRO",
          source: "ADMIN_GRANT",
          startsAt: new Date("2026-01-01T00:00:00Z"),
          reason: "Synthetic admin grant",
        },
      });

      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      expect(await client.planGrant.findUnique({ where: { id: grant.id } })).toEqual(grant);
      expect(await client.billingCustomer.count()).toBe(0);
      expect(await client.billingSubscription.count()).toBe(0);
      expect(await client.processedStripeEvent.count()).toBe(0);
      expect(
        await client.$queryRaw`SELECT enum_range(NULL::"PlanGrantSource")::text[] AS sources`,
      ).toEqual([{ sources: ["ADMIN_GRANT", "STRIPE"] }]);
    } finally {
      await client.$disconnect();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

describe("v0.0.7 migration upgrade", () => {
  it(
    "keeps the existing synthetic account, workspace, owner membership and preferences",
    { timeout: 360_000 },
    async () => {
      await assertTestDatabase();
      await db.$executeRawUnsafe(`CREATE SCHEMA "${UPGRADE_SCHEMA}"`);
      const directory = await mkdtemp(join(tmpdir(), "devws-migration-upgrade-"));
      const client = schemaClient(UPGRADE_SCHEMA);
      try {
        const [target] = await client.$queryRaw<
          { name: string }[]
        >`SELECT current_database() AS name`;
        assertConnectedToTestDatabase(target?.name ?? "");
        await deployBaseline(UPGRADE_SCHEMA, directory, BASELINE_MIGRATIONS);

        const email = "migration-owner@example.com";
        const auth = createAuth({ ...getAuthEnv(), SIGNUP_ALLOWED_EMAILS: email }, client);
        const userId = await seedBaselineAccount(client, email, "Migration Owner");
        await client.userPreferences.update({
          where: { userId },
          data: { currency: "GBP", timezone: "Europe/Sofia" },
          select: { userId: true },
        });
        const snapshot = () =>
          client.user.findUniqueOrThrow({
            where: { email },
            omit: { addressVersion: true, platformRole: true },
            include: {
              preferences: {
                omit: {
                  notifyAttention: true,
                  notifyErrors: true,
                  notifyFinished: true,
                  onboardingHidden: true,
                  appearance: true,
                },
              },
              memberships: { select: baselineMembership },
              ownedWorkspaces: true,
            },
          });
        const before = await snapshot();
        expect(before.ownedWorkspaces).toMatchObject([{ type: "PERSONAL" }]);
        expect(before.memberships).toMatchObject([
          { workspaceId: before.ownedWorkspaces[0]!.id, role: "OWNER" },
        ]);
        expect(before.preferences).toMatchObject({ currency: "GBP", timezone: "Europe/Sofia" });

        await deployMigrations(UPGRADE_SCHEMA);
        expect(await appliedMigrations(UPGRADE_SCHEMA)).toEqual(MIGRATIONS);
        expect(before.emailVerified).toBe(false);
        expect(await snapshot()).toEqual({ ...before, emailVerified: true });
        expect(
          await client.user.findUniqueOrThrow({
            where: { id: userId },
            select: { platformRole: true },
          }),
        ).toEqual({ platformRole: "USER" });
        expect(
          await client.userPreferences.findUniqueOrThrow({
            where: { userId },
            select: {
              notifyAttention: true,
              notifyErrors: true,
              notifyFinished: true,
              onboardingHidden: true,
              appearance: true,
            },
          }),
        ).toEqual({
          notifyAttention: true,
          notifyErrors: true,
          notifyFinished: false,
          onboardingHidden: false,
          appearance: "SYSTEM",
        });
        expect(await client.project.count()).toBe(0);
        expect(await client.projectRate.count()).toBe(0);

        const signIn = await authRequest("/sign-in/email", {
          auth,
          body: { email, password: PASSWORD },
        });
        expect(signIn.status).toBe(200);
        expect(sessionCookie(signIn)).toBeDefined();
        expect(await snapshot()).toEqual({ ...before, emailVerified: true });
      } finally {
        try {
          await client.$disconnect();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    },
  );
});

// The current Prisma client also writes the revision default on inserts.
// Use the previous column list to exercise the previous writer on both schemas.
async function insertPreviousSession(
  client: PrismaClient,
  workspaceId: string,
  projectId: string,
  startRequestKey: string,
  stoppedAt: Date,
) {
  const id = uuidv7();
  await client.$executeRaw`INSERT INTO "CompletedTimerSession" (id,"workspaceId","projectId","startRequestKey","stoppedAt")
 VALUES (${id}::uuid,${workspaceId}::uuid,${projectId}::uuid,${startRequestKey}::uuid,${stoppedAt})`;
  return { id, workspaceId, projectId, startRequestKey, stoppedAt };
}

describe.each(PROJECT_UPGRADES)("deployed $slice migration upgrade", (fixture) => {
  const {
    schema,
    migrations,
    preserveTasks,
    preserveTimeEntries,
    preserveTimers,
    preservePrices,
    preserveLinks,
    preserveTerminal,
    preserveControl,
  } = fixture;
  it("keeps the existing synthetic identity and project data", { timeout: 360_000 }, async () => {
    await assertTestDatabase();
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    const directory = await mkdtemp(join(tmpdir(), "devws-project-upgrade-"));
    const client = schemaClient(schema);
    const restrictedRole = `${schema}_restricted`;
    let restrictedRoleCreated = false;
    let runtimeRoleCreated = false;
    try {
      const [target] = await client.$queryRaw<
        { name: string }[]
      >`SELECT current_database() AS name`;
      assertConnectedToTestDatabase(target?.name ?? "");
      await deployBaseline(schema, directory, migrations);

      const email = "project-migration-owner@example.com";
      const auth = createAuth({ ...getAuthEnv(), SIGNUP_ALLOWED_EMAILS: email }, client);
      const credentials = { email, password: PASSWORD };
      await seedBaselineAccount(client, email, "Projects Migration Owner");
      const user = await client.user.findUniqueOrThrow({
        where: { email },
        omit: { addressVersion: true, platformRole: true },
        include: { ownedWorkspaces: true },
      });
      const workspaceId = user.ownedWorkspaces[0]!.id;
      await client.userPreferences.update({
        where: { userId: user.id },
        data: { currency: "GBP", timezone: "Europe/Sofia" },
        select: { userId: true },
      });
      const active = await client.project.create({
        data: { workspaceId, name: "Active fixture", creationKey: randomUUID(), revision: 2 },
        omit: { ...projectMarkColumns, clientId: true, budgetAmount: true, budgetCurrency: true },
      });
      const archived = await client.project.create({
        data: {
          workspaceId,
          name: "Archived fixture",
          creationKey: randomUUID(),
          revision: 3,
          archivedAt: new Date("2026-03-01T00:00:00Z"),
        },
        omit: { ...projectMarkColumns, clientId: true, budgetAmount: true, budgetCurrency: true },
      });
      for (const project of [active, archived]) {
        await client.projectRate.createMany({
          data: [
            {
              workspaceId,
              projectId: project.id,
              revision: 1,
              amount: "12.3456",
              currency: "EUR",
              effectiveAt: new Date("2026-01-01T00:00:00Z"),
            },
            {
              workspaceId,
              projectId: project.id,
              revision: 2,
              amount: "99.0000",
              currency: "USD",
              effectiveAt: new Date("2026-02-01T00:00:00Z"),
            },
          ],
        });
      }
      if (preserveTasks) {
        await client.task.createMany({
          data: [
            {
              workspaceId,
              projectId: active.id,
              creationKey: randomUUID(),
              title: "Active fixture task",
              description: "Keep both lines.\nKeep this text.",
              type: "BUG",
              priority: "HIGH",
              status: "IN_PROGRESS",
              revision: 1,
            },
            {
              workspaceId,
              projectId: archived.id,
              creationKey: randomUUID(),
              title: "Archived fixture task",
              type: "FEATURE",
              status: "DONE",
              revision: 2,
            },
          ],
        });
      }
      const readTasks = () =>
        client.task.findMany({
          where: { workspaceId },
          orderBy: { id: "asc" },
          omit: { completedAssignees: true, archivedAt: true },
        });
      const tasksBefore = preserveTasks ? await readTasks() : [];
      if (preserveTasks) expect(tasksBefore).toHaveLength(2);
      if (preserveTimeEntries) {
        await client.timeEntry.createMany({
          data: [
            {
              workspaceId,
              projectId: active.id,
              creationKey: randomUUID(),
              startsAt: new Date("2025-11-18T23:59:30Z"),
              endsAt: new Date("2025-11-19T00:01:00Z"),
              revision: 3,
            },
            {
              workspaceId,
              projectId: archived.id,
              creationKey: randomUUID(),
              startsAt: new Date("2025-11-22T09:00:00Z"),
              endsAt: new Date("2025-11-22T11:30:45Z"),
            },
          ],
        });
      }
      const readTimeEntries = () =>
        client.timeEntry.findMany({
          where: { workspaceId },
          orderBy: { id: "asc" },
          select: {
            id: true,
            workspaceId: true,
            projectId: true,
            creationKey: true,
            startsAt: true,
            endsAt: true,
            revision: true,
            createdAt: true,
            updatedAt: true,
          },
        });
      const readTimers = () =>
        Promise.all([
          client.projectTimer.findMany({
            where: { workspaceId },
            omit: { taskId: true, description: true },
            include: { segments: true },
          }),
          client.projectTimerRequest.findMany({
            where: { workspaceId },
            orderBy: [{ inputRevision: "asc" }, { requestKey: "asc" }],
            select: {
              workspaceId: true,
              requestKey: true,
              inputRevision: true,
              action: true,
              projectId: true,
            },
          }),
        ]);
      if (preserveTimers) {
        const startsAt = new Date("2025-11-25T01:00:00Z");
        const endsAt = new Date("2025-11-25T01:01:00Z");
        await client.projectTimer.create({
          select: { workspaceId: true },
          data: {
            workspaceId,
            projectId: active.id,
            revision: 2,
            lastTransitionAt: endsAt,
            segments: { create: { startsAt, endsAt } },
          },
        });
        // Use the previous receipt columns so the fixture runs before the additive migration.
        await client.$executeRawUnsafe(
          `INSERT INTO "${schema}"."ProjectTimerRequest"
            ("workspaceId", "requestKey", "inputRevision", "action", "projectId")
           VALUES ($1::uuid, $2::uuid, 0, 'start', $3::uuid)`,
          workspaceId,
          randomUUID(),
          active.id,
        );
      }
      const readBilling = () =>
        client.timeEntry.findMany({
          where: { workspaceId },
          orderBy: { id: "asc" },
          select: {
            id: true,
            workspaceId: true,
            projectId: true,
            startsAt: true,
            endsAt: true,
            billable: true,
            priceSegments: true,
          },
        });
      if (preservePrices) {
        const saved = await client.timeEntry.findFirstOrThrow({
          where: { workspaceId, projectId: active.id },
          select: { id: true, startsAt: true, endsAt: true },
        });
        await client.$transaction(async (transaction) => {
          await transaction.timeEntry.update({
            where: { id: saved.id },
            data: { billable: true },
            select: { id: true },
          });
          await transaction.timeEntryPriceSegment.create({
            data: {
              workspaceId,
              entryId: saved.id,
              startsAt: saved.startsAt,
              endsAt: saved.endsAt,
              currency: "EUR",
              rateAmount: "12.3456",
              rateRevision: 1,
            },
          });
        });
      }
      const timeEntriesBefore = preserveTimeEntries ? await readTimeEntries() : [];
      if (preserveTimeEntries) expect(timeEntriesBefore).toHaveLength(2);
      const billingBefore = preservePrices ? await readBilling() : null;
      const readLinks = () =>
        Promise.all([
          client.projectRepositoryLink.findMany({ where: { workspaceId, projectId: active.id } }),
          client.taskPullRequestLink.findMany({ where: { workspaceId, projectId: archived.id } }),
        ]);
      if (preserveLinks) {
        await client.projectRepositoryLink.create({
          data: {
            workspaceId,
            projectId: active.id,
            creationKey: randomUUID(),
            creationFingerprint: "a".repeat(64),
            url: "https://github.com/devws/synthetic",
          },
        });
        const task = await client.task.findFirstOrThrow({
          where: { workspaceId, projectId: archived.id },
          select: { id: true },
        });
        await client.taskPullRequestLink.create({
          data: {
            workspaceId,
            projectId: archived.id,
            taskId: task.id,
            creationKey: randomUUID(),
            creationFingerprint: "b".repeat(64),
            url: "https://github.com/devws/synthetic/pull/42",
          },
        });
      }
      const legacyTokenId = randomUUID();
      const legacyDigest = randomBytes(32);
      const legacyStartKey = randomUUID();
      const seedLegacyToken = (id: string) =>
        client.$executeRawUnsafe(
          `INSERT INTO "${schema}"."ProjectTerminalToken"
          ("id", "workspaceId", "projectId", "userId", "digest", "createdAt", "expiresAt")
          VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-01-01'::timestamptz, '2026-01-31'::timestamptz)`,
          id,
          workspaceId,
          active.id,
          user.id,
          legacyDigest,
        );
      if (preserveTerminal) {
        await seedLegacyToken(legacyTokenId);
        if (preserveControl) {
          await client.$executeRawUnsafe(
            `UPDATE "${schema}"."ProjectTerminalToken" SET "control" = true WHERE "id" = $1::uuid`,
            legacyTokenId,
          );
        }
        await client.$executeRawUnsafe(
          `UPDATE "${schema}"."ProjectTimerRequest"
            SET "requestKey" = $2::uuid, "gitCheckoutState" = 'named', "gitBranch" = 'legacy/branch'
            WHERE "workspaceId" = $1::uuid AND "action" = 'start'`,
          workspaceId,
          legacyStartKey,
        );
      }
      const connection =
        "preserveGitHubConnection" in fixture
          ? await client.projectGitHubRepository.create({
              select: pilotColumns,
              data: {
                workspaceId,
                projectId: active.id,
                revision: 1,
                binding: "a".repeat(64),
                repositoryId: "44",
                name: "Synthetic/Repo",
                url: "https://github.com/Synthetic/Repo",
                verifiedAt: new Date("2026-12-01T12:00:00Z"),
              },
            })
          : null;
      const sessionLink =
        "preserveCompletedSessions" in fixture
          ? await client.completedTimerSessionPullRequest.create({
              omit: { connectionId: true, accountId: true },
              data: {
                workspaceId,
                projectId: active.id,
                repositoryId: "44",
                repositoryName: "Synthetic/Repo",
                number: 7n,
                connectionRevision: 1,
                creationKey: randomUUID(),
                sessionId: (
                  await insertPreviousSession(
                    client,
                    workspaceId,
                    active.id,
                    legacyStartKey,
                    new Date("2026-12-01T12:00:00Z"),
                  )
                ).id,
              },
            })
          : null;
      const legacyWebStart = randomUUID();
      const legacyMixedStart = randomUUID();
      if (sessionLink) {
        // A terminal start followed by a web stop, then a web start followed by a terminal
        // stop, then a timer with two web transitions. Only the last session qualifies.
        await client.$executeRawUnsafe(
          `INSERT INTO "${schema}"."ProjectTimerRequest"
            ("workspaceId", "requestKey", "inputRevision", action, "projectId", "terminalProjectId", billable)
           VALUES ($1::uuid, gen_random_uuid(), 1, 'stop', NULL, NULL, false),
                  ($1::uuid, $3::uuid, 2, 'start', $2::uuid, NULL, NULL),
                  ($1::uuid, gen_random_uuid(), 3, 'stop', NULL, $2::uuid, false),
                  ($1::uuid, $4::uuid, 4, 'start', $2::uuid, NULL, NULL),
                  ($1::uuid, gen_random_uuid(), 5, 'stop', NULL, NULL, false)`,
          workspaceId,
          active.id,
          legacyMixedStart,
          legacyWebStart,
        );
        for (const key of [legacyMixedStart, legacyWebStart]) {
          await insertPreviousSession(
            client,
            workspaceId,
            active.id,
            key,
            new Date("2026-12-01T12:01:00Z"),
          );
        }
      }
      const timersBefore = preserveTimers ? await readTimers() : null;
      const linksBefore = preserveLinks ? await readLinks() : [];
      const snapshot = () =>
        client.user.findUniqueOrThrow({
          where: { email },
          omit: { addressVersion: true, platformRole: true },
          include: {
            accounts: { orderBy: { id: "asc" } },
            memberships: { orderBy: { workspaceId: "asc" }, select: baselineMembership },
            preferences: {
              omit: {
                notifyAttention: true,
                notifyErrors: true,
                notifyFinished: true,
                onboardingHidden: true,
                appearance: true,
              },
            },
            ownedWorkspaces: {
              orderBy: { id: "asc" },
              include: {
                projects: {
                  orderBy: { id: "asc" },
                  omit: {
                    ...projectMarkColumns,
                    clientId: true,
                    budgetAmount: true,
                    budgetCurrency: true,
                  },
                  include: { rates: { orderBy: { revision: "asc" } } },
                },
              },
            },
          },
        });
      const before = await snapshot();
      expect(before.accounts).toHaveLength(1);
      expect(before.ownedWorkspaces).toMatchObject([{ id: workspaceId, type: "PERSONAL" }]);
      expect(before.memberships).toMatchObject([{ workspaceId, role: "OWNER" }]);
      expect(before.preferences).toMatchObject({ currency: "GBP", timezone: "Europe/Sofia" });
      expect(before.ownedWorkspaces[0]!.projects).toHaveLength(2);
      for (const project of before.ownedWorkspaces[0]!.projects)
        expect(project.rates).toHaveLength(2);

      const preserveMergeFact = "preserveMergeFact" in fixture;
      const projectClientsUpgrade = fixture.slice === "Project clients";
      const legacyMergeTime = new Date("2026-02-01T10:00:00Z");
      const legacyReceiptTime = new Date("2026-02-01T10:01:00Z");
      if (preserveMergeFact || projectClientsUpgrade) {
        await client.$executeRawUnsafe(`CREATE ROLE "${restrictedRole}"`);
        restrictedRoleCreated = true;
        await client.$executeRawUnsafe(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" GRANT SELECT ON TABLES TO "${restrictedRole}"`,
        );
      }
      if (preserveMergeFact) {
        await client.$executeRawUnsafe(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" GRANT EXECUTE ON FUNCTIONS TO "${restrictedRole}"`,
        );
        await client.$executeRawUnsafe(
          `INSERT INTO "${schema}"."GitHubPullRequestMerge"
            ("workspaceId", "projectId", "repositoryId", "number", "mergedAt", "receivedAt")
            VALUES ($1::uuid, $2::uuid, '44', 42, $3::timestamptz, $4::timestamptz)`,
          workspaceId,
          active.id,
          legacyMergeTime,
          legacyReceiptTime,
        );
      }
      if (projectClientsUpgrade) {
        const [runtime] = await client.$queryRaw<{ missing: boolean }[]>`
          SELECT to_regrole('devws_app_runtime') IS NULL AS missing
        `;
        if (runtime?.missing) {
          await client.$executeRaw`CREATE ROLE devws_app_runtime`;
          runtimeRoleCreated = true;
        }
        await client.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${schema}" TO "${restrictedRole}"`);
        await client.$executeRawUnsafe(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}" GRANT UPDATE ON TABLES TO devws_app_runtime`,
        );
        const sql = await readFile(
          join("prisma/migrations", PROJECT_CLIENTS_MIGRATION, "migration.sql"),
          "utf8",
        );
        const migration = new pg.Client({
          ...poolConfig(process.env.TEST_DATABASE_URL!),
          query_timeout: 12_000,
        });
        try {
          await migration.connect();
          const { rows } = await migration.query<{ name: string }>(
            "SELECT current_database() AS name",
          );
          assertConnectedToTestDatabase(rows[0]?.name ?? "");
          await migration.query(`SET search_path TO "${schema}"`);
          await migration.query("SET statement_timeout = '10s'");
          await client.$transaction(
            async (reader) => {
              await reader.$queryRawUnsafe(`SELECT "id" FROM "${schema}"."Project" WHERE false`);
              await expect(migration.query(sql)).rejects.toMatchObject({ code: "55P03" });
            },
            { timeout: 15_000 },
          );
        } finally {
          await migration.end();
        }
        expect(
          await client.$queryRaw`
          SELECT to_regclass(${`"${schema}"."Client"`})::text AS "clientTable",
            EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = ${schema} AND table_name = 'Project' AND column_name = 'clientId'
            ) AS "clientColumn"
        `,
        ).toEqual([{ clientTable: null, clientColumn: false }]);
      }
      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      if (projectClientsUpgrade) {
        const clientTable = `"${schema}"."Client"`;
        expect(
          await client.$queryRaw`
          SELECT has_any_column_privilege(${restrictedRole}, ${clientTable}, 'SELECT') AS read,
            has_table_privilege('devws_app_runtime', ${clientTable}, 'SELECT') AS "runtimeRead",
            has_table_privilege('devws_app_runtime', ${clientTable}, 'INSERT') AS "runtimeInsert",
            has_table_privilege('devws_app_runtime', ${clientTable}, 'UPDATE') AS "runtimeUpdate"
        `,
        ).toEqual([{ read: false, runtimeRead: true, runtimeInsert: true, runtimeUpdate: false }]);
        expect(
          await client.$queryRaw`
          SELECT attname::text AS name
          FROM pg_attribute
          WHERE attrelid = ${clientTable}::regclass AND attnum > 0 AND NOT attisdropped
            AND has_column_privilege('devws_app_runtime', attrelid, attnum, 'UPDATE')
          ORDER BY name
        `,
        ).toEqual([{ name: "name" }, { name: "updatedAt" }]);
        const preferencesTable = `"${schema}"."UserPreferences"`;
        expect(
          await client.$queryRaw`
          SELECT attname::text AS name
          FROM pg_attribute
          WHERE attrelid = ${preferencesTable}::regclass AND attnum > 0 AND NOT attisdropped
            AND has_column_privilege('devws_app_runtime', attrelid, attnum, 'UPDATE')
          ORDER BY name
        `,
        ).toEqual([
          { name: "appearance" },
          { name: "currency" },
          { name: "notifyAttention" },
          { name: "notifyErrors" },
          { name: "notifyFinished" },
          { name: "onboardingHidden" },
          { name: "timezone" },
          { name: "updatedAt" },
        ]);
      }
      if (projectClientsUpgrade) {
        const verificationTable = `"${schema}"."Verification"`;
        expect(
          await client.$queryRaw`
          SELECT op, has_table_privilege('devws_app_runtime', ${verificationTable}, op) AS allowed
          FROM unnest(ARRAY['SELECT', 'INSERT', 'DELETE', 'UPDATE', 'TRUNCATE']) AS op
        `,
        ).toEqual([
          { op: "SELECT", allowed: true },
          { op: "INSERT", allowed: true },
          { op: "DELETE", allowed: true },
          { op: "UPDATE", allowed: false },
          { op: "TRUNCATE", allowed: false },
        ]);
      }
      if (preserveMergeFact) {
        const access = await client.$queryRaw<
          { functions: bigint; tables: bigint; allowedFunctions: bigint; allowedTables: bigint }[]
        >`
          SELECT count(*) FILTER (WHERE kind = 'function') AS functions,
            count(*) FILTER (WHERE kind = 'table') AS tables,
            count(*) FILTER (WHERE kind = 'function' AND allowed) AS "allowedFunctions",
            count(*) FILTER (WHERE kind = 'table' AND allowed) AS "allowedTables"
          FROM (
            SELECT 'function' AS kind, has_function_privilege(${restrictedRole}, p.oid, 'EXECUTE') AS allowed
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = ${schema} AND p.proname LIKE 'merge_outbox_%'
            UNION ALL
            SELECT 'table', has_table_privilege(${restrictedRole}, c.oid, 'SELECT')
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ${schema} AND c.relname IN ('OutboxEvent', 'OutboxConsumerCompletion', 'OutboxReplay')
          ) access
        `;
        expect(access).toEqual([
          { functions: 6n, tables: 3n, allowedFunctions: 0n, allowedTables: 0n },
        ]);
      }
      expect(await snapshot()).toEqual({ ...before, emailVerified: true });
      expect(
        await client.project.findMany({
          where: { workspaceId },
          select: {
            ...projectMarkColumns,
            clientId: true,
            budgetAmount: true,
            budgetCurrency: true,
          },
        }),
      ).toEqual([
        { color: null, icon: null, clientId: null, budgetAmount: null, budgetCurrency: null },
        { color: null, icon: null, clientId: null, budgetAmount: null, budgetCurrency: null },
      ]);
      expect(await readTasks()).toEqual(tasksBefore);
      expect(await client.task.count({ where: { workspaceId, archivedAt: { not: null } } })).toBe(
        0,
      );

      expect(await readTimeEntries()).toEqual(timeEntriesBefore);
      if (timersBefore) expect(await readTimers()).toEqual(timersBefore);
      if (connection) {
        expect(await client.projectGitHubRepository.findMany({ select: pilotColumns })).toEqual([
          connection,
        ]);
        expect(await client.projectGitHubRepository.findFirstOrThrow()).toMatchObject({
          appId: null,
          connectedBy: null,
          githubLogin: null,
          sharingConfirmedAt: null,
        });
        expect(await client.completedTimerSession.count()).toBe(sessionLink ? 3 : 0);
        expect(
          await client.$queryRawUnsafe(
            `SELECT "startRequestKey" FROM "${schema}"."CompletedTimerSession"
             WHERE "webStartedAndStopped"`,
          ),
        ).toEqual(sessionLink ? [{ startRequestKey: legacyWebStart }] : []);
        expect(await client.completedTimerSessionPullRequest.findMany()).toEqual(
          sessionLink ? [{ ...sessionLink, connectionId: null, accountId: null }] : [],
        );
        expect(await client.gitHubWebhookDelivery.count()).toBe(0);
        expect(await client.gitHubPullRequestMerge.findMany()).toEqual(
          preserveMergeFact
            ? [
                {
                  workspaceId,
                  projectId: active.id,
                  repositoryId: "44",
                  number: 42n,
                  mergedAt: legacyMergeTime,
                  receivedAt: legacyReceiptTime,
                  readyAt: legacyReceiptTime,
                },
              ]
            : [],
        );
        expect(await client.outboxEvent.count()).toBe(0);
      }
      if (billingBefore) expect(await readBilling()).toEqual(billingBefore);
      if (preserveLinks) expect(await readLinks()).toEqual(linksBefore);
      if (preserveTerminal) {
        const token = (id: string) =>
          client.projectTerminalToken.findUniqueOrThrow({ where: { id } });
        expect(await token(legacyTokenId)).toMatchObject({
          digest: Uint8Array.from(legacyDigest),
          workspaceId,
          projectId: active.id,
          control: preserveControl === true,
          purpose: "TIMER",
        });
        const oldIssuedId = randomUUID();
        await seedLegacyToken(oldIssuedId);
        expect(await token(oldIssuedId)).toMatchObject({ control: false, purpose: "TIMER" });
        await expect(
          client.projectTerminalToken.update({
            where: { id: oldIssuedId },
            data: { control: true, purpose: "TASK_READ" },
          }),
        ).rejects.toThrow();

        const priorStart = () =>
          client.projectTimerRequest.findUniqueOrThrow({
            where: { workspaceId_requestKey: { workspaceId, requestKey: legacyStartKey } },
          });
        expect(await priorStart()).toMatchObject({
          gitCheckoutState: "named",
          gitBranch: "legacy/branch",
          terminalProjectId: null,
        });
        const controlStopKey = randomUUID();
        const controlStop = {
          workspaceId,
          requestKey: controlStopKey,
          inputRevision: 2,
          terminalProjectId: active.id,
          action: "stop",
        };
        await expect(
          client.projectTimerRequest.create({ data: { ...controlStop, billable: true } }),
        ).rejects.toThrow();
        await expect(client.projectTimerRequest.create({ data: controlStop })).rejects.toThrow();
        await client.projectTimerRequest.create({ data: { ...controlStop, billable: false } });

        // Use the previous build's column set when reads and writes cross this migration.
        const oldReceipt = await client.$queryRawUnsafe(
          `SELECT "action", "billable" FROM "${schema}"."ProjectTimerRequest"
            WHERE "workspaceId" = $1::uuid AND "requestKey" = $2::uuid`,
          workspaceId,
          controlStopKey,
        );
        expect(oldReceipt).toEqual([{ action: "stop", billable: false }]);
        const browserKey = randomUUID();
        await client.$executeRawUnsafe(
          `INSERT INTO "${schema}"."ProjectTimerRequest" ("workspaceId", "requestKey", "inputRevision", "action")
            VALUES ($1::uuid, $2::uuid, 3, 'resume')`,
          workspaceId,
          browserKey,
        );
        expect(
          (
            await client.projectTimerRequest.findUniqueOrThrow({
              where: { workspaceId_requestKey: { workspaceId, requestKey: browserKey } },
            })
          ).terminalProjectId,
        ).toBeNull();
        expect((await priorStart()).gitBranch).toBe("legacy/branch");
      }
      if (preserveLinks && !preserveTerminal) {
        expect(await client.projectTerminalToken.count()).toBe(0);
        expect(
          await client.projectTimerRequest.findMany({
            where: { workspaceId },
            select: { gitCheckoutState: true, gitBranch: true },
          }),
        ).toEqual([{ gitCheckoutState: null, gitBranch: null }]);

        const requestKey = randomUUID();
        await client.projectTimerRequest.create({
          data: {
            workspaceId,
            requestKey,
            action: "start",
            inputRevision: 1,
            projectId: active.id,
            gitCheckoutState: "named",
            gitBranch: "upgrade/safe",
          },
        });
        const invalidReceipt = (gitCheckoutState: string, gitBranch: string | null) =>
          client.projectTimerRequest.create({
            data: {
              workspaceId,
              requestKey: randomUUID(),
              action: "start",
              inputRevision: 0,
              projectId: active.id,
              gitCheckoutState,
              gitBranch,
            },
          });
        await expect(invalidReceipt("named", null)).rejects.toThrow();
        await expect(invalidReceipt("detached", "unwanted")).rejects.toThrow();
        await expect(invalidReceipt("unknown", null)).rejects.toThrow();

        // The previous writer reads and inserts only its own receipt columns.
        const oldRead = await client.$queryRawUnsafe<{ action: string; projectId: string }[]>(
          `SELECT "action", "projectId" FROM "${schema}"."ProjectTimerRequest"
           WHERE "workspaceId" = $1::uuid AND "requestKey" = $2::uuid`,
          workspaceId,
          requestKey,
        );
        expect(oldRead).toEqual([{ action: "start", projectId: active.id }]);
        const oldStopKey = randomUUID();
        await client.$transaction(async (legacy) => {
          const segments = await legacy.$queryRawUnsafe<{ startsAt: Date; endsAt: Date }[]>(
            `SELECT "startsAt", "endsAt" FROM "${schema}"."ProjectTimerSegment"
             WHERE "workspaceId" = $1::uuid`,
            workspaceId,
          );
          expect(segments).toHaveLength(1);
          await legacy.$executeRawUnsafe(
            `DELETE FROM "${schema}"."ProjectTimerSegment" WHERE "workspaceId" = $1::uuid`,
            workspaceId,
          );
          await legacy.$executeRawUnsafe(
            `UPDATE "${schema}"."ProjectTimer"
             SET "projectId" = NULL, "runningSince" = NULL, "lastTransitionAt" = NULL,
                 "revision" = "revision" + 1
             WHERE "workspaceId" = $1::uuid`,
            workspaceId,
          );
          await legacy.$executeRawUnsafe(
            `INSERT INTO "${schema}"."ProjectTimerRequest"
              ("workspaceId", "requestKey", "inputRevision", "action", "billable")
             VALUES ($1::uuid, $2::uuid, 2, 'stop', false)`,
            workspaceId,
            oldStopKey,
          );
          await legacy.$executeRawUnsafe(
            `INSERT INTO "${schema}"."TimeEntry"
              ("id", "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", "updatedAt", "billable")
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, now(), false)`,
            randomUUID(),
            workspaceId,
            active.id,
            randomUUID(),
            segments[0]!.startsAt,
            segments[0]!.endsAt,
          );
        });
        const readContext = (key: string) =>
          client.projectTimerRequest.findUniqueOrThrow({
            where: { workspaceId_requestKey: { workspaceId, requestKey: key } },
            select: { gitCheckoutState: true, gitBranch: true },
          });
        expect(await readContext(requestKey)).toEqual({
          gitCheckoutState: "named",
          gitBranch: "upgrade/safe",
        });
        expect(await readContext(oldStopKey)).toEqual({ gitCheckoutState: null, gitBranch: null });
        expect(await client.timeEntry.count({ where: { workspaceId } })).toBe(3);
      }
      if (timersBefore && !preservePrices) {
        expect(await client.timeEntry.count({ where: { workspaceId, billable: null } })).toBe(2);
        expect(await client.timeEntryPriceSegment.count()).toBe(0);
        const saved = timeEntriesBefore.find((entry) => entry.projectId === active.id)!;
        // An old writer changes only bounds, revision and update time.
        const oldCorrection = (end: Date) =>
          client.$executeRawUnsafe(
            `UPDATE "${schema}"."TimeEntry"
           SET "endsAt" = $1, "revision" = "revision" + 1, "updatedAt" = now()
           WHERE "workspaceId" = $2::uuid AND "id" = $3::uuid`,
            end,
            workspaceId,
            saved.id,
          );
        const newEnd = new Date(saved.endsAt.getTime() + 1000);
        expect(await oldCorrection(newEnd)).toBe(1);
        await client.$transaction(async (transaction) => {
          await transaction.timeEntry.update({ where: { id: saved.id }, data: { billable: true } });
          await transaction.timeEntryPriceSegment.create({
            data: { workspaceId, entryId: saved.id, startsAt: saved.startsAt, endsAt: newEnd },
          });
        });
        // Also protect a snapshot when the current classification is Non-billable.
        for (const billable of [true, false]) {
          await client.timeEntry.update({ where: { id: saved.id }, data: { billable } });
          const state = await client.timeEntry.findUniqueOrThrow({
            where: { id: saved.id },
            include: { priceSegments: true },
          });
          await expect(oldCorrection(saved.endsAt)).rejects.toThrow(
            "Saved prices must cover the time entry.",
          );
          expect(
            await client.timeEntry.findUniqueOrThrow({
              where: { id: saved.id },
              include: { priceSegments: true },
            }),
          ).toEqual(state);
          expect(await readTimers()).toEqual(timersBefore);
        }
      }

      if ("githubRepositoryUpgrade" in fixture) {
        expect(await client.projectGitHubRepository.count()).toBe(0);
        const connection = {
          workspaceId,
          projectId: active.id,
          revision: 1,
          binding: "a".repeat(64),
          repositoryId: "44",
          name: "Synthetic/Repo",
          url: "https://github.com/Synthetic/Repo",
          verifiedAt: new Date("2026-12-01T12:00:00Z"),
        };
        await client.projectGitHubRepository.create({ data: connection });
        await expect(
          client.projectGitHubRepository.update({
            where: { workspaceId_projectId: { workspaceId, projectId: active.id } },
            data: { url: null },
          }),
        ).rejects.toThrow();
        await expect(
          client.projectGitHubRepository.create({
            data: { ...connection, projectId: archived.id },
          }),
        ).rejects.toThrow();
        const saved = await client.projectGitHubRepository.findMany();
        await client.$executeRawUnsafe(
          `UPDATE "${schema}"."Project" SET name = $1 WHERE id = $2::uuid AND "workspaceId" = $3::uuid`,
          "Edited by previous writer",
          active.id,
          workspaceId,
        );
        expect(await client.projectGitHubRepository.findMany()).toEqual(saved);
        await client.$executeRawUnsafe(
          `UPDATE "${schema}"."Project" SET name = $1 WHERE id = $2::uuid AND "workspaceId" = $3::uuid`,
          active.name,
          active.id,
          workspaceId,
        );
      }
      const signIn = await authRequest("/sign-in/email", { auth, body: credentials });
      expect(signIn.status).toBe(200);
      expect(sessionCookie(signIn)).toBeDefined();
      expect(await snapshot()).toEqual({ ...before, emailVerified: true });
      expect(await readTasks()).toEqual(tasksBefore);
      if ((!preserveTimers || preservePrices) && !preserveLinks)
        expect(await readTimeEntries()).toEqual(timeEntriesBefore);
      if (billingBefore && !preserveLinks) expect(await readBilling()).toEqual(billingBefore);
    } finally {
      try {
        try {
          if (restrictedRoleCreated || runtimeRoleCreated) {
            await assertTestDatabase();
          }
          if (restrictedRoleCreated) {
            await client.$executeRawUnsafe(`DROP OWNED BY "${restrictedRole}"`);
            await client.$executeRawUnsafe(`DROP ROLE "${restrictedRole}"`);
          }
          if (runtimeRoleCreated) {
            await client.$executeRaw`DROP OWNED BY devws_app_runtime`;
            await client.$executeRaw`DROP ROLE devws_app_runtime`;
          }
        } finally {
          await client.$disconnect();
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
});

describe("timer migration lock order", () => {
  it.each(TIMER_LOCK_MIGRATIONS)(
    "allows an in-flight legacy writer to finish while $migration waits for its lock",
    { timeout: 240_000 },
    async ({ migration: targetMigration, ownershipTransfer, schema }) => {
      await assertTestDatabase();
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      const directory = await mkdtemp(join(tmpdir(), "devws-earnings-migration-"));
      const timer = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
      let migration: Promise<unknown> | undefined;
      try {
        await deployBaseline(
          schema,
          directory,
          MIGRATIONS.filter((migration) => migration < targetMigration),
        );
        await timer.connect();
        const { rows } = await timer.query<{ name: string }>("SELECT current_database() AS name");
        assertConnectedToTestDatabase(rows[0]?.name ?? "");
        await timer.query("BEGIN");
        await timer.query(`SELECT "id" FROM "${schema}"."Workspace" WHERE false FOR NO KEY UPDATE`);
        if (ownershipTransfer) {
          // A legacy transfer updates the membership roles before it updates the workspace owner.
          await timer.query(`LOCK TABLE "${schema}"."WorkspaceMember" IN ROW EXCLUSIVE MODE`);
        } else {
          // A legacy stop reads its receipt before the first TimeEntry write.
          await timer.query(
            `SELECT "requestKey" FROM "${schema}"."ProjectTimerRequest" WHERE false`,
          );
          await timer.query(`SELECT "id" FROM "${schema}"."Project" WHERE false FOR SHARE`);
        }

        migration = deployMigrations(schema).then(
          () => null,
          (error: unknown) => error,
        );
        const blockedTable = ownershipTransfer ? "WorkspaceMember" : "ProjectTimerRequest";
        const legacyWriteTable = ownershipTransfer ? "Workspace" : "TimeEntry";
        const blockedMode = ownershipTransfer ? "ShareRowExclusiveLock" : "AccessExclusiveLock";
        const legacyWriteWasLocked = await vi.waitFor(
          async () => {
            const locks = await db.$queryRaw<{ relation: string; granted: boolean }[]>`
          SELECT c.relname AS relation, l.granted
          FROM pg_locks l
          JOIN pg_class c ON c.oid = l.relation
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${schema}
            AND ((c.relname = ${blockedTable} AND l.mode = ${blockedMode})
              OR (c.relname = ${legacyWriteTable}
                AND l.mode IN ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')))
        `;
            expect(locks).toContainEqual({ relation: blockedTable, granted: false });
            return locks.some((lock) => lock.relation === legacyWriteTable && lock.granted);
          },
          { timeout: 30_000, interval: 50 },
        );

        let timerErrorCode: string | null = null;
        try {
          await timer.query(`LOCK TABLE "${schema}"."${legacyWriteTable}" IN ROW EXCLUSIVE MODE`);
          if (!ownershipTransfer) {
            await timer.query(`LOCK TABLE "${schema}"."ProjectTimerRequest" IN ROW EXCLUSIVE MODE`);
          }
          await timer.query("COMMIT");
        } catch (error) {
          timerErrorCode = (error as { code?: string }).code ?? "unknown";
          await timer.query("ROLLBACK");
        }
        const migrationError = await migration;
        expect({
          legacyWriteWasLocked,
          timerErrorCode,
          migrationFailed: migrationError !== null,
        }).toEqual({ legacyWriteWasLocked: false, timerErrorCode: null, migrationFailed: false });
        expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      } finally {
        try {
          await timer.end();
          await migration;
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    },
  );
});

it(
  "backfills Herdr observation IDs in batches while intake continues and checks receipt sources on retry",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const prepare = "20261219114000_herdr_pending_observation_ids";
    const expand = "20261219120000_herdr_observation_ids";
    const backfill = "20261219121000_backfill_herdr_observation_ids";
    const schema = `observation_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-observation-upgrade-"));
    const connection = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const worker = new pg.Client({
      ...poolConfig(process.env.TEST_DATABASE_URL!),
      application_name: schema,
      query_timeout: 0,
    });
    const ownerDb = schemaClient(schema);
    let migration: Promise<unknown> | undefined;
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < prepare),
      );
      const owner = await insertBaselineUser(
        ownerDb,
        "observation-upgrade@example.com",
        "Synthetic owner",
      );
      const workspace = await ownerDb.workspace.create({
        data: {
          name: "Synthetic Personal",
          type: "PERSONAL",
          slug: "observation-upgrade",
          ownerId: owner.id,
          members: { create: { userId: owner.id, role: "OWNER" } },
        },
      });
      const secret = randomBytes(32).toString("base64url");
      const device = await ownerDb.herdrDevice.create({
        select: { id: true },
        data: {
          workspaceId: workspace.id,
          userId: owner.id,
          credentialDigest: createHash("sha256").update(secret).digest(),
        },
      });
      await connection.connect();
      await worker.connect();
      for (const client of [connection, worker]) {
        assertConnectedToTestDatabase(
          (await client.query("SELECT current_database() AS name")).rows[0].name,
        );
        await client.query(`SET search_path TO "${schema}"`);
      }

      const base = herdrBaseline([randomUUID()]);
      const reading = (sequence: number) =>
        herdrObservation(
          base,
          base.observations[0]!,
          sequence,
          "working",
          new Date().toISOString(),
        );
      const receiptId = (sequence: number) =>
        `00000000-0000-4000-8000-${String(sequence + 1).padStart(12, "0")}`;
      const append = async (value: unknown, id: string) => {
        const input = HerdrSubmissionInput.parse(value);
        const result = await connection.query(
          `INSERT INTO "HerdrSubmission" (id, "workspaceId", "deviceId", "submissionId", "streamId",
             sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, decode(repeat('00', 32), 'hex'), $9::jsonb, false)
           RETURNING id`,
          [
            id,
            workspace.id,
            device.id,
            input.submissionId,
            input.streamId,
            input.sequence,
            input.kind,
            input.sentAt,
            JSON.stringify("observations" in input ? input.observations : []),
          ],
        );
        expect(result.rows).toEqual([{ id }]);
      };
      await append(base, receiptId(0));
      await append(herdrSignal(base, 1), receiptId(1));
      for (let sequence = 2; sequence < 130; sequence++) {
        await append(reading(sequence), receiptId(sequence));
      }
      const last = reading(130);
      const repeatedId = base.observations[0]!.observationId;
      await append(
        { ...last, observations: [{ ...last.observations[0]!, observationId: repeatedId }] },
        receiptId(130),
      );

      for (const name of MIGRATIONS.filter((name) => name >= prepare && name <= expand)) {
        await cp(join("prisma/migrations", name), join(directory, "migrations", name), {
          recursive: true,
        });
      }
      await deployMigrations(schema, join(directory, "prisma.config.ts"));
      expect(await ownerDb.herdrObservationId.count()).toBe(0);
      const sql = await readFile(join("prisma/migrations", backfill, "migration.sql"), "utf8");
      const duplicate = {
        message: "Existing Herdr observation IDs are not unique within a device binding",
      };
      const receipts = () => ownerDb.herdrSubmission.findMany({ orderBy: { id: "asc" } });
      const before = await receipts();
      await expect(worker.query(sql)).rejects.toMatchObject(duplicate);
      expect(await receipts()).toEqual(before);
      expect(await ownerDb.herdrObservationId.count()).toBe(129);
      const first = await ownerDb.herdrObservationId.findFirstOrThrow({
        where: { observationId: repeatedId },
      });
      expect(first.sourceReceiptId).toBe(receiptId(0));

      // Repair only the duplicate that existed before the upgrade.
      const lateId = last.observations[0]!.observationId;
      await connection.query(
        `UPDATE "HerdrSubmission" SET observations = jsonb_set(observations, '{0,observationId}', to_jsonb($1::text)) WHERE id = $2`,
        [lateId, receiptId(130)],
      );

      // Extend the backfill so the test can reliably write while it is active.
      // The delay applies only to the migration connection and keeps each batch short.
      await connection.query(`
        CREATE FUNCTION slow_observation_backfill() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('application_name') = '${schema}' THEN
            PERFORM pg_sleep(0.06);
          END IF;
          RETURN NULL;
        END;
        $$;
        CREATE TRIGGER slow_observation_backfill BEFORE INSERT ON "HerdrObservationId"
        FOR EACH STATEMENT EXECUTE FUNCTION slow_observation_backfill();
      `);
      let complete = false;
      migration = worker.query(sql).then(
        () => {
          complete = true;
          return null;
        },
        (error: unknown) => {
          complete = true;
          return error;
        },
      );
      await vi.waitFor(async () => {
        const { rows } = await connection.query(
          `SELECT wait_event FROM pg_stat_activity WHERE application_name = $1 AND state = 'active'`,
          [schema],
        );
        expect(rows).toEqual([{ wait_event: "PgSleep" }]);
      });
      const snapshot = async () => ({
        device: await ownerDb.herdrDevice.findUniqueOrThrow({
          where: { id: device.id },
          omit: { name: true },
        }),
        coverage: await ownerDb.herdrCoverage.findFirstOrThrow({ where: { deviceId: device.id } }),
        state: await ownerDb.herdrAgentState.findMany({ where: { deviceId: device.id } }),
        identities: await ownerDb.herdrAgentIdentity.findMany({ where: { deviceId: device.id } }),
        receipts: await receipts(),
      });
      const beforeLate = await snapshot();
      expect(beforeLate.device.sequence).toBe(130);
      expect(beforeLate.state).toMatchObject([{ status: "working", attentionReceiptId: null }]);
      expect(beforeLate.receipts.every((receipt) => receipt.attentionPositions.length === 0)).toBe(
        true,
      );
      expect(await ownerDb.herdrObservationId.count({ where: { observationId: lateId } })).toBe(0);
      const late = herdrObservation(
        base,
        base.observations[0]!,
        131,
        "blocked",
        new Date().toISOString(),
      );
      const submit = async (input: unknown) => {
        const connectionMock = vi.spyOn(database, "getDb").mockReturnValue(ownerDb);
        try {
          return await intake(
            new Request("https://example.com/api/v1/herdr/intake", {
              method: "POST",
              headers: {
                authorization: `Bearer herdr1.${device.id}.${secret}`,
                "content-type": "application/json",
              },
              body: JSON.stringify(input),
            }),
            { params: Promise.resolve({}) },
          );
        } finally {
          connectionMock.mockRestore();
        }
      };
      const response = await submit({
        ...late,
        observations: [{ ...late.observations[0]!, observationId: lateId }],
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "CONFLICT" } });
      expect(await snapshot()).toEqual(beforeLate);
      expect(complete).toBe(false);
      const started = performance.now();
      expect((await submit(herdrSignal(base, 131))).status).toBe(204);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(complete).toBe(false);
      const fresh = reading(132);
      await append(fresh, receiptId(132));
      expect(await migration).toBeNull();
      expect(
        (
          await connection.query(`SELECT id FROM "HerdrSubmission"
          WHERE "observationIdsPending" AND kind IN ('baseline', 'observations')`)
        ).rows,
      ).toEqual([]);
      expect(
        (
          await connection.query(`SELECT tgenabled FROM pg_trigger
          WHERE tgrelid = '"HerdrSubmission"'::regclass
            AND tgname = 'HerdrSubmission_01_pending_observation_guard'`)
        ).rows,
      ).toEqual([{ tgenabled: "D" }]);

      const ledger = () =>
        ownerDb.herdrObservationId.findMany({ orderBy: { observationId: "asc" } });
      const saved = await ledger();
      expect(saved).toEqual(
        (await receipts())
          .flatMap((receipt) =>
            (receipt.observations as { observationId: string }[]).map(({ observationId }) => ({
              workspaceId: workspace.id,
              deviceId: device.id,
              observationId,
              sourceReceiptId: receipt.id,
            })),
          )
          .sort((a, b) => a.observationId.localeCompare(b.observationId)),
      );
      // The deployment runs the same migration. It must accept the completed batches
      // and the new receipts without changing any saved source.
      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      expect(await ledger()).toEqual(saved);
    } finally {
      try {
        await migration;
        await Promise.all([connection.end(), worker.end(), ownerDb.$disconnect()]);
      } finally {
        await assertTestDatabase();
        await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await rm(directory, { recursive: true, force: true });
      }
    }
  },
);

it(
  "upgrades populated Herdr data and enforces intake and monitoring grants under the runtime role",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const herdrMigration = MIGRATIONS.indexOf("20261215180000_herdr_device_intake");
    expect(herdrMigration).toBeGreaterThanOrEqual(0);
    const schema = `herdr_upgrade_${randomBytes(6).toString("hex")}`;
    const reader = `${schema}_reader`;
    const directory = await mkdtemp(join(tmpdir(), "devws-herdr-upgrade-"));
    const connection = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const ownerDb = schemaClient(schema);
    let limited: PrismaClient | undefined;
    let createdRuntime = false;
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(schema, directory, MIGRATIONS.slice(0, herdrMigration));
      const owner = await insertBaselineUser(
        ownerDb,
        "herdr-upgrade@example.com",
        "Synthetic Herdr owner",
      );
      const workspace = await ownerDb.workspace.create({
        data: {
          name: "Synthetic Personal",
          type: "PERSONAL",
          slug: "herdr-upgrade",
          ownerId: owner.id,
          members: { create: { userId: owner.id, role: "OWNER" } },
        },
      });
      const project = await ownerDb.project.create({
        data: { name: "Preserved project", workspaceId: workspace.id, creationKey: randomUUID() },
        omit: projectMarkColumns,
      });
      await connection.connect();
      assertConnectedToTestDatabase(
        (await connection.query("SELECT current_database() AS name")).rows[0].name,
      );
      await connection.query(`SET search_path TO "${schema}"`);
      const { rows } = await connection.query(
        "SELECT to_regrole('devws_app_runtime') IS NULL AS missing",
      );
      if (rows[0].missing) {
        await connection.query("CREATE ROLE devws_app_runtime");
        createdRuntime = true;
      }
      await connection.query(`
      CREATE ROLE "${reader}";
      GRANT USAGE ON SCHEMA "${schema}" TO "${reader}", devws_app_runtime;
      ALTER DEFAULT PRIVILEGES IN SCHEMA "${schema}"
        GRANT ALL ON TABLES TO PUBLIC, "${reader}", devws_app_runtime;
      GRANT SELECT, INSERT, UPDATE, DELETE ON "RateLimit", "WorkspaceMember" TO devws_app_runtime;
      GRANT SELECT, INSERT ON "Workspace" TO devws_app_runtime;
      GRANT UPDATE ("name", "ownerId") ON "Workspace" TO devws_app_runtime
    `);

      const intakeMigration = MIGRATIONS[herdrMigration]!;
      await cp(
        join("prisma/migrations", intakeMigration),
        join(directory, "migrations", intakeMigration),
        { recursive: true },
      );
      await deployMigrations(schema, join(directory, "prisma.config.ts"));
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS.slice(0, herdrMigration + 1));
      expect(
        await ownerDb.project.findUnique({ where: { id: project.id }, omit: projectMarkColumns }),
      ).toEqual(project);
      expect(await ownerDb.workspace.findUnique({ where: { id: workspace.id } })).toEqual(
        workspace,
      );
      expect(await ownerDb.herdrDevice.count()).toBe(0);
      expect(await ownerDb.herdrSubmission.count()).toBe(0);

      const effective = await connection.query(`
      SELECT c.relname AS table, op AS privilege, array_agg(a.attname::text ORDER BY a.attname) AS columns
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) op
      WHERE c.oid IN ('"HerdrDevice"'::regclass, '"HerdrSubmission"'::regclass,
        '"Workspace"'::regclass, '"WorkspaceMember"'::regclass, '"RateLimit"'::regclass)
        AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('devws_app_runtime', c.oid, a.attnum, op)
      GROUP BY c.relname, op ORDER BY c.relname, op
    `);
      expect(effective.rows.filter((row) => row.table.startsWith("Herdr"))).toEqual([
        {
          table: "HerdrDevice",
          privilege: "INSERT",
          columns: ["credentialDigest", "userId", "workspaceId"],
        },
        {
          table: "HerdrDevice",
          privilege: "SELECT",
          columns: ["createdAt", "credentialDigest", "id", "revokedAt", "userId", "workspaceId"],
        },
        { table: "HerdrDevice", privilege: "UPDATE", columns: ["revokedAt"] },
        {
          table: "HerdrSubmission",
          privilege: "INSERT",
          columns: [
            "deviceId",
            "digest",
            "gapBeforeBaseline",
            "kind",
            "observations",
            "sentAt",
            "sequence",
            "streamId",
            "submissionId",
            "workspaceId",
          ],
        },
        {
          table: "HerdrSubmission",
          privilege: "SELECT",
          columns: ["deviceId", "digest", "id", "submissionId", "workspaceId"],
        },
      ]);
      const unexpected = await connection.query(
        `
      SELECT c.relname
      FROM pg_class c
      WHERE c.oid IN ('"HerdrDevice"'::regclass, '"HerdrSubmission"'::regclass)
        AND (
          has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR has_table_privilege($1, c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
          OR has_table_privilege('devws_app_runtime', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES, DELETE, TRUNCATE, TRIGGER, MAINTAIN')
        )
    `,
        [reader],
      );
      expect(unexpected.rows).toEqual([]);
      const existing = await connection.query(`
      SELECT name, op, has_table_privilege('devws_app_runtime', name, op) AS allowed
      FROM unnest(ARRAY['"RateLimit"', '"Workspace"', '"WorkspaceMember"']) name
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN']) op
      WHERE has_table_privilege('devws_app_runtime', name, op)
      ORDER BY name, op
    `);
      expect(existing.rows.map(({ name, op }) => [name, op])).toEqual([
        ['"RateLimit"', "DELETE"],
        ['"RateLimit"', "INSERT"],
        ['"RateLimit"', "SELECT"],
        ['"RateLimit"', "UPDATE"],
        ['"Workspace"', "INSERT"],
        ['"Workspace"', "SELECT"],
        ['"WorkspaceMember"', "DELETE"],
        ['"WorkspaceMember"', "INSERT"],
        ['"WorkspaceMember"', "SELECT"],
        ['"WorkspaceMember"', "UPDATE"],
      ]);
      expect(
        effective.rows.filter((row) => row.table === "Workspace" && row.privilege === "UPDATE"),
      ).toEqual([{ table: "Workspace", privilege: "UPDATE", columns: ["name", "ownerId"] }]);
      const guards = await connection.query(
        `
      SELECT has_function_privilege($1, routine, 'EXECUTE') AS "reader",
        has_function_privilege('devws_app_runtime', routine, 'EXECUTE') AS "runtime"
      FROM unnest(ARRAY['guard_herdr_device()', 'accept_herdr_submission()']) routine
    `,
        [reader],
      );
      expect(guards.rows).toEqual([
        { reader: false, runtime: false },
        { reader: false, runtime: false },
      ]);

      const runtimeUrl = new URL(process.env.TEST_DATABASE_URL!);
      const options = runtimeUrl.searchParams.get("options") ?? "";
      runtimeUrl.searchParams.set(
        "options",
        `${options} -c role=devws_app_runtime -c search_path=${schema}`.trim(),
      );
      limited = new PrismaClient({
        adapter: new PrismaPg(poolConfig(runtimeUrl.toString()), { schema }),
      });
      expect(
        await limited.$queryRaw`SELECT current_user AS role, current_schema() AS schema`,
      ).toEqual([{ role: "devws_app_runtime", schema }]);
      const device = await limited.herdrDevice.create({
        data: { workspaceId: workspace.id, userId: owner.id, credentialDigest: Buffer.alloc(32) },
        select: { id: true, revokedAt: true },
      });
      expect(device.id).toMatch(/^[a-f0-9-]{36}$/);
      await connection.query("SET ROLE devws_app_runtime");
      const submission = randomUUID();
      const stream = randomUUID();
      async function append(sequence: number, kind: string, key: string, target = workspace.id) {
        return connection.query(
          `
        INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
          "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline")
        VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp(), decode(repeat('00', 32), 'hex'), '[]', false)
        ON CONFLICT DO NOTHING RETURNING id
      `,
          [target, device.id, key, stream, sequence, kind],
        );
      }
      expect((await append(0, "baseline", submission, randomUUID())).rowCount).toBe(0);
      expect((await append(0, "baseline", submission)).rowCount).toBe(1);
      expect((await append(1, "heartbeat", submission)).rowCount).toBe(0);
      expect(
        (
          await ownerDb.herdrDevice.findUniqueOrThrow({
            where: { id: device.id },
            select: { freshAt: true },
          })
        ).freshAt,
      ).toBeNull();
      expect((await append(1, "heartbeat", randomUUID())).rowCount).toBe(1);
      await expect(
        connection.query('UPDATE "HerdrDevice" SET "sequence" = 5'),
      ).rejects.toMatchObject({ code: "42501" });
      await connection.query(
        'UPDATE "HerdrDevice" SET "revokedAt" = clock_timestamp() WHERE id = $1',
        [device.id],
      );
      expect((await append(2, "heartbeat", randomUUID())).rowCount).toBe(0);

      await connection.query("RESET ROLE");
      await connection.query(`
        GRANT SELECT, INSERT, UPDATE ON "Project", "Task" TO devws_app_runtime;
        GRANT SELECT, INSERT ON "CompletedTimerSession" TO devws_app_runtime;
      `);
      type ColumnGrant = { relname: string; attname: string; op: string; allowed: boolean };
      const effectiveExisting = () =>
        connection.query<ColumnGrant>(`
        SELECT c.relname, a.attname, op, has_column_privilege('devws_app_runtime', c.oid, a.attnum, op) AS allowed
        FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) op
        WHERE c.oid IN ('"Project"'::regclass, '"Task"'::regclass, '"Workspace"'::regclass,
          '"WorkspaceMember"'::regclass, '"CompletedTimerSession"'::regclass, '"RateLimit"'::regclass)
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname, a.attname, op
      `);
      const backfillDevice = await limited.herdrDevice.create({
        data: { workspaceId: workspace.id, userId: owner.id, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      const at = (ms: number) => new Date(Date.UTC(2026, 11, 15, 12) + ms).toISOString();
      const earlier = herdrBaseline([randomUUID()], at(-4_000));
      const backfillBase = {
        ...herdrBaseline([randomUUID(), randomUUID()], at(0)),
        gapBeforeBaseline: true,
      };
      const source = backfillBase.observations[0]!;
      const other = { ...source, agentSessionId: randomUUID() };
      const reading = (
        agent: typeof source,
        sequence: number,
        status: typeof source.status,
        observed: number,
        sent = observed,
      ) => ({
        ...herdrObservation(backfillBase, agent, sequence, status, at(observed)),
        sentAt: at(sent),
      });
      const backfillReceipts = [
        [earlier, at(-4_000)],
        [
          {
            ...herdrObservation(earlier, earlier.observations[0]!, 1, "working", at(2_000)),
            sentAt: at(2_000),
          },
          at(-2_000),
        ],
        ...Array.from(
          { length: 130 },
          (_, index) =>
            [
              {
                ...herdrObservation(
                  earlier,
                  { ...earlier.observations[0]!, agentType: index === 129 ? "pi" : "codex" },
                  index + 2,
                  "working",
                  at(-1_500),
                ),
                sentAt: at(-1_500),
              },
              at(-1_500),
            ] as const,
        ),
        [{ ...herdrSignal(earlier, 132), kind: "gap", sentAt: at(-1_000) }, at(-1_000)],
        [backfillBase, at(500)],
        [{ ...herdrSignal(backfillBase, 1), sentAt: at(1_000) }, at(1_500)],
        [reading(source, 2, "blocked", 2_000), at(2_500)],
        [reading(other, 3, "idle", 70_000), at(70_500)],
        [{ ...herdrSignal(backfillBase, 4), sentAt: at(100_000) }, at(100_500)],
        [reading(source, 5, "idle", 99_999, 101_000), at(101_500)],
        [reading(other, 6, "working", 100_000, 102_000), at(102_500)],
        [reading(other, 7, "blocked", 103_000), at(103_500)],
      ] as const;
      const {
        rows: [acceptFunction],
      } = await connection.query<{ definition: string }>(
        "SELECT pg_get_functiondef('accept_herdr_submission()'::regprocedure) AS definition",
      );
      const testClock = acceptFunction!.definition.replace(
        'NEW."receivedAt" := clock_timestamp();',
        `NEW."receivedAt" := coalesce(nullif(current_setting('herdr_test.received_at', true), '')::timestamptz, clock_timestamp());`,
      );
      expect(testClock).not.toBe(acceptFunction!.definition);
      await connection.query(testClock);

      async function appendBackfill(deviceId: string) {
        await connection.query("SET ROLE devws_app_runtime");
        try {
          for (const [input, receivedAt] of backfillReceipts) {
            await connection.query("SELECT set_config('herdr_test.received_at', $1, false)", [
              receivedAt,
            ]);
            const result = await connection.query(
              `INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
                sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline")
              VALUES ($1, $2, $3, $4, $5, $6, $7, decode(repeat('00', 32), 'hex'), $8::jsonb, $9)`,
              [
                workspace.id,
                deviceId,
                input.submissionId,
                input.streamId,
                input.sequence,
                input.kind,
                input.sentAt,
                JSON.stringify("observations" in input ? input.observations : []),
                input.kind === "baseline" && input.gapBeforeBaseline,
              ],
            );
            expect(result.rowCount, `${input.kind} at ${input.sentAt}`).toBe(1);
          }
        } finally {
          await connection.query("RESET ROLE");
          await connection.query("RESET herdr_test.received_at");
        }
      }
      await appendBackfill(backfillDevice.id);
      const preservedGrants = (await effectiveExisting()).rows;
      const preservedDevice = await ownerDb.herdrDevice.findUniqueOrThrow({
        where: { id: device.id },
        omit: { name: true },
      });
      const receiptQuery = { orderBy: { id: "asc" }, omit: { attentionPositions: true } } as const;
      const preservedReceipts = await ownerDb.herdrSubmission.findMany(receiptQuery);
      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      expect(await ownerDb.herdrDevice.findUnique({ where: { id: device.id } })).toEqual({
        ...preservedDevice,
        name: null,
      });
      expect(await ownerDb.herdrSubmission.findMany(receiptQuery)).toEqual(preservedReceipts);
      expect(
        await ownerDb.herdrSubmission.count({ where: { attentionPositions: { isEmpty: false } } }),
      ).toBe(0);
      const savedObservationIds = backfillReceipts
        .flatMap(([input]) =>
          "observations" in input
            ? input.observations.map(({ observationId }) => observationId)
            : [],
        )
        .sort();
      expect(
        (
          await ownerDb.herdrObservationId.findMany({
            where: { deviceId: backfillDevice.id },
            orderBy: { observationId: "asc" },
          })
        ).map(({ observationId }) => observationId),
      ).toEqual(savedObservationIds);
      const observationPrivileges = await connection.query(
        `SELECT has_table_privilege('devws_app_runtime', '"HerdrObservationId"', 'SELECT,INSERT,UPDATE,DELETE') AS runtime,
                has_table_privilege($1, '"HerdrObservationId"', 'SELECT,INSERT,UPDATE,DELETE') AS reader,
                has_function_privilege('devws_app_runtime', 'guard_herdr_observation_ids()', 'EXECUTE') AS "runtimeGuard",
                has_function_privilege('devws_app_runtime', 'guard_herdr_pending_observation_ids()', 'EXECUTE') AS "runtimePendingGuard",
                has_function_privilege($1, 'guard_herdr_pending_observation_ids()', 'EXECUTE') AS "readerPendingGuard",
                has_column_privilege('devws_app_runtime', '"HerdrSubmission"', 'observationIdsPending', 'INSERT,UPDATE') AS "runtimePendingWrite",
                has_function_privilege($1, 'save_herdr_observation_ids()', 'EXECUTE') AS "readerTrigger"`,
        [reader],
      );
      expect(observationPrivileges.rows).toEqual([
        {
          runtime: false,
          reader: false,
          runtimeGuard: false,
          runtimePendingGuard: false,
          readerPendingGuard: false,
          runtimePendingWrite: false,
          readerTrigger: false,
        },
      ]);
      const upgradedGrants = (await effectiveExisting()).rows;
      const markColumns = ["color", "icon"];
      const markGrant = ({ relname, attname }: ColumnGrant) =>
        relname === "Project" && markColumns.includes(attname);
      expect(upgradedGrants.filter(markGrant)).toEqual(
        markColumns.flatMap((attname) =>
          ["INSERT", "REFERENCES", "SELECT", "UPDATE"].map((op) => ({
            relname: "Project",
            attname,
            op,
            allowed: op !== "REFERENCES",
          })),
        ),
      );
      const sessionColumns = ["description", "revision", "taskId"];
      const sessionGrant = ({ relname, attname }: ColumnGrant) =>
        relname === "CompletedTimerSession" && sessionColumns.includes(attname);
      expect(upgradedGrants.filter(sessionGrant)).toEqual(
        sessionColumns.flatMap((attname) =>
          ["INSERT", "REFERENCES", "SELECT", "UPDATE"].map((op) => ({
            relname: "CompletedTimerSession",
            attname,
            op,
            allowed: op !== "REFERENCES",
          })),
        ),
      );
      const activityColumns = ["lastActiveHour", "shareLastActive"];
      const activityGrant = ({ relname, attname }: ColumnGrant) =>
        relname === "WorkspaceMember" && activityColumns.includes(attname);
      expect(upgradedGrants.filter(activityGrant)).toEqual(
        activityColumns.flatMap((attname) =>
          ["INSERT", "REFERENCES", "SELECT", "UPDATE"].map((op) => ({
            relname: "WorkspaceMember",
            attname,
            op,
            allowed: op === "SELECT" || op === "UPDATE",
          })),
        ),
      );
      expect(
        upgradedGrants.filter(
          (grant) =>
            !markGrant(grant) &&
            !sessionGrant(grant) &&
            !activityGrant(grant) &&
            grant.attname !== "webStartedAndStopped" &&
            grant.attname !== "shareWorkProject",
        ),
      ).toEqual(
        preservedGrants.map((grant) =>
          grant.relname === "Workspace" &&
          ["name", "updatedAt"].includes(grant.attname) &&
          grant.op === "UPDATE"
            ? { ...grant, allowed: true }
            : grant,
        ),
      );
      expect(upgradedGrants.filter(({ attname }) => attname === "shareWorkProject")).toEqual(
        ["INSERT", "REFERENCES", "SELECT", "UPDATE"].map((op) => ({
          relname: "WorkspaceMember",
          attname: "shareWorkProject",
          op,
          allowed: op !== "REFERENCES",
        })),
      );
      expect(upgradedGrants.filter(({ attname }) => attname === "webStartedAndStopped")).toEqual(
        ["INSERT", "REFERENCES", "SELECT", "UPDATE"].map((op) => ({
          relname: "CompletedTimerSession",
          attname: "webStartedAndStopped",
          op,
          allowed: op === "SELECT" || op === "INSERT",
        })),
      );

      const triggerDevice = await limited.herdrDevice.create({
        data: { workspaceId: workspace.id, userId: owner.id, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      await appendBackfill(triggerDevice.id);
      await connection.query(acceptFunction!.definition);
      const coverageState = (deviceId: string) =>
        limited!.herdrCoverage.findFirstOrThrow({ where: { deviceId }, omit: { deviceId: true } });
      const agentState = (deviceId: string) =>
        limited!.herdrAgentState.findMany({
          where: { deviceId },
          orderBy: { agentSessionId: "asc" },
          omit: {
            deviceId: true,
            attentionAt: true,
            attentionPosition: true,
            attentionReceiptId: true,
            attentionReceivedAt: true,
            attentionSequence: true,
          },
        });

      const identities = (deviceId: string) =>
        ownerDb.herdrAgentIdentity.findMany({
          where: { deviceId },
          orderBy: [{ streamId: "asc" }, { agentSessionId: "asc" }],
          omit: { deviceId: true },
        });
      const backfilled = await identities(backfillDevice.id);
      expect(backfilled).toEqual(await identities(triggerDevice.id));
      expect(backfilled).toHaveLength(4);
      expect(backfilled).toContainEqual(
        expect.objectContaining({
          streamId: earlier.streamId,
          agentSessionId: earlier.observations[0]!.agentSessionId,
          agentType: "pi",
          sequence: 131,
          position: 1,
        }),
      );
      expect(backfilled).toContainEqual(
        expect.objectContaining({
          streamId: backfillBase.streamId,
          agentSessionId: source.agentSessionId,
          sequence: 5,
          position: 1,
        }),
      );
      const backfill = await readFile(
        "prisma/migrations/20261218131000_backfill_herdr_agent_identity/migration.sql",
        "utf8",
      );
      const locker = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
      await locker.connect();
      try {
        assertConnectedToTestDatabase(
          (await locker.query("SELECT current_database() AS name")).rows[0].name,
        );
        await locker.query("BEGIN");
        await locker.query(`LOCK TABLE "${schema}"."HerdrSubmission" IN ACCESS EXCLUSIVE MODE`);
        await connection.query("SET lock_timeout = 0; SET statement_timeout = '5s'");
        try {
          await expect(connection.query(backfill)).rejects.toMatchObject({ code: "55P03" });
        } finally {
          await connection.query("RESET lock_timeout; RESET statement_timeout");
        }
      } finally {
        await locker.end();
      }
      await connection.query(backfill);
      expect(await identities(backfillDevice.id)).toEqual(backfilled);
      expect(await identities(triggerDevice.id)).toEqual(backfilled);
      const identityPrivileges = await connection.query(
        `SELECT has_table_privilege('devws_app_runtime', '"HerdrAgentIdentity"', 'SELECT,INSERT,UPDATE,DELETE') AS runtime,
                has_table_privilege($1, '"HerdrAgentIdentity"', 'SELECT,INSERT,UPDATE,DELETE') AS reader,
                has_function_privilege('devws_app_runtime', 'save_herdr_agent_identities()', 'EXECUTE') AS "runtimeTrigger",
                has_function_privilege($1, 'record_herdr_agent_identities("HerdrSubmission")', 'EXECUTE') AS "readerFunction"`,
        [reader],
      );
      expect(identityPrivileges.rows).toEqual([
        { runtime: false, reader: false, runtimeTrigger: false, readerFunction: false },
      ]);

      const coverage = await coverageState(backfillDevice.id);
      expect(coverage).toEqual(await coverageState(triggerDevice.id));
      expect(coverage).toMatchObject({
        streamId: backfillBase.streamId,
        periodSequence: 4,
        startedAt: new Date(at(100_000)),
        deviceTimeHighWaterAt: new Date(at(103_000)),
        needsRenewal: false,
        heartbeatReceivedAt: new Date(at(100_500)),
        heartbeatObservedAt: new Date(at(100_000)),
      });
      const agents = await agentState(backfillDevice.id);
      expect(agents).toEqual(await agentState(triggerDevice.id));
      expect(agents.map(({ agentSessionId }) => agentSessionId).sort()).toEqual(
        [source.agentSessionId, other.agentSessionId].sort(),
      );
      expect(agents).toContainEqual(
        expect.objectContaining({
          agentSessionId: source.agentSessionId,
          status: "blocked",
          sequence: 2,
          maxObservedAt: new Date(at(2_000)),
        }),
      );
      expect(
        await limited.herdrAgentState.count({
          where: { deviceId: backfillDevice.id, attentionAt: { not: null } },
        }),
      ).toBe(0);
      expect(
        await limited.herdrAgentState.count({
          where: { deviceId: triggerDevice.id, attentionAt: new Date(at(103_000)) },
        }),
      ).toBe(1);
      const activityGrants = await connection.query(`
        SELECT c.relname AS "table",
          CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
          a.privilege_type AS privilege
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid IN ('"HerdrCoverage"'::regclass, '"HerdrAgentState"'::regclass)
            AND a.grantee <> c.relowner
        ORDER BY c.relname, a.grantee, a.privilege_type
      `);
      expect(activityGrants.rows).toEqual([
        { table: "HerdrAgentState", grantee: "devws_app_runtime", privilege: "SELECT" },
        { table: "HerdrCoverage", grantee: "devws_app_runtime", privilege: "SELECT" },
      ]);
      const activityFunctions = await connection.query(
        `
        SELECT proname AS routine, prosecdef AS definer, proconfig AS config,
          has_function_privilege($1, oid, 'EXECUTE') AS reader,
          has_function_privilege('devws_app_runtime', oid, 'EXECUTE') AS runtime
        FROM pg_proc
        WHERE oid IN ('mark_herdr_attention()'::regprocedure,
            'apply_herdr_activity("HerdrSubmission", boolean)'::regprocedure)
        ORDER BY proname
      `,
        [reader],
      );
      const config = [`search_path=pg_catalog, ${schema}, pg_temp`];
      expect(activityFunctions.rows).toEqual([
        { routine: "apply_herdr_activity", definer: false, config, reader: false, runtime: false },
        { routine: "mark_herdr_attention", definer: true, config, reader: false, runtime: false },
      ]);

      const acl = await connection.query(`
        SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"HerdrAssociation"'::regclass AND a.grantee <> c.relowner
        ORDER BY a.privilege_type
      `);
      expect(acl.rows).toEqual([
        { grantee: "devws_app_runtime" },
        { grantee: "devws_app_runtime" },
      ]);
      const associationGrants = await connection.query(`
        SELECT a.attname, op
        FROM pg_attribute a
        CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'REFERENCES']) op
        WHERE a.attrelid = '"HerdrAssociation"'::regclass AND a.attnum > 0
            AND has_column_privilege('devws_app_runtime', a.attrelid, a.attnum, op)
        ORDER BY a.attname, op
      `);
      expect(associationGrants.rows).toEqual(
        [
          "agentSessionId",
          "agentType",
          "deviceId",
          "projectId",
          "streamId",
          "taskId",
          "userId",
          "workSessionId",
          "workspaceId",
        ].map((attname) => ({ attname, op: "INSERT" })),
      );
      const guardAccess = await connection.query(
        `
        SELECT has_function_privilege($1, 'guard_herdr_association()', 'EXECUTE') AS "reader",
            has_function_privilege('devws_app_runtime', 'guard_herdr_association()', 'EXECUTE') AS "runtime",
            has_function_privilege($1, 'mark_herdr_attention()', 'EXECUTE') AS "readerAttention",
            has_function_privilege('devws_app_runtime', 'mark_herdr_attention()', 'EXECUTE') AS "runtimeAttention"
      `,
        [reader],
      );
      expect(guardAccess.rows).toEqual([
        { reader: false, runtime: false, readerAttention: false, runtimeAttention: false },
      ]);
      const profileGrants = await connection.query(
        `
      SELECT has_table_privilege($1,'"HerdrAgentProfile"','SELECT,INSERT,UPDATE,DELETE') AS reader,
       has_function_privilege($1,'guard_herdr_profile_owner()','EXECUTE') AS callable,
       has_column_privilege('devws_app_runtime','"HerdrAgentSession"','profileId','UPDATE') AS assign,
       has_column_privilege('devws_app_runtime','"HerdrAgentSession"','releasedAt','UPDATE') AS release,
       has_column_privilege('devws_app_runtime','"HerdrAgentSession"','firstAcceptedAt','UPDATE') AS acceptance,
       has_column_privilege('devws_app_runtime','"HerdrAgentSession"','firstBaselineAt','UPDATE') AS baseline,
       has_column_privilege('devws_app_runtime','"HerdrAgentSession"','ended','UPDATE') AS close,
       has_column_privilege('devws_app_runtime','"HerdrAgentProfile"','userId','UPDATE') AS transfer,
       has_column_privilege('devws_app_runtime','"HerdrAgentProfile"','revision','INSERT') AS initial`,
        [reader],
      );
      expect(profileGrants.rows).toEqual([
        {
          reader: false,
          callable: false,
          assign: true,
          release: true,
          acceptance: false,
          baseline: false,
          close: false,
          transfer: false,
          initial: false,
        },
      ]);
      const stateGrants = await connection.query(`
        SELECT c.relname, a.attname, op
        FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        CROSS JOIN unnest(ARRAY['SELECT', 'UPDATE']) op
        WHERE c.oid IN ('"HerdrDevice"'::regclass, '"HerdrSubmission"'::regclass)
          AND a.attnum > 0 AND has_column_privilege('devws_app_runtime', c.oid, a.attnum, op)
        ORDER BY c.relname, a.attname, op
      `);
      expect(stateGrants.rows).toEqual([
        ...[
          "createdAt",
          "credentialDigest",
          "freshAt",
          "id",
          "name",
          "needsBaseline",
          "revokedAt",
          "sequence",
          "storedSessions",
          "streamId",
          "userId",
          "workspaceId",
        ].flatMap((attname) => [
          { relname: "HerdrDevice", attname, op: "SELECT" },
          ...(attname === "revokedAt" || attname === "name"
            ? [{ relname: "HerdrDevice", attname, op: "UPDATE" }]
            : []),
        ]),
        ...[
          "attentionPositions",
          "baselineAttention",
          "deviceId",
          "digest",
          "durableSessions",
          "finishedPositions",
          "gapBeforeBaseline",
          "id",
          "kind",
          "observations",
          "receivedAt",
          "sentAt",
          "sequence",
          "streamId",
          "submissionId",
          "workspaceId",
        ].map((attname) => ({ relname: "HerdrSubmission", attname, op: "SELECT" })),
      ]);

      const live = await limited.herdrDevice.create({
        data: {
          workspaceId: workspace.id,
          userId: owner.id,
          credentialDigest: Buffer.alloc(32),
          name: "Desk",
        },
        select: { id: true, name: true },
      });
      expect(live.name).toBe("Desk");
      expect(
        await limited.herdrDevice.update({
          where: { id: device.id },
          data: { name: "Archive" },
          select: { name: true, revokedAt: true },
        }),
      ).toEqual({ name: "Archive", revokedAt: preservedDevice.revokedAt });
      const extraGrants = await connection.query(
        `
        SELECT has_column_privilege($1, '"HerdrDevice"', 'name', 'SELECT,INSERT,UPDATE,REFERENCES') AS reader,
               has_column_privilege('devws_app_runtime', '"HerdrDevice"', 'name', 'REFERENCES') AS reference
      `,
        [reader],
      );
      expect(extraGrants.rows).toEqual([{ reader: false, reference: false }]);
      const baseline = herdrBaseline();
      await connection.query("SET ROLE devws_app_runtime");
      const save = (
        {
          kind,
          sequence,
          submissionId,
          streamId,
          sentAt,
        }: Pick<HerdrSubmissionInput, "kind" | "sequence" | "submissionId" | "streamId" | "sentAt">,
        observations: unknown = [],
        deviceId = live.id,
        client = connection,
      ) =>
        client.query(
          `
          INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
            "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline")
          VALUES ($1, $2, $3, $4, $5, $6, $7, decode(repeat('00', 32), 'hex'), $8::jsonb, false)
          RETURNING id
        `,
          [
            workspace.id,
            deviceId,
            submissionId,
            streamId,
            sequence,
            kind,
            sentAt,
            JSON.stringify(observations),
          ],
        );
      expect((await save(baseline, baseline.observations)).rowCount).toBe(1);
      expect((await save(herdrSignal(baseline, 1))).rowCount).toBe(1);

      const next = herdrObservation(
        baseline,
        baseline.observations[0]!,
        2,
        "blocked",
        new Date().toISOString(),
      );
      const accepted = await save(next, next.observations);
      expect(accepted.rowCount).toBe(1);
      expect(
        (
          await connection.query(
            'SELECT "attentionPositions" FROM "HerdrSubmission" WHERE id = $1',
            [accepted.rows[0].id],
          )
        ).rows,
      ).toEqual([{ attentionPositions: [1] }]);
      const directReplay = { ...next, submissionId: randomUUID(), sequence: 3 };
      expect((await save(directReplay, directReplay.observations)).rowCount).toBe(0);
      expect(
        (await ownerDb.herdrDevice.findUniqueOrThrow({ where: { id: live.id } })).sequence,
      ).toBe(2);
      const markGrants = await connection.query(
        `
        SELECT has_column_privilege($1, '"HerdrSubmission"', 'attentionPositions', 'SELECT') AS reader,
            has_column_privilege('devws_app_runtime', '"HerdrSubmission"', 'attentionPositions', 'INSERT') AS insert,
            has_column_privilege('devws_app_runtime', '"HerdrSubmission"', 'attentionPositions', 'UPDATE') AS update,
            has_column_privilege('devws_app_runtime', '"HerdrSubmission"', 'finishedPositions', 'INSERT,UPDATE') AS "writeFinished",
            has_column_privilege($1, '"HerdrSubmission"', 'finishedPositions', 'SELECT') AS "readFinished"
      `,
        [reader],
      );
      expect(markGrants.rows).toEqual([
        { reader: false, insert: false, update: false, writeFinished: false, readFinished: false },
      ]);

      const startAttentionStream = async () => {
        const device = await limited!.herdrDevice.create({
          data: { workspaceId: workspace.id, userId: owner.id, credentialDigest: Buffer.alloc(32) },
          select: { id: true },
        });
        const base = herdrBaseline([randomUUID()]);
        const submit = async (input: unknown) => {
          const parsed = HerdrSubmissionInput.parse(input);
          const result = await save(
            parsed,
            "observations" in parsed ? parsed.observations : [],
            device.id,
          );
          expect(result.rowCount).toBe(1);
          const { rows } = await connection.query<{ count: number }>(
            'SELECT cardinality("attentionPositions") AS count FROM "HerdrSubmission" WHERE id = $1',
            [result.rows[0].id],
          );
          return rows[0]!.count;
        };
        await submit(base);
        await submit(herdrSignal(base, 1));
        const observation = (
          status: (typeof base.observations)[number]["status"],
          offset: number,
        ) =>
          herdrObservation(
            base,
            base.observations[0]!,
            2,
            status,
            new Date(Date.parse(base.sentAt) + offset).toISOString(),
          ).observations[0];
        const batch = (sequence: number, observations: (typeof base.observations)[number][]) =>
          submit({
            ...herdrSignal(base, sequence),
            kind: "observations",
            observations: observations.map((reading, index) => ({ ...reading, order: index + 1 })),
          });
        const monitor = async () => {
          const connection = vi.spyOn(database, "getDb").mockReturnValueOnce(limited!);
          try {
            const result = await getHerdrMonitoring(
              { authMethod: "session", userId: owner.id, sessionId: randomUUID() },
              workspace.id,
            );
            return result.devices.find(({ id }) => id === device.id)!;
          } finally {
            connection.mockRestore();
          }
        };
        return { batch, observation, monitor };
      };

      const repeated = await startAttentionStream();
      const firstBlocked = repeated.observation("blocked", 100);
      expect
        .soft(
          await repeated.batch(2, [firstBlocked, repeated.observation("blocked", 200)]),
          "Two Blocked readings in one batch mark one transition",
        )
        .toBe(1);
      expect((await repeated.monitor()).attention.map(({ observedAt }) => observedAt)).toEqual([
        firstBlocked.observedAt,
      ]);

      const separate = await startAttentionStream();
      expect([
        await separate.batch(2, [separate.observation("blocked", 100)]),
        await separate.batch(3, [separate.observation("blocked", 200)]),
      ]).toEqual([1, 0]);

      const twoTransitions = await startAttentionStream();
      const lastBlocked = twoTransitions.observation("blocked", 300);
      expect
        .soft(
          await twoTransitions.batch(2, [
            twoTransitions.observation("blocked", 100),
            twoTransitions.observation("idle", 200),
            lastBlocked,
          ]),
          "Blocked, Idle, Blocked in one batch mark two transitions",
        )
        .toBe(2);
      const current = await twoTransitions.monitor();
      expect(current.activity.byAgentType[0]?.attentionEvents).toBe(2);
      expect(current.attention.map(({ observedAt }) => observedAt)).toEqual([
        lastBlocked.observedAt,
      ]);
      expect(
        await twoTransitions.batch(3, [
          twoTransitions.observation("idle", 400),
          twoTransitions.observation("blocked", 500),
          twoTransitions.observation("idle", 600),
        ]),
      ).toBe(1);
      const recovered = await twoTransitions.monitor();
      expect(recovered.activity.byAgentType[0]?.attentionEvents).toBe(3);
      expect(recovered.attention).toEqual([]);

      for (const status of ["working", "blocked", "idle"] as const) {
        const stream = await startAttentionStream();
        const older = stream.observation(status, 100);
        const firstBlocked = stream.observation("blocked", 200);
        const firstReceipt = status === "idle" ? 2 : 3;
        if (status !== "idle") {
          expect(await stream.batch(2, [older])).toBe(status === "blocked" ? 1 : 0);
        }
        expect(await stream.batch(firstReceipt, [firstBlocked])).toBe(status === "blocked" ? 0 : 1);
        const original = (await stream.monitor()).attention;
        expect(original).toMatchObject([
          {
            agentSessionId: firstBlocked.agentSessionId,
            observedAt: status === "blocked" ? older.observedAt : firstBlocked.observedAt,
          },
        ]);
        expect(
          await stream.batch(firstReceipt + 1, [{ ...older, observationId: randomUUID() }]),
        ).toBe(0);
        expect
          .soft((await stream.monitor()).attention, `${status} delayed reading`)
          .toEqual(original);
        expect(await stream.batch(firstReceipt + 2, [stream.observation("blocked", 300)])).toBe(0);
        const current = await stream.monitor();
        expect(current).toMatchObject({
          freshness: "online",
          coverage: "current",
          readings: [{ status: "blocked" }],
          activity: { byAgentType: [{ attentionEvents: 1 }] },
        });
        expect
          .soft(current.attention, `${status} delayed reading followed by Blocked`)
          .toEqual(original);

        expect(await stream.batch(firstReceipt + 3, [stream.observation("working", 400)])).toBe(0);
        expect((await stream.monitor()).attention).toEqual([]);
        const newBlocked = stream.observation("blocked", 500);
        expect(await stream.batch(firstReceipt + 4, [newBlocked])).toBe(1);
        expect((await stream.monitor()).attention).toMatchObject([
          { observedAt: newBlocked.observedAt },
        ]);
      }

      const replay = await startAttentionStream();
      const blocked = replay.observation("blocked", 100);
      expect([
        await replay.batch(2, [blocked]),
        await replay.batch(3, [replay.observation("idle", 200)]),
        await replay.batch(4, [{ ...blocked, observationId: randomUUID() }]),
        await replay.batch(5, [replay.observation("blocked", 300)]),
      ]).toEqual([1, 0, 0, 1]);

      for (const variant of ["batch", "separate", "later"] as const) {
        const stream = await startAttentionStream();
        const working = stream.observation("working", 100);
        const unknown = stream.observation("unknown", variant === "later" ? 200 : 100);
        const blocked = stream.observation("blocked", 300);
        const counts =
          variant === "batch"
            ? [await stream.batch(2, [working, unknown, blocked])]
            : [
                await stream.batch(2, [working]),
                await stream.batch(3, [unknown]),
                await stream.batch(4, [blocked]),
              ];
        expect
          .soft(counts, `Unknown in ${variant} receipts`)
          .toEqual(variant === "batch" ? [0] : [0, 0, 0]);
        const current = await stream.monitor();
        expect(current.readings).toMatchObject([{ status: "blocked" }]);
        expect.soft(current.activity.byAgentType[0]?.attentionEvents, variant).toBe(0);
        expect.soft(current.attention, variant).toEqual([]);
      }

      const association = [
        workspace.id,
        owner.id,
        live.id,
        baseline.streamId,
        baseline.observations[0]!.agentSessionId,
        project.id,
      ];
      const insert = `
        INSERT INTO "HerdrAssociation" ("workspaceId", "userId", "deviceId", "streamId", "agentSessionId", "projectId")
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
      `;
      expect(
        (await connection.query(insert, [...association.slice(0, 4), randomUUID(), project.id]))
          .rowCount,
      ).toBe(0);
      expect(
        (await connection.query(insert, [workspace.id, randomUUID(), ...association.slice(2)]))
          .rowCount,
      ).toBe(0);
      const localTask = await ownerDb.task.create({
        data: {
          workspaceId: workspace.id,
          projectId: project.id,
          title: "Synthetic task",
          type: "BUG",
          creationKey: randomUUID(),
        },
      });
      await expect(
        connection.query(
          insert.replace('"projectId")', '"projectId", "workSessionId")').replace("$6)", "$6, $7)"),
          [...association, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        connection.query(
          insert
            .replace('"projectId")', '"projectId", "taskId", "workSessionId")')
            .replace("$6)", "$6, $7, $8)"),
          [...association, localTask.id, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: "23514" });

      const linked = await connection.query(
        insert
          .replace('"projectId")', '"projectId", "agentType")')
          .replace("$6)", "$6, $7)")
          .replace("RETURNING id", 'RETURNING id, "agentType"'),
        [...association, "codex"],
      );
      expect(linked.rows[0].id).toMatch(/^[a-f0-9-]{36}$/);
      expect(linked.rows[0].agentType).toBe("codex");
      await expect(connection.query(insert, association)).rejects.toMatchObject({ code: "23505" });
      await expect(
        connection.query('UPDATE "HerdrAssociation" SET "projectId" = $1', [project.id]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        connection.query(
          insert
            .replace('"projectId")', '"projectId", id)')
            .replace("$6)", "$6, gen_random_uuid())"),
          association,
        ),
      ).rejects.toMatchObject({ code: "42501" });

      const writer = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
      await writer.connect();
      try {
        expect((await writer.query("SELECT current_database() AS name")).rows[0].name).toMatch(
          /_test$/,
        );
        await writer.query(`SET search_path TO "${schema}"; SET ROLE devws_app_runtime`);
        const pid = Number((await connection.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
        const commitWhenBlocked = async () => {
          try {
            await expect
              .poll(
                async () =>
                  (
                    await db.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (SELECT FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS blocked
          `
                  )[0]?.blocked,
              )
              .toBe(true);
          } finally {
            await connection.query("COMMIT");
          }
        };

        // Both inserts see an empty baseline until the first writer commits.
        const concurrent = await limited.herdrDevice.create({
          data: { workspaceId: workspace.id, userId: owner.id, credentialDigest: Buffer.alloc(32) },
          select: { id: true },
        });
        const empty = herdrBaseline([]);
        expect((await save(empty, [], concurrent.id)).rowCount).toBe(1);
        const sample = herdrBaseline().observations[0]!;
        const first = herdrObservation(empty, sample, 1, "working", new Date().toISOString());
        const second = herdrObservation(
          empty,
          { ...sample, provider: "herdr-core" },
          2,
          "idle",
          new Date().toISOString(),
        );
        await connection.query("BEGIN");
        expect((await save(first, first.observations, concurrent.id)).rowCount).toBe(1);
        const competing = save(second, second.observations, concurrent.id, writer);
        await commitWhenBlocked();
        expect((await competing).rowCount).toBe(0);
        expect(
          (await save(second, [{ ...second.observations[0], provider: "herdr" }], concurrent.id))
            .rowCount,
        ).toBe(1);

        await connection.query("BEGIN");
        expect((await save(herdrSignal(baseline, 3, "gap"))).rowCount).toBe(1);
        const staleWrite = writer.query(insert, [
          ...association.slice(0, 4),
          baseline.observations[1]!.agentSessionId,
          project.id,
        ]);
        await commitWhenBlocked();
        expect((await staleWrite).rowCount).toBe(0);
        expect(
          (await writer.query('DELETE FROM "HerdrAssociation" WHERE id = $1', [linked.rows[0].id]))
            .rowCount,
        ).toBe(1);
      } finally {
        await writer.end();
      }
    } finally {
      await limited?.$disconnect();
      await ownerDb.$disconnect();
      await connection.end();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await db.$executeRawUnsafe(`DROP ROLE IF EXISTS "${reader}"`);
      if (createdRuntime) await db.$executeRaw`DROP ROLE devws_app_runtime`;
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "keeps the previous timer and PR reads and writes across the attachment migration",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `attachments_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-attachments-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < "20261222120000_github_attachments"),
      );
      const userId = await seedBaselineAccount(client, "attachment-upgrade@example.test", "Owner");
      const { id: workspaceId } = await client.workspace.findFirstOrThrow({
        where: { ownerId: userId },
      });
      const { id: projectId } = await client.project.create({
        data: { workspaceId, name: "Upgrade", creationKey: randomUUID() },
        omit: projectMarkColumns,
      });
      const scope = { workspaceId, projectId };
      const task = await client.task.create({
        data: { ...scope, creationKey: randomUUID(), title: "Prior task", type: "FEATURE" },
      });
      // Use only the columns that the previous build writes.
      async function saveSession(inputRevision: number) {
        const request = await client.projectTimerRequest.create({
          data: { ...scope, requestKey: randomUUID(), inputRevision, action: "start" },
        });
        return insertPreviousSession(
          client,
          workspaceId,
          projectId,
          request.requestKey,
          new Date(),
        );
      }
      const session = await saveSession(0);
      const saveTaskPr = (number: number) =>
        client.taskPullRequestLink.create({
          data: {
            ...scope,
            taskId: task.id,
            creationKey: randomUUID(),
            creationFingerprint: "a".repeat(64),
            url: `https://github.com/example/project/pull/${number}`,
          },
        });
      const first = await saveTaskPr(1);
      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      expect(await client.gitHubAttachment.count()).toBe(0);
      expect(await client.task.findUnique({ where: { id: task.id } })).toEqual(task);
      expect(await client.completedTimerSession.findUnique({ where: { id: session.id } })).toEqual({
        ...session,
        taskId: null,
        description: null,
        revision: 0,
      });
      await client.gitHubAttachment.createMany({
        data: [{ taskId: task.id }, { sessionId: session.id }].map((parent) => ({
          ...scope,
          ...parent,
          kind: "ISSUE" as const,
          repositoryId: "123",
          accountId: "456",
          repositoryName: "example/project",
          issueNumber: 1n,
          issueNodeId: "issue-node",
          targetKey: createHash("sha256").update("1").digest("hex"),
          creationKey: randomUUID(),
          creationFingerprint: "b".repeat(64),
          connectionRevision: 1,
          createdBy: userId,
        })),
      });
      const second = await saveTaskPr(2);
      expect(
        await client.taskPullRequestLink.findMany({ where: scope, orderBy: { url: "asc" } }),
      ).toEqual([first, second]);
      const pr = await client.completedTimerSessionPullRequest.create({
        data: {
          ...scope,
          sessionId: session.id,
          creationKey: randomUUID(),
          repositoryId: "123",
          repositoryName: "example/project",
          number: 2n,
          connectionRevision: 1,
        },
      });
      await saveSession(2);
      expect(await client.completedTimerSession.count({ where: scope })).toBe(2);
      expect(await client.completedTimerSessionPullRequest.findMany({ where: scope })).toEqual([
        pr,
      ]);
      expect(await client.gitHubAttachment.count()).toBe(2);
    } finally {
      await client.$disconnect();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "keeps existing work status consent without enabling project sharing",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `work_project_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-work-project-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < "20261222210000_shared_work_project"),
      );
      const { id: userId } = await insertBaselineUser(client, "sharing@example.com", "Owner");
      const workspaceId = await createTeamWorkspace(client, userId);
      const where = { workspaceId_userId: { workspaceId, userId } };
      const before = await client.workspaceMember.update({
        where,
        data: { shareWorkStatus: true },
        select: { membershipVersion: true },
      });

      await deployMigrations(schema);
      expect(
        await client.workspaceMember.findUniqueOrThrow({
          where,
          select: { membershipVersion: true, shareWorkStatus: true, shareWorkProject: true },
        }),
      ).toEqual({ ...before, shareWorkStatus: true, shareWorkProject: false });

      // With status already off, the trigger must leave the invalid update for the CHECK.
      await client.workspaceMember.update({ where, data: { shareWorkStatus: false } });
      await expect(client.$executeRaw`
        UPDATE "WorkspaceMember" SET "shareWorkStatus" = false, "shareWorkProject" = true
        WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
      `).rejects.toMatchObject({
        code: "P2010",
        meta: {
          driverAdapterError: {
            cause: {
              code: "23514",
              message: expect.stringContaining("WorkspaceMember_project_requires_status"),
            },
          },
        },
      });
    } finally {
      await client.$disconnect();
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

const projectMarksMigration = "20261228200000_project_marks";
const sessionMigration = "20261227020000_herdr_agent_sessions";

async function exerciseHerdrUpgrade(
  ownerDb: PrismaClient,
  writer: pg.Client,
  migrator: pg.Client,
  sql: string,
  scope: { workspaceId: string; userId: string; projectId: string },
) {
  const { workspaceId, userId, projectId } = scope;
  const pid = (await migrator.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const connection = vi.spyOn(database, "getDb").mockReturnValue(ownerDb);
  const auth = vi.spyOn(authorization, "requireAuth").mockResolvedValue({
    authMethod: "session",
    userId,
    sessionId: randomUUID(),
  });
  try {
    async function enroll() {
      const secret = randomBytes(32).toString("base64url");
      const { id } = await ownerDb.herdrDevice.create({
        data: {
          workspaceId,
          userId,
          credentialDigest: createHash("sha256").update(secret).digest(),
        },
        select: { id: true },
      });
      const base = herdrBaseline([randomUUID()]);
      let sequence = 0;
      async function send() {
        const body = sequence === 0 ? base : herdrSignal(base, sequence);
        const response = await intake(
          new Request("https://example.com/api/v1/herdr/intake", {
            method: "POST",
            headers: {
              authorization: `Bearer herdr1.${id}.${secret}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        );
        expect(response.status).toBe(204);
        sequence++;
      }
      await send();
      return {
        id,
        send,
        agent: {
          deviceId: id,
          streamId: base.streamId,
          agentSessionId: base.observations[0]!.agentSessionId,
        },
      };
    }
    const devices = await Promise.all([enroll(), enroll(), enroll()]);
    const heartbeat = () => Promise.all(devices.map((device) => device.send()));
    await heartbeat();
    async function changeLink() {
      const path = `${BASE_URL}/api/v1/workspaces/${workspaceId}/herdr-monitoring/associations`;
      const headers = { origin: BASE_URL, "content-type": "application/json" };
      const body = JSON.stringify({
        agent: devices[0]!.agent,
        target: { type: "project", projectId },
      });
      const created = await linkHerdr(new Request(path, { method: "POST", headers, body }), {
        params: Promise.resolve({ id: workspaceId }),
      });
      expect(created.status).toBe(201);
      const associationId = (await created.json()).data.id;
      const removed = await unlinkHerdr(
        new Request(path + "/" + associationId, { method: "DELETE", headers, body: "{}" }),
        { params: Promise.resolve({ id: workspaceId, associationId }) },
      );
      expect(removed.status).toBe(200);
    }

    // Repeat the actual DDL on the same live legacy streams. Roll back only
    // the installation between trials. Keep every accepted receipt.
    for (let trial = 0; trial < 20; trial++) {
      const spare = await enroll();
      const child = ["HerdrSubmission", "HerdrAssociation", "HerdrCoverage"][trial % 3];
      await writer.query("BEGIN");
      await writer.query(`LOCK TABLE "${child}" IN ROW EXCLUSIVE MODE`);
      const installing = migrator
        .query(trial === 19 ? sql : sql.replace(/COMMIT;\s*$/, "ROLLBACK;"))
        .then(
          () => null,
          (error: unknown) => error,
        );
      try {
        // A child conflict must go straight to sleep, without a lock wait.
        // Observe from an autocommit connection for a fresh activity snapshot.
        let waiting: { event: string; held: number } | undefined;
        await expect
          .poll(
            async () => {
              [waiting] = await ownerDb.$queryRaw<{ event: string; held: number }[]>`
            SELECT wait_event AS event,
              (SELECT count(*)::int FROM pg_locks WHERE pid = ${pid}::int
                AND locktype = 'relation' AND granted) AS held
            FROM pg_stat_activity WHERE pid = ${pid}::int
              AND (wait_event = 'PgSleep' OR wait_event_type = 'Lock')`;
              return waiting;
            },
            { interval: 15, timeout: 3000 },
          )
          .toBeDefined();
        expect(waiting).toEqual({ event: "PgSleep", held: 0 });
        await Promise.all([
          heartbeat(),
          changeLink(),
          ownerDb.herdrDevice.delete({
            where: { workspaceId, id: spare.id },
            select: { id: true },
          }),
          // Exercise a one-second conflict on each child.
          ...(trial < 3 ? [writer.query("SELECT pg_sleep(1)")] : []),
        ]);
        await heartbeat();
      } finally {
        await writer.query("COMMIT");
      }
      await Promise.all([heartbeat(), expect(installing).resolves.toBeNull()]);
      await heartbeat();
    }
    for (const device of devices) {
      expect(
        await ownerDb.herdrSubmission.count({ where: { workspaceId, deviceId: device.id } }),
      ).toBe(82);
    }
  } finally {
    auth.mockRestore();
    connection.mockRestore();
  }
}

const profileMigration = "20261227070000_herdr_profiles";

it(
  "stops the profile migration on a nonempty session table and preserves the main schema",
  { timeout: 180000 },
  async () => {
    await assertTestDatabase();
    const schema = `b3_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-b3-upgrade-"));
    const ownerDb = schemaClient(schema);
    const client = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const earlier = MIGRATIONS.filter((name) => name < profileMigration);
    const options = { env: prismaEnv(schema), timeout: 90000 };
    const migrate = (...args: string[]) =>
      run("node_modules/.bin/prisma", ["migrate", ...args], options).then(
        () => true,
        () => false,
      );
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(schema, directory, earlier);
      await client.connect();
      assertConnectedToTestDatabase(
        (await client.query("SELECT current_database() AS name")).rows[0].name,
      );
      await client.query(`SET search_path TO "${schema}"`);
      const { id: userId } = await insertBaselineUser(ownerDb, "b3@example.com", "Synthetic");
      const { id: workspaceId } = await ownerDb.workspace.create({
        data: {
          name: "Personal",
          type: "PERSONAL",
          slug: "b3",
          ownerId: userId,
          members: { create: { userId, role: "OWNER" } },
        },
      });
      const { id: deviceId } = await ownerDb.herdrDevice.create({
        data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      const state = async () =>
        (
          await client.query(`SELECT
        to_regclass('"HerdrAgentProfile"') AS profile,
        to_regprocedure('guard_herdr_profile_owner()') AS guard,
        pg_get_functiondef('mark_herdr_attention()'::regprocedure) AS intake,
        (SELECT jsonb_agg(s) FROM "HerdrAgentSession" s) AS sessions,
        (SELECT array_agg(attname ORDER BY attnum) FROM pg_attribute
          WHERE attrelid='"HerdrAgentSession"'::regclass AND attnum>0 AND NOT attisdropped) AS columns`)
        ).rows[0];
      // Commit the unexpected row while the migration waits for the exclusive lock.
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO "HerdrAgentSession" ("workspaceId","deviceId","agentSessionId","slotId",provider,"agentType","firstStreamId",ended)
        VALUES ($1,$2,gen_random_uuid(),repeat('0',64),'herdr','codex',gen_random_uuid(),true)`,
        [workspaceId, deviceId],
      );
      const before = await state();
      expect(before.sessions).toHaveLength(1);
      const deploying = migrate("deploy");
      try {
        await expect
          .poll(
            async () =>
              (
                await ownerDb.$queryRaw<
                  { waiting: boolean }[]
                >`SELECT EXISTS (SELECT FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event='PgSleep' AND query LIKE '%$locks$%'
          AND pid<>pg_backend_pid()) AS waiting`
              )[0]?.waiting,
            { timeout: 15000 },
          )
          .toBe(true);
      } finally {
        await client.query("COMMIT");
        await deploying;
      }
      expect(await deploying).toBe(false);
      // Prisma can report only the aborted transaction. Check the original SQL error too.
      const sql = await readFile(
        join("prisma/migrations", profileMigration, "migration.sql"),
        "utf8",
      );
      await expect(client.query(sql)).rejects.toMatchObject({
        code: "55000",
        message: "HerdrAgentSession must be empty before the agent profile migration",
      });
      await client.query("ROLLBACK");
      expect(await state()).toEqual(before);
      expect(await appliedMigrations(schema)).toEqual(earlier);
      expect(
        (
          await client.query(`SELECT migration_name FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL`)
        ).rows,
      ).toEqual([{ migration_name: profileMigration }]);
      expect(await migrate("status")).toBe(false);
      // Only the synthetic row in this disposable schema can be removed here.
      expect(
        (await client.query('DELETE FROM "HerdrAgentSession" WHERE "deviceId"=$1', [deviceId]))
          .rowCount,
      ).toBe(1);
      expect(await ownerDb.herdrAgentSession.count()).toBe(0);
      expect(await migrate("resolve", "--rolled-back", profileMigration)).toBe(true);
      await deployMigrations(schema);
      expect(await migrate("status")).toBe(true);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
      const columns = await client.query(`SELECT attname,attnotnull,atthasdef FROM pg_attribute
        WHERE attrelid='"HerdrAgentSession"'::regclass AND attname IN ('firstAcceptedAt','firstBaselineAt') ORDER BY attname`);
      expect(columns.rows).toEqual(
        ["firstAcceptedAt", "firstBaselineAt"].map((attname) => ({
          attname,
          attnotnull: true,
          atthasdef: false,
        })),
      );
    } finally {
      await Promise.all([client.end(), ownerDb.$disconnect()]);
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "keeps a legacy link and accepts the legacy writer on both sides of the session migration",
  { timeout: 180000 },
  async () => {
    await assertTestDatabase();
    const schema = `b2_upgrade_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-b2-upgrade-"));
    const ownerDb = schemaClient(schema);
    const writer = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const migrator = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const migration = sessionMigration;
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        // The current association writer reads project details on both legacy Herdr schemas.
        MIGRATIONS.filter((name) => name < migration || name === projectMarksMigration),
      );
      const { id: userId } = await insertBaselineUser(ownerDb, "b2@example.com", "Synthetic");
      const { id: workspaceId } = await ownerDb.workspace.create({
        data: {
          name: "Personal",
          type: "PERSONAL",
          slug: "b2",
          ownerId: userId,
          members: { create: { userId, role: "OWNER" } },
        },
      });
      const { id: deviceId } = await ownerDb.herdrDevice.create({
        data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      const { id: projectId } = await ownerDb.project.create({
        data: { workspaceId, name: "Test", creationKey: randomUUID() },
      });
      for (const client of [writer, migrator]) {
        await client.connect();
        assertConnectedToTestDatabase(
          (await client.query("SELECT current_database() AS name")).rows[0].name,
        );
        await client.query(`SET search_path TO "${schema}"`);
      }
      const base = herdrBaseline([randomUUID()]);
      const append = async (sequence: number) => {
        const result = await writer.query(
          `INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline")
        VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,$6,decode(repeat('00',32),'hex'),$7,false)`,
          [
            workspaceId,
            deviceId,
            base.streamId,
            sequence,
            sequence ? "heartbeat" : "baseline",
            sequence ? new Date() : base.sentAt,
            JSON.stringify(sequence ? [] : base.observations),
          ],
        );
        expect(result.rowCount).toBe(1);
      };
      await append(0);
      await append(1);
      const link = await ownerDb.herdrAssociation.create({
        select: { id: true },
        data: {
          workspaceId,
          userId,
          deviceId,
          streamId: base.streamId,
          agentSessionId: base.observations[0]!.agentSessionId,
          projectId,
        },
      });
      const sql = await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8");
      // Pause before and after the legacy receipt INSERT. Inspect the locks
      // just after the DO block, before any DDL could take them again.
      const ddl = sql.indexOf('CREATE TABLE "HerdrAgentSession"');
      expect(ddl).toBeGreaterThan(0);
      for (const sequence of [2, 3]) {
        await writer.query("BEGIN");
        await writer.query('SELECT id FROM "HerdrDevice" WHERE id=$1 FOR UPDATE', [deviceId]);
        if (sequence === 3) await append(sequence);
        const installing = migrator.query(sql.slice(0, ddl));
        try {
          await expect
            .poll(
              async () =>
                (
                  await writer.query(`SELECT EXISTS (SELECT FROM pg_locks
              WHERE relation = '"HerdrDevice"'::regclass AND mode = 'AccessExclusiveLock'
                AND NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`)
                ).rows[0].waiting,
              { timeout: 1500, interval: 25 },
            )
            .toBe(true);
          if (sequence === 2) await append(sequence);
        } finally {
          await writer.query("COMMIT");
          await installing;
        }
        const locks =
          await migrator.query(`SELECT relation::regclass::text AS name,mode FROM pg_locks
          WHERE pid=pg_backend_pid() AND granted AND relation IN
            ('"HerdrDevice"'::regclass,'"HerdrSubmission"'::regclass,'"HerdrAssociation"'::regclass,'"HerdrCoverage"'::regclass)`);
        expect(locks.rows).toEqual(
          expect.arrayContaining([
            { name: '"HerdrDevice"', mode: "AccessExclusiveLock" },
            { name: '"HerdrSubmission"', mode: "AccessExclusiveLock" },
            { name: '"HerdrAssociation"', mode: "ShareRowExclusiveLock" },
            { name: '"HerdrCoverage"', mode: "AccessExclusiveLock" },
          ]),
        );
        await migrator.query(sql.slice(ddl).replace(/COMMIT;\s*$/, "ROLLBACK;"));
      }
      await exerciseHerdrUpgrade(ownerDb, writer, migrator, sql, {
        workspaceId,
        userId,
        projectId,
      });
      await append(4);
      expect(await ownerDb.herdrSubmission.count({ where: { workspaceId, deviceId } })).toBe(5);
      expect(await ownerDb.herdrSubmission.count()).toBe(5 + 3 * 82);
      expect(await ownerDb.herdrAgentSession.count()).toBe(0);
      // Keep legacy traffic active while the profile migration waits for the empty table.
      const durable = herdrBaseline([randomUUID()], new Date(Date.now() - 1000).toISOString());
      durable.observations[0]!.slotId = "b".repeat(64);
      const oldDevice = await ownerDb.herdrDevice.create({
        data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      const sendOld = async (sequence: number, status?: "working" | "done" | "blocked") => {
        const sentAt = sequence ? new Date().toISOString() : durable.sentAt;
        const change =
          status && herdrObservation(durable, durable.observations[0]!, sequence, status, sentAt);
        const saved = await writer.query(
          `INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions")
        VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,$6,decode(repeat('00',32),'hex'),$7,false,$8)`,
          [
            workspaceId,
            oldDevice.id,
            durable.streamId,
            sequence,
            change ? "observations" : sequence ? "heartbeat" : "baseline",
            sentAt,
            JSON.stringify(change ? change.observations : sequence ? [] : durable.observations),
            sequence === 0,
          ],
        );
        expect(saved.rowCount).toBe(1);
      };

      const profiles = await readFile(
        join("prisma/migrations", profileMigration, "migration.sql"),
        "utf8",
      );
      const pid = (await migrator.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await writer.query("BEGIN");
      await writer.query('LOCK TABLE "HerdrAgentSession" IN ACCESS SHARE MODE');
      const installing = migrator.query(profiles);
      try {
        await expect
          .poll(
            async () =>
              (
                await ownerDb.$queryRaw<{ held: number }[]>`
        SELECT count(*)::int AS held FROM pg_locks WHERE pid=${pid}::int AND locktype='relation' AND granted
        HAVING EXISTS (SELECT FROM pg_stat_activity WHERE pid=${pid}::int AND wait_event='PgSleep')`
              )[0]?.held,
            { interval: 15, timeout: 3000 },
          )
          .toBe(0);
        await append(5);
      } finally {
        await writer.query("COMMIT");
        await installing;
      }
      expect(await ownerDb.herdrAgentSession.count()).toBe(0);
      await sendOld(0);
      const before = await ownerDb.herdrSubmission.findFirstOrThrow({
        where: { deviceId: oldDevice.id, sequence: 0 },
      });
      let sequence = 1;
      for (const migration of [
        "20261227071000_herdr_live_profile",
        "20261227072000_herdr_profile_history",
        "20261227073000_herdr_slot_history",
      ]) {
        const index = await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8");
        expect(index.trim()).toMatch(/^CREATE (UNIQUE )?INDEX CONCURRENTLY [^;]+;$/);
        await Promise.all([migrator.query(index), sendOld(sequence++)]);
      }
      await sendOld(sequence);
      expect(await ownerDb.herdrAgentSession.findMany()).toMatchObject([
        {
          agentSessionId: durable.observations[0]!.agentSessionId,
          releasedAt: null,
          firstAcceptedAt: before.receivedAt,
          firstBaselineAt: before.sentAt,
          profileId: null,
          assignmentRevision: 0,
          suggestionDismissed: false,
        },
      ]);
      expect(await ownerDb.herdrSubmission.count({ where: { deviceId: oldDevice.id } })).toBe(
        sequence + 1,
      );
      await migrator.query(
        await readFile(
          "prisma/migrations/20261227120000_herdr_session_links/migration.sql",
          "utf8",
        ),
      );
      await sendOld(++sequence, "done");
      await writer.query("SELECT pg_sleep(0.005)");
      await sendOld(++sequence, "working");
      const receipts = () =>
        ownerDb.herdrSubmission.findMany({
          where: { deviceId: oldDevice.id, sequence: { lte: sequence } },
          orderBy: { sequence: "asc" },
        });
      const original = await receipts();
      const sqlTurns = await readFile(
        "prisma/migrations/20261227130000_herdr_finished_turns/migration.sql",
        "utf8",
      );
      // Queue a previous-version insert while the migration holds the table lock.
      const commit = sqlTurns.lastIndexOf("COMMIT;");
      await migrator.query(sqlTurns.slice(0, commit));
      await Promise.all([sendOld(sequence + 1, "done"), migrator.query(sqlTurns.slice(commit))]);
      expect(await receipts()).toEqual(original);
      expect(
        (
          await writer.query(
            'SELECT sequence,"finishedPositions" FROM "HerdrSubmission" WHERE "deviceId"=$1 ORDER BY sequence',
            [oldDevice.id],
          )
        ).rows,
      ).toEqual([
        ...original.map(({ sequence }) => ({ sequence, finishedPositions: [] })),
        { sequence: sequence + 1, finishedPositions: [1] },
      ]);
      await sendOld(sequence + 2, "blocked");
      expect(
        await ownerDb.herdrAgentState.findFirst({ where: { deviceId: oldDevice.id } }),
      ).toMatchObject({ attentionReceiptId: expect.any(String) });
      const alertsSql = await readFile(
        "prisma/migrations/20261227140000_herdr_alerts/migration.sql",
        "utf8",
      );
      const end = alertsSql.lastIndexOf("COMMIT;");
      await migrator.query(alertsSql.slice(0, end));
      await Promise.all([sendOld(sequence + 3, "working"), migrator.query(alertsSql.slice(end))]);
      expect(await ownerDb.herdrAlert.count()).toBe(0);
      await sendOld(sequence + 4, "blocked");
      await writer.query("SELECT pg_sleep(0.005)");
      await sendOld(sequence + 5, "working");
      expect(await ownerDb.herdrAlert.findMany()).toMatchObject([
        { kind: "attention", resolvedAt: expect.any(Date) },
      ]);
      const history = await readFile(
        "prisma/migrations/20261227150000_herdr_history/migration.sql",
        "utf8",
      );
      await migrator.query(history);
      expect(await receipts()).toEqual(original);
      expect(await ownerDb.herdrHistoryDay.count()).toBe(0);
      // The former writer still sends only receipt columns.
      await sendOld(sequence + 6, "working");
      expect(await ownerDb.herdrSubmission.count({ where: { deviceId: oldDevice.id } })).toBe(
        original.length + 6,
      );
      const result = await getHerdrMonitoringForUpgrade();
      expect(result.associations).toMatchObject([
        { id: link.id, agent: { deviceId, streamId: base.streamId } },
      ]);
      async function getHerdrMonitoringForUpgrade() {
        const mock = vi.spyOn(database, "getDb").mockReturnValue(ownerDb);
        try {
          return await getHerdrMonitoring(
            { authMethod: "session", userId, sessionId: randomUUID() },
            workspaceId,
          );
        } finally {
          mock.mockRestore();
        }
      }
    } finally {
      await Promise.all([writer.end(), migrator.end(), ownerDb.$disconnect()]);
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "stops a blocked Herdr upgrade after 20 seconds and recovers the Prisma ledger",
  { timeout: 180000 },
  async () => {
    await assertTestDatabase();
    const schema = `b2_timeout_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-b2-timeout-"));
    const blocker = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
    const direct = new pg.Client({
      ...poolConfig(process.env.TEST_DATABASE_URL!),
      query_timeout: 35000,
    });
    const options = { env: prismaEnv(schema), timeout: 90000 };
    const deploy = () => run("node_modules/.bin/prisma", ["migrate", "deploy"], options);
    const earlier = MIGRATIONS.filter((name) => name < sessionMigration);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(schema, directory, earlier);
      const sql = await readFile(
        join("prisma/migrations", sessionMigration, "migration.sql"),
        "utf8",
      );
      for (const client of [blocker, direct]) {
        await client.connect();
        assertConnectedToTestDatabase(
          (await client.query("SELECT current_database() AS name")).rows[0].name,
        );
        await client.query(`SET search_path TO "${schema}"`);
      }
      await blocker.query("BEGIN");
      await blocker.query(`LOCK TABLE "${schema}"."HerdrDevice" IN ROW SHARE MODE`);
      const started = performance.now();
      try {
        // Both clients encounter the same held lock. Prisma can mask the
        // original server error when it tries to record the aborted transaction.
        const [failure, prismaFailed] = await Promise.all([
          direct.query(sql).then(
            () => null,
            (error: pg.DatabaseError) => ({
              code: error.code,
              message: error.message,
              elapsed: performance.now() - started,
            }),
          ),
          deploy().then(
            () => false,
            (error: { stderr: string }) =>
              error.stderr.includes("current transaction is aborted") ||
              error.stderr.includes("P3018"),
          ),
        ]);
        expect(failure).toMatchObject({
          code: "55P03",
          message:
            "Could not lock the Herdr device, submission, association and coverage tables within 20 seconds",
        });
        expect(failure!.elapsed).toBeGreaterThanOrEqual(20000);
        expect(failure!.elapsed).toBeLessThan(25000);
        expect(prismaFailed).toBe(true);
      } finally {
        await direct.query("ROLLBACK");
        await blocker.query("ROLLBACK");
      }
      expect(await appliedMigrations(schema)).toEqual(earlier);
      expect(
        (
          await blocker.query(
            `SELECT table_name FROM information_schema.columns
      WHERE table_schema=$1 AND (table_name='HerdrAgentSession'
        OR (table_name='HerdrDevice' AND column_name='storedSessions')
        OR (table_name='HerdrCoverage' AND column_name='carryUntil')
        OR (table_name='HerdrSubmission' AND column_name IN ('baselineAttention','durableSessions','endedSessionIds')))`,
            [schema],
          )
        ).rows,
      ).toEqual([]);
      const refused = await deploy().then(
        () => false,
        (error: { stderr: string }) => error.stderr.includes("P3009"),
      );
      expect(refused).toBe(true);
      const resolved = await run(
        "node_modules/.bin/prisma",
        ["migrate", "resolve", "--rolled-back", sessionMigration],
        options,
      ).then(
        () => true,
        () => false,
      );
      expect(resolved).toBe(true);
      await deployMigrations(schema);
      expect(await appliedMigrations(schema)).toEqual(MIGRATIONS);
    } finally {
      await Promise.all([blocker.end(), direct.end()]);
      await assertTestDatabase();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

// The previous server clears the timer before it writes the session and its intervals.
// It does not send taskId or description in any of these statements.
async function previousTimerStop(client: PrismaClient, mode: "web" | "terminal" | "removal") {
  const owner = await insertBaselineUser(client, mode + "@example.com", mode);
  const member =
    mode === "removal"
      ? await insertBaselineUser(client, "departing@example.com", "Departing")
      : null;
  const workspaceId = member
    ? await createTeamWorkspace(client, owner.id, [{ userId: member.id, role: "MEMBER" }])
    : (await ensurePersonalWorkspace(owner.id, client)).workspaceId;
  const project = (name: string) =>
    client.project.create({
      data: { workspaceId, name, creationKey: randomUUID() },
    });
  const { id: projectId } = await project("First");
  const other = await project("Second");
  const { id: taskId } = await client.task.create({
    data: { workspaceId, projectId, title: "Work", type: "FEATURE", creationKey: randomUUID() },
  });
  const startsAt = new Date("2025-01-03T08:00:00Z");
  const endsAt = new Date("2025-01-03T08:01:00Z");
  const timer = {
    workspaceId,
    projectId,
    taskId,
    description: "Current run",
    revision: 1,
    runningSince: startsAt,
    lastTransitionAt: startsAt,
  };
  if (member) await client.teamProjectTimer.create({ data: { ...timer, userId: member.id } });
  else await client.projectTimer.create({ data: timer });
  const table = member ? Prisma.sql`"TeamProjectTimer"` : Prisma.sql`"ProjectTimer"`;
  const where = Prisma.sql`WHERE "workspaceId" = ${workspaceId}::uuid`;
  const read = () =>
    client.$queryRaw`SELECT "projectId","taskId",description FROM ${table} ${where}`;
  // A repeated project value must preserve both details.
  await client.$executeRaw`UPDATE ${table} SET "projectId"="projectId" ${where}`;
  expect(await read()).toEqual([{ projectId, taskId, description: timer.description }]);
  // One changed field means that the writer supplied new details.
  await client.$executeRaw`UPDATE ${table} SET "projectId"=${other.id}::uuid, "taskId"=NULL ${where}`;
  expect(await read()).toEqual([
    { projectId: other.id, taskId: null, description: timer.description },
  ]);
  await client.$executeRaw`UPDATE ${table} SET "projectId"=${projectId}::uuid, description='New' ${where}`;
  expect(await read()).toEqual([{ projectId, taskId: null, description: "New" }]);
  await client.$executeRaw`UPDATE ${table} SET "taskId"=${taskId}::uuid ${where}`;
  await client.$executeRaw`UPDATE ${table} SET "projectId"=${other.id}::uuid,
    "runningSince"=${startsAt}, "lastTransitionAt"=${startsAt}, revision=revision+1 ${where}`;
  expect(await read()).toEqual([{ projectId: other.id, taskId: null, description: null }]);
  await client.$executeRaw`UPDATE ${table} SET "projectId"=${projectId}::uuid,
    "taskId"=${taskId}::uuid, description='Current run',revision=revision+1 ${where}`;
  expect(await read()).toEqual([{ projectId, taskId, description: timer.description }]);
  const startRequestKey = randomUUID();
  await client.projectTimerRequest.create({
    data: {
      workspaceId,
      projectId,
      requestKey: startRequestKey,
      inputRevision: 2,
      action: "start",
      timerUserId: member?.id ?? null,
      memberRequestKey: member ? randomUUID() : null,
    },
  });
  const id = uuidv7();
  await client.$transaction(async (tx) => {
    expect(
      await tx.$executeRaw`UPDATE ${table} SET "projectId"=NULL, "runningSince"=NULL,
      "lastTransitionAt"=NULL,revision=revision+1 ${where}`,
    ).toBe(1);
    await tx.$executeRaw`INSERT INTO "CompletedTimerSession" (id,"workspaceId","projectId","startRequestKey","stoppedAt")
      VALUES (${id}::uuid,${workspaceId}::uuid,${projectId}::uuid,${startRequestKey}::uuid,${endsAt})`;
    await tx.$executeRaw`INSERT INTO "TimeEntry"
      (id,"workspaceId","projectId","creationKey","startsAt","endsAt","updatedAt",billable,"completedSessionId","timerUserId")
      VALUES (${uuidv7()}::uuid,${workspaceId}::uuid,${projectId}::uuid,${randomUUID()}::uuid,
      ${startsAt},${endsAt},now(),false,${id}::uuid,${member?.id ?? null}::uuid)`;
    if (member)
      await tx.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId, userId: member.id } },
      });
    else
      await tx.projectTimerRequest.create({
        data: {
          workspaceId,
          requestKey: randomUUID(),
          action: "stop",
          inputRevision: 3,
          billable: false,
          terminalProjectId: mode === "terminal" ? projectId : null,
        },
      });
  });
  expect(await read()).toEqual([{ projectId: null, taskId: null, description: null }]);
  expect(
    await client.completedTimerSession.findUniqueOrThrow({
      where: { id },
      include: { entries: true },
    }),
  ).toMatchObject({
    taskId: null,
    description: null,
    entries: [{ startsAt, endsAt, timerUserId: member?.id ?? null }],
  });
}

it(
  "keeps a filled timer history unlinked and permits previous timer writes",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `entry_session_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-session-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < "20261228090000_time_entry_session"),
      );
      const project = async (label: string) => {
        const user = await insertBaselineUser(client, label + "@example.com", label);
        const { workspaceId } = await ensurePersonalWorkspace(user.id, client);
        return client.project.create({
          data: { workspaceId, name: label, creationKey: randomUUID() },
          omit: projectMarkColumns,
        });
      };
      const first = await project("First");
      const { workspaceId, id: projectId } = first;
      const second = await client.project.create({
        data: { workspaceId, name: "Second", creationKey: randomUUID() },
        omit: projectMarkColumns,
      });
      const foreign = await project("Foreign");
      const previousStop = async (inputRevision: number) => {
        const startRequestKey = randomUUID();
        const stoppedAt = new Date(Date.UTC(2025, 0, 1, inputRevision + 1));
        await client.projectTimerRequest.create({
          data: {
            workspaceId,
            projectId,
            requestKey: startRequestKey,
            action: "start",
            inputRevision,
          },
        });
        await client.$executeRaw`INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt","updatedAt",billable)
        VALUES (${uuidv7()}::uuid,${workspaceId}::uuid,${projectId}::uuid,${randomUUID()}::uuid,${new Date(+stoppedAt - 60000)},${stoppedAt},now(),false)`;
        const session = await insertPreviousSession(
          client,
          workspaceId,
          projectId,
          startRequestKey,
          stoppedAt,
        );
        await client.projectTimerRequest.create({
          data: {
            workspaceId,
            requestKey: randomUUID(),
            action: "stop",
            inputRevision: inputRevision + 1,
            billable: false,
          },
        });
        return session;
      };
      const session = await previousStop(0);
      await client.projectTimer.create({
        data: { workspaceId, revision: 2 },
        select: { workspaceId: true },
      });
      await deployMigrations(schema);
      await previousStop(2);
      expect(await client.completedTimerSession.findMany()).toMatchObject(
        [0, 1].map(() => ({ taskId: null, description: null, revision: 0 })),
      );
      // Simulate the former writer on the expanded schema.
      const legacyStart =
        () => client.$executeRaw`UPDATE "ProjectTimer" SET "projectId"=${projectId}::uuid,
        "runningSince"=date_trunc('second',now()), "lastTransitionAt"=date_trunc('second',now()),revision=revision+1`;
      const legacyStop = () => client.$executeRaw`UPDATE "ProjectTimer" SET "projectId"=NULL,
        "runningSince"=NULL,"lastTransitionAt"=NULL,revision=revision+1`;
      await legacyStart();
      await legacyStop();
      await legacyStart();
      await client.projectTimer.update({
        where: { workspaceId },
        data: { description: "Previous run" },
      });
      await legacyStop();
      expect(await client.projectTimer.findUnique({ where: { workspaceId } })).toMatchObject({
        projectId: null,
        taskId: null,
        description: null,
      });
      for (const description of ["", " ", " padded", "trailing ", "a\nb", "a\u202eb"]) {
        await expect(
          client.$executeRaw`UPDATE "TimeEntry" SET description=${description}`,
        ).rejects.toThrow("TimeEntry_description_check");
      }
      expect(await client.timeEntry.findMany({ select: { completedSessionId: true } })).toEqual([
        { completedSessionId: null },
        { completedSessionId: null },
      ]);
      expect(
        await client.$queryRaw`SELECT convalidated, indisvalid FROM pg_constraint, pg_index
      WHERE conrelid='"TimeEntry"'::regclass AND conname='TimeEntry_session_fkey'
        AND indexrelid='"TimeEntry_session_idx"'::regclass`,
      ).toEqual([{ convalidated: true, indisvalid: true }]);
      for (const other of [second, foreign]) {
        await expect(
          client.timeEntry.create({
            data: {
              workspaceId: other.workspaceId,
              projectId: other.id,
              completedSessionId: session.id,
              creationKey: randomUUID(),
              startsAt: new Date("2025-01-03T00:00:00Z"),
              endsAt: new Date("2025-01-03T00:01:00Z"),
            },
          }),
        ).rejects.toMatchObject({ code: "P2003" });
      }
      for (const mode of ["web", "terminal", "removal"] as const) {
        await previousTimerStop(client, mode);
      }
    } finally {
      await client.$disconnect();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "preserves every existing invoice field and permits previous invoice writes",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `due_date_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-invoice-upgrade-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < "20261228170000_invoice_due_date"),
      );
      const user = await insertBaselineUser(client, "invoice@example.com", "Invoice owner");
      const { workspaceId } = await ensurePersonalWorkspace(user.id, client);
      const project = await client.project.create({
        data: { workspaceId, name: "Project", creationKey: randomUUID() },
        omit: projectMarkColumns,
      });
      const create = () =>
        client.invoice.create({
          data: {
            workspaceId,
            projectId: project.id,
            projectName: project.name,
            clientId: randomUUID(),
            clientName: "Client",
            currency: "EUR",
            total: "1",
            lines: {
              create: {
                sourceEntryId: randomUUID(),
                sourceRevision: 0,
                amount: "1",
                durationSeconds: 3600n,
                startsAt: new Date("2025-01-01T00:00Z"),
                endsAt: new Date("2025-01-01T01:00Z"),
                rateBreakdown: [{ hourlyRate: "1.0000", billableSeconds: 3600, amount: "1.00" }],
              },
            },
          },
          select: { id: true },
        });
      const finalize = (id: string, number: bigint) =>
        client.invoice.update({
          where: { id },
          data: { number, finalizedAt: new Date("2025-02-01T01:00Z") },
          select: { id: true },
        });
      const draft = await create();
      const saved = await create();
      await finalize(saved.id, 1n);
      const before = await client.invoice.findMany({
        omit: { dueDate: true },
        include: { lines: { omit: { text: true } } },
        orderBy: { id: "asc" },
      });
      await deployMigrations(schema);
      const upgraded = before.map((row) => ({
        ...row,
        dueDate: null,
        lines: row.lines.map((line) => ({ ...line, text: null })),
      }));
      expect(
        await client.$queryRaw`
        SELECT conname, convalidated FROM pg_constraint
        WHERE connamespace = ${schema}::regnamespace
          AND conname IN ('Invoice_dueDate_range_check', 'InvoiceLine_text_check')
        ORDER BY conname COLLATE "C"
      `,
      ).toEqual([
        { conname: "InvoiceLine_text_check", convalidated: true },
        { conname: "Invoice_dueDate_range_check", convalidated: true },
      ]);
      expect(
        await client.invoice.findMany({ include: { lines: true }, orderBy: { id: "asc" } }),
      ).toEqual(upgraded);
      await client.invoice.delete({ where: { id: draft.id }, select: { id: true } });
      const next = await create();
      await finalize(next.id, 2n);
      expect(await client.invoiceLine.findMany({ where: { invoiceId: next.id } })).toMatchObject([
        { text: null },
      ]);
      await client.invoicePayment.create({
        data: {
          workspaceId,
          invoiceId: next.id,
          amount: "1",
          requestId: randomUUID(),
          paymentDate: new Date("2025-02-02"),
        },
      });
      expect(await client.invoice.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({
        number: 2n,
        dueDate: null,
      });
      expect(
        await client.invoice.findUniqueOrThrow({
          where: { id: saved.id },
          include: { lines: true },
        }),
      ).toEqual(upgraded.find((row) => row.id === saved.id));
    } finally {
      await client.$disconnect();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it(
  "adds project marks without changing existing rows and permits previous project writes",
  { timeout: 180_000 },
  async () => {
    await assertTestDatabase();
    const schema = `project_marks_${randomBytes(6).toString("hex")}`;
    const directory = await mkdtemp(join(tmpdir(), "devws-project-marks-"));
    const client = schemaClient(schema);
    try {
      await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await deployBaseline(
        schema,
        directory,
        MIGRATIONS.filter((name) => name < projectMarksMigration),
      );
      const user = await insertBaselineUser(client, "marks@example.com", "Owner");
      const { workspaceId } = await ensurePersonalWorkspace(user.id, client);
      const create = () =>
        client.project.create({
          data: { workspaceId, name: "Original", creationKey: randomUUID() },
          omit: projectMarkColumns,
        });
      const before = await create();
      await deployMigrations(schema);
      expect(await client.project.findUnique({ where: { id: before.id } })).toEqual({
        ...before,
        color: null,
        icon: null,
      });
      expect(
        await client.$queryRaw`
        SELECT conname, convalidated FROM pg_constraint
        WHERE connamespace = ${schema}::regnamespace
          AND conname IN ('Project_color_check', 'Project_icon_check')
        ORDER BY conname COLLATE "C"
      `,
      ).toEqual([
        { conname: "Project_color_check", convalidated: true },
        { conname: "Project_icon_check", convalidated: true },
      ]);

      const { id } = await create();
      for (const [revision, change] of [
        { name: "Renamed" },
        { archivedAt: new Date() },
      ].entries()) {
        const updated = await client.project.updateManyAndReturn({
          where: { workspaceId, id, revision, archivedAt: null },
          data: { ...change, revision: { increment: 1 } },
          select: { id: true, name: true, archivedAt: true, revision: true },
        });
        expect(updated).toEqual([
          { id, name: "Renamed", archivedAt: change.archivedAt ?? null, revision: revision + 1 },
        ]);
      }
      expect(
        await client.project.findUnique({ where: { id }, select: projectMarkColumns }),
      ).toEqual({ color: null, icon: null });
    } finally {
      await client.$disconnect();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
