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
  "public.clear_previous_timer_details()",
  "public.guard_project_archive_with_timer()",
  ...appCallableRoutines,
  "public.guard_time_entry_with_timer()",
  "public.guard_time_entry_price_coverage()",
];
export const appSearchPath = "pg_catalog, public, pg_temp";
const appTables = {
  Account: "SELECT, INSERT",
  AuthEmailToken: "SELECT, INSERT, UPDATE, DELETE",
  AccountEmailVerification: "SELECT, INSERT, UPDATE, DELETE",
  BillingCustomer: "SELECT, INSERT",
  BillingSubscription: "SELECT, INSERT",
  CompletedTimerSession: "SELECT, INSERT",
  CompletedTimerSessionPullRequest: "SELECT, INSERT, UPDATE",
  Feedback: "SELECT",
  ExternalReport: "SELECT, INSERT",
  GitHubConnectionFlow: "SELECT, INSERT, DELETE",
  GitHubAttachment: "SELECT, INSERT",
  GitHubPause: "SELECT, INSERT, DELETE",
  GitHubAppPullRequestMerge: "SELECT",
  GitHubPullRequestMerge: "SELECT",
  HerdrAgentProfile: "SELECT, DELETE",
  HerdrAgentSession: "SELECT",
  HerdrAgentState: "SELECT",
  HerdrAlert: "SELECT",
  HerdrAssociation: "SELECT, DELETE",
  HerdrCoverage: "SELECT",
  HerdrHistoryDay: "SELECT, INSERT",
  HerdrHistorySession: "SELECT, INSERT",
  Invoice: "SELECT, INSERT, DELETE",
  InvoiceLine: "SELECT, INSERT",
  InvoicePayment: "SELECT, INSERT",
  InvoicePaymentReversal: "SELECT, INSERT",
  PlanGrant: "SELECT, INSERT",
  PlatformAuditEvent: "INSERT",
  ProcessedStripeEvent: "SELECT, INSERT",
  Project: "SELECT, INSERT, UPDATE",
  Client: "SELECT, INSERT",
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
  TimeEntry: "SELECT, INSERT",
  TimeEntryPriceSegment: "SELECT, INSERT, DELETE",
  User: "SELECT",
  Verification: "SELECT, INSERT, DELETE",
  UserPreferences: "SELECT, INSERT",
  Workspace: "SELECT, INSERT",
  WorkspaceMember: "DELETE",
};

export type Grant = { table: string; privilege: string; columns?: string[] };

const pilotFields = [
  "revision",
  "binding",
  "repositoryId",
  "name",
  "url",
  "verifiedAt",
  "accessLost",
];
const connectionFields = [
  ...pilotFields,
  "appId",
  "installationId",
  "accountId",
  "accountType",
  "connectedBy",
  "githubUserId",
  "githubLogin",
  "repositoryRole",
  "visibility",
  "lossReason",
  "listPermissions",
  "permissionsRevision",
  "sharingConfirmedBy",
  "sharingConfirmedAt",
  "sharingTextVersion",
];
const connectionInsert = ["workspaceId", "projectId", ...connectionFields];
const membershipInsert = [
  "workspaceId",
  "userId",
  "role",
  "shareWorkStatus",
  "shareWorkProject",
  "shareOnlinePresence",
  "onlineUntil",
  "membershipVersion",
  "createdAt",
  "updatedAt",
];
const membershipFields = [...membershipInsert, "shareLastActive", "lastActiveHour"];
export const runtimeGrants: Grant[] = [
  {
    table: "HerdrAgentProfile",
    privilege: "INSERT",
    columns: ["workspaceId", "userId", "name", "role"],
  },
  {
    table: "HerdrAgentProfile",
    privilege: "UPDATE",
    columns: ["name", "role", "archivedAt", "revision"],
  },
  {
    table: "HerdrAgentSession",
    privilege: "UPDATE",
    columns: ["profileId", "releasedAt", "assignmentRevision", "suggestionDismissed"],
  },
  { table: "GitHubPause", privilege: "UPDATE", columns: ["deadline", "count"] },
  { table: "GitHubConnectionFlow", privilege: "UPDATE", columns: ["stateHash", "result"] },
  {
    table: "ProjectGitHubRepository",
    privilege: "SELECT",
    columns: [...connectionInsert, "connectionId", "recheckAt"],
  },
  { table: "ProjectGitHubRepository", privilege: "INSERT", columns: connectionInsert },
  { table: "ProjectGitHubRepository", privilege: "UPDATE", columns: connectionFields },
  ...Object.entries(appTables).flatMap(([table, privileges]) =>
    privileges.split(", ").map((privilege) => ({ table, privilege })),
  ),
  {
    table: "GitHubAttachment",
    privilege: "UPDATE",
    columns: [
      "removedAt",
      "removedBy",
      "repositoryId",
      "accountId",
      "repositoryName",
      "targetKey",
      "issueNumber",
      "issueNodeId",
      "branchName",
      "initialTipSha",
      "commitSha",
    ],
  },
  {
    table: "HerdrDevice",
    privilege: "SELECT",
    columns: [
      "name",
      "id",
      "workspaceId",
      "userId",
      "credentialDigest",
      "createdAt",
      "revokedAt",
      "freshAt",
      "needsBaseline",
      "storedSessions",
      "streamId",
      "sequence",
    ],
  },
  {
    table: "HerdrDevice",
    privilege: "INSERT",
    columns: ["workspaceId", "userId", "credentialDigest", "name"],
  },
  { table: "HerdrDevice", privilege: "UPDATE", columns: ["revokedAt", "name"] },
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
      "baselineAttention",
      "finishedPositions",
      "durableSessions",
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
      "durableSessions",
      "endedSessionIds",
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
      "agentType",
      "projectId",
      "taskId",
      "workSessionId",
    ],
  },
  {
    table: "User",
    privilege: "INSERT",
    columns: [
      "id",
      "name",
      "email",
      "emailVerified",
      "addressVersion",
      "image",
      "createdAt",
      "updatedAt",
    ],
  },
  {
    table: "User",
    privilege: "UPDATE",
    columns: ["name", "email", "emailVerified", "addressVersion", "image", "updatedAt"],
  },
  {
    table: "Feedback",
    privilege: "INSERT",
    columns: [
      "id",
      "userId",
      "submissionId",
      "category",
      "message",
      "pagePath",
      "appVersion",
      "createdAt",
      "updatedAt",
    ],
  },
  { table: "Feedback", privilege: "UPDATE", columns: ["status", "adminNote", "updatedAt"] },
  {
    table: "BillingCustomer",
    privilege: "UPDATE",
    columns: ["stripeSubscriptionId", "subscriptionStatus", "currentPeriodEnd"],
  },
  {
    table: "BillingSubscription",
    privilege: "UPDATE",
    columns: ["subscriptionStatus", "currentPeriodEnd", "givesPro", "deleted"],
  },
  { table: "PlanGrant", privilege: "UPDATE", columns: ["revokedAt", "revokedBy", "updatedAt"] },
  {
    table: "TimeEntry",
    privilege: "UPDATE",
    columns: ["startsAt", "endsAt", "billable", "revision", "updatedAt", "taskId", "description"],
  },
  {
    table: "CompletedTimerSession",
    privilege: "UPDATE",
    columns: ["taskId", "description", "revision"],
  },
  { table: "Account", privilege: "UPDATE", columns: ["password", "updatedAt"] },
  { table: "HerdrAlert", privilege: "UPDATE", columns: ["readAt"] },
  {
    table: "UserPreferences",
    privilege: "UPDATE",
    columns: [
      "timezone",
      "currency",
      "appearance",
      "onboardingHidden",
      "updatedAt",
      "notifyAttention",
      "notifyErrors",
      "notifyFinished",
    ],
  },
  { table: "WorkspaceMember", privilege: "SELECT", columns: membershipFields },
  { table: "WorkspaceMember", privilege: "INSERT", columns: membershipInsert },
  { table: "WorkspaceMember", privilege: "UPDATE", columns: membershipFields },
  { table: "Workspace", privilege: "UPDATE", columns: ["name", "ownerId", "updatedAt"] },
  { table: "Client", privilege: "UPDATE", columns: ["name", "updatedAt"] },
  { table: "InvoiceLine", privilege: "UPDATE", columns: ["text"] },
  { table: "Invoice", privilege: "UPDATE", columns: ["number", "finalizedAt", "dueDate"] },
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
  // An older setup can restore table privileges after the migrations have run.
  // Replace them with the current column grants in the caller's transaction.
  const revocations = runtimeGrants
    .filter(({ columns }) => columns)
    .map(
      ({ table, privilege }) =>
        `REVOKE ${privilege} ON public.${identifier(table)} FROM ${runtime}`,
    );
  await db.query(revocations.join(";\n"));
  await grantTables(db, runtime, runtimeGrants);
  await checkTableGrants(db, runtime, runtimeGrants);
}

export async function checkRestrictedRole(db: Client, role: string) {
  const result = await db.query<{ safe: boolean }>(
    `SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (
        SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
          AND refobjid = r.oid AND deptype = 'o'
          AND dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
          AND coalesce((pg_identify_object(classid, objid, objsubid)).schema, '')
            !~ '^pg_(toast_)?temp_[0-9]+$'
      )
      AND NOT has_database_privilege(r.oid, current_database(), 'CREATE')
      AND NOT EXISTS (
        SELECT FROM pg_namespace n WHERE has_schema_privilege(r.oid, n.oid, 'CREATE')
      ) AS safe
    FROM pg_roles r WHERE rolname = $1`,
    [role],
  );
  if (!result.rows[0]?.safe) throw new RoleError("Unsafe database role.");
}

export async function restrictRoutineAndSequenceGrants(db: Client, backup?: string) {
  const grantees = ["PUBLIC", runtime, ...(backup ? [backup] : [])].join(", ");
  // The migration operator creates objects in public. Keep direct grants to other roles.
  try {
    await db.query(`
      REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM ${grantees};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${grantees};
      ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM ${grantees};
      ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM ${grantees};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON ROUTINES FROM ${grantees};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${grantees};
      GRANT EXECUTE ON FUNCTION ${appCallableRoutines.join(", ")} TO ${runtime};
    `);
  } catch {
    throw new RoleError("Could not reset the routine and sequence grants.");
  }

  await checkRoutineAndSequenceGrants(db, runtime, appCallableRoutines, false);
  if (backup) {
    await db.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${backup}`);
    await checkRoutineAndSequenceGrants(db, backup, [], true);
  }
}

async function checkRoutineAndSequenceGrants(
  db: Client,
  role: string,
  routines: string[],
  backup: boolean,
) {
  const { rows } = await db.query<{
    routines: boolean;
    sequences: boolean;
    defaults: boolean;
  }>(
    `SELECT NOT EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      LEFT JOIN pg_init_privs i ON i.classoid = 'pg_proc'::regclass
        AND i.objoid = p.oid AND i.objsubid = 0 AND i.privtype = 'i'
      WHERE n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
        AND (
          has_function_privilege($1, p.oid, 'EXECUTE WITH GRANT OPTION')
          OR CASE WHEN p.oid >= 16384 OR n.nspname NOT IN ('pg_catalog', 'information_schema')
            THEN has_function_privilege($1, p.oid, 'EXECUTE') <> (p.oid = ANY($2::regprocedure[]))
            ELSE has_function_privilege($1, p.oid, 'EXECUTE') AND NOT EXISTS (
              SELECT FROM aclexplode(coalesce(i.initprivs, acldefault('f', p.proowner)))
              WHERE grantee = 0 AND privilege_type = 'EXECUTE'
            ) END
        )
    ) AS routines, NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
        AND CASE WHEN c.relkind = 'S'
          THEN has_sequence_privilege($1, c.oid, 'USAGE,UPDATE,SELECT WITH GRANT OPTION')
            OR has_sequence_privilege($1, c.oid, 'SELECT') <> ($3 AND n.nspname = 'public')
          ELSE false END
    ) AS sequences, NOT EXISTS (
      SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      WHERE d.defaclobjtype IN ('f', 'S')
        AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = $1))
    ) AS defaults`,
    [role, routines, backup],
  );
  if (!rows[0]?.routines)
    throw new RoleError(`The ${backup ? "backup role" : "runtime"} has unexpected routine grants.`);
  if (!rows[0]?.sequences)
    throw new RoleError(
      `The ${backup ? "backup role" : "runtime"} has unexpected sequence grants.`,
    );
  if (!rows[0]?.defaults)
    throw new RoleError(`The ${backup ? "backup role" : "runtime"} has unexpected default grants.`);
}
