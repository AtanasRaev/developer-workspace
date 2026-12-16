import type { Client } from "pg";

export class RoleError extends Error {}

export const runtime = "devws_app_runtime";

const teamTimerOverlap =
  "public.time_entry_overlaps_team_project_timer(uuid,uuid,timestamptz,timestamptz)";
export const appCallableRoutines = [
  "public.time_entry_overlaps_project_timer(uuid,timestamptz,timestamptz)",
  teamTimerOverlap,
];
export const appRoutines = [
  "public.guard_project_archive_with_timer()",
  ...appCallableRoutines,
  "public.guard_time_entry_with_timer()",
  "public.guard_time_entry_price_coverage()",
];
export const appSearchPath = "pg_catalog, public, pg_temp";
const appTables = {
  Account: "SELECT, INSERT",
  AccountEmailVerification: "SELECT, INSERT, UPDATE, DELETE",
  CompletedTimerSession: "SELECT, INSERT",
  CompletedTimerSessionPullRequest: "SELECT, INSERT, UPDATE",
  ExternalReport: "SELECT, INSERT",
  GitHubPullRequestMerge: "SELECT",
  HerdrAgentState: "SELECT",
  HerdrAssociation: "SELECT, DELETE",
  HerdrCoverage: "SELECT",
  Invoice: "SELECT, INSERT, DELETE",
  InvoiceLine: "SELECT, INSERT",
  InvoicePayment: "SELECT, INSERT",
  InvoicePaymentReversal: "SELECT, INSERT",
  Project: "SELECT, INSERT, UPDATE",
  Client: "SELECT, INSERT",
  ProjectGitHubRepository: "SELECT, INSERT, UPDATE",
  ProjectRate: "SELECT, INSERT",
  ProjectRepositoryLink: "SELECT, INSERT, UPDATE",
  ProjectTerminalToken: "SELECT, INSERT, UPDATE",
  ProjectTimer: "SELECT, INSERT, UPDATE",
  ProjectTimerRequest: "SELECT, INSERT",
  ProjectTimerSegment: "SELECT, INSERT, DELETE",
  RateLimit: "SELECT, INSERT, UPDATE, DELETE",
  ReceivedReport: "SELECT",
  ReportNotification: "SELECT",
  Session: "SELECT, INSERT, UPDATE, DELETE",
  Task: "SELECT, INSERT, UPDATE",
  TaskPullRequestLink: "SELECT, INSERT, UPDATE",
  TeamInvitation: "SELECT, INSERT",
  TeamProjectTimer: "SELECT, INSERT, UPDATE",
  TeamProjectTimerSegment: "SELECT, INSERT, DELETE",
  TeamTaskAssignment: "SELECT, INSERT, UPDATE, DELETE",
  TimeEntry: "SELECT, INSERT, UPDATE",
  TimeEntryPriceSegment: "SELECT, INSERT, DELETE",
  User: "SELECT, INSERT, UPDATE",
  UserPreferences: "SELECT, INSERT",
  Workspace: "SELECT, INSERT",
  WorkspaceMember: "SELECT, INSERT, UPDATE, DELETE",
};

export type Grant = { table: string; privilege: string; columns?: string[] };

export const runtimeGrants: Grant[] = [
  ...Object.entries(appTables).flatMap(([table, privileges]) =>
    privileges.split(", ").map((privilege) => ({ table, privilege })),
  ),
  {
    table: "HerdrDevice",
    privilege: "SELECT",
    columns: [
      "id",
      "workspaceId",
      "userId",
      "credentialDigest",
      "createdAt",
      "revokedAt",
      "freshAt",
      "needsBaseline",
      "streamId",
      "sequence",
    ],
  },
  {
    table: "HerdrDevice",
    privilege: "INSERT",
    columns: ["workspaceId", "userId", "credentialDigest"],
  },
  { table: "HerdrDevice", privilege: "UPDATE", columns: ["revokedAt"] },
  {
    table: "HerdrSubmission",
    privilege: "SELECT",
    columns: [
      "id",
      "workspaceId",
      "deviceId",
      "submissionId",
      "digest",
      "kind",
      "streamId",
      "sequence",
      "sentAt",
      "receivedAt",
      "gapBeforeBaseline",
      "attentionPositions",
      "observations",
    ],
  },
  {
    table: "HerdrSubmission",
    privilege: "INSERT",
    columns: [
      "workspaceId",
      "deviceId",
      "submissionId",
      "streamId",
      "sequence",
      "kind",
      "sentAt",
      "digest",
      "observations",
      "gapBeforeBaseline",
    ],
  },
  {
    table: "HerdrAssociation",
    privilege: "INSERT",
    columns: [
      "workspaceId",
      "userId",
      "deviceId",
      "streamId",
      "agentSessionId",
      "projectId",
      "taskId",
      "workSessionId",
    ],
  },
  { table: "Workspace", privilege: "UPDATE", columns: ["name", "ownerId"] },
  { table: "Client", privilege: "UPDATE", columns: ["name", "updatedAt"] },
  { table: "Invoice", privilege: "UPDATE", columns: ["number", "finalizedAt"] },
  { table: "TeamInvitation", privilege: "UPDATE", columns: ["acceptedAt", "revokedAt"] },
];

export function identifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

export async function grantTables(db: Client, role: string, grants: Grant[]) {
  const statements = grants.map(({ table, privilege, columns }) => {
    const columnList = columns ? ` (${columns.map(identifier).join(", ")})` : "";
    return `GRANT ${privilege}${columnList} ON public.${identifier(table)} TO ${role}`;
  });
  await db.query(statements.join(";\n"));
}

export async function checkTableGrants(db: Client, role: string, grants: Grant[]) {
  const { rows } = await db.query<{ safe: boolean }>(
    `WITH expected AS (
      SELECT * FROM jsonb_to_recordset($2::jsonb) AS grant_needed("table" text, privilege text, columns text[])
    ), relations AS (
      SELECT c.oid, c.relname, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND c.relkind IN ('r', 'v', 'm', 'f', 'p')
    ), operations(privilege, column_privilege) AS (
      VALUES ('SELECT', true), ('INSERT', true), ('UPDATE', true), ('REFERENCES', true),
             ('DELETE', false), ('TRUNCATE', false), ('TRIGGER', false), ('MAINTAIN', false)
    )
    SELECT
      NOT EXISTS (SELECT FROM expected e WHERE NOT EXISTS (
        SELECT FROM relations r WHERE r.nspname = 'public' AND r.relname = e."table"
      ))
      AND NOT EXISTS (
        SELECT FROM relations r CROSS JOIN operations o
        LEFT JOIN expected e ON r.nspname = 'public' AND r.relname = e."table" AND o.privilege = e.privilege
        WHERE has_table_privilege($1, r.oid, o.privilege || ' WITH GRANT OPTION')
          OR has_table_privilege($1, r.oid, o.privilege) <> (e.privilege IS NOT NULL AND e.columns IS NULL)
          OR CASE WHEN o.column_privilege THEN EXISTS (
            SELECT FROM pg_attribute a
            WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND (
              has_column_privilege($1, r.oid, a.attnum, o.privilege || ' WITH GRANT OPTION')
              OR has_column_privilege($1, r.oid, a.attnum, o.privilege)
                <> (e.privilege IS NOT NULL AND (e.columns IS NULL OR a.attname = ANY(e.columns)))
            )
          ) ELSE false END
      ) AS safe`,
    [role, JSON.stringify(grants)],
  );
  if (!rows[0]?.safe) throw new RoleError("unexpected_table_privileges");
}

export async function createAppRuntimeRole(db: Client) {
  await db.query("SET LOCAL createrole_self_grant = ''");
  await db.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${runtime}') THEN
      CREATE ROLE ${runtime} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;
  END $$`);
}

export async function grantAppRuntime(db: Client, database: string) {
  for (const signature of appRoutines) {
    await db.query(`ALTER FUNCTION ${signature} SET search_path = ${appSearchPath}`);
  }
  await db.query(`GRANT CONNECT ON DATABASE ${identifier(database)} TO ${runtime};
    GRANT USAGE ON SCHEMA public TO ${runtime};
    GRANT EXECUTE ON FUNCTION ${teamTimerOverlap} TO ${runtime}`);
  await grantTables(db, runtime, runtimeGrants);
  await checkTableGrants(db, runtime, runtimeGrants);
}
