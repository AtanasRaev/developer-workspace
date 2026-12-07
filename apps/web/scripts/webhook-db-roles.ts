import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { assertConnectedToTestDatabase, databaseIdentity } from "../prisma/db-target-guard.ts";

const runtime = "devws_app_runtime";
const owner = "devws_webhook_owner";
const receiver = "devws_webhook_receiver";
const routine = "devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz)";
const appTables = {
  Account: "SELECT, INSERT, UPDATE, DELETE",
  CompletedTimerSession: "SELECT, INSERT",
  CompletedTimerSessionPullRequest: "SELECT, INSERT, UPDATE",
  GitHubPullRequestMerge: "SELECT",
  Project: "SELECT, INSERT, UPDATE",
  ProjectGitHubRepository: "SELECT, INSERT, UPDATE",
  ProjectRate: "SELECT, INSERT",
  ProjectRepositoryLink: "SELECT, INSERT, UPDATE",
  ProjectTerminalToken: "SELECT, INSERT, UPDATE",
  ProjectTimer: "SELECT, INSERT, UPDATE",
  ProjectTimerRequest: "SELECT, INSERT",
  ProjectTimerSegment: "SELECT, INSERT, DELETE",
  RateLimit: "SELECT, INSERT, UPDATE, DELETE",
  Session: "SELECT, INSERT, UPDATE, DELETE",
  Task: "SELECT, INSERT, UPDATE",
  TaskPullRequestLink: "SELECT, INSERT, UPDATE",
  TimeEntry: "SELECT, INSERT, UPDATE",
  TimeEntryPriceSegment: "SELECT, INSERT, DELETE",
  User: "SELECT, INSERT, UPDATE",
  UserPreferences: "SELECT, INSERT, UPDATE",
  Verification: "SELECT, INSERT, UPDATE, DELETE",
  Workspace: 'SELECT, INSERT, UPDATE ("name")',
  WorkspaceMember: "SELECT, INSERT, UPDATE",
};

const ownerGrants = [
  'SELECT ("ownerId", "id", "type"), UPDATE ("type") ON public."Workspace"',
  'SELECT ("workspaceId", "userId", "role"), UPDATE ("role") ON public."WorkspaceMember"',
  'SELECT ("workspaceId", "id", "archivedAt"), UPDATE ("archivedAt") ON public."Project"',
  'SELECT ("projectId", "workspaceId", "repositoryId", "binding", "accessLost", "verifiedAt") ON public."ProjectGitHubRepository"',
  'SELECT ("workspaceId", "projectId", "repositoryId", "number", "removedAt") ON public."CompletedTimerSessionPullRequest"',
  'SELECT ("singleton", "workspaceId", "installationId", "repositoryId", "accountId", "binding"), UPDATE ("singleton") ON public."GitHubWebhookBinding"',
  'SELECT ("deliveryId", "bodyDigest"), INSERT ("deliveryId", "workspaceId", "bodyDigest") ON public."GitHubWebhookDelivery"',
  'SELECT ("workspaceId", "repositoryId", "number", "mergedAt"), INSERT ("workspaceId", "projectId", "repositoryId", "number", "mergedAt") ON public."GitHubPullRequestMerge"',
];

function identifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function requireRoles(db: Client) {
  const { rows } = await db.query<{ safe: boolean }>(`
    SELECT count(*) = 3 AND bool_and(
      rolcanlogin = (rolname <> '${owner}') AND NOT (
        rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      ) AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
    ) AS safe
    FROM pg_roles r WHERE rolname IN ('${runtime}', '${owner}', '${receiver}')
  `);
  if (!rows[0]?.safe) throw new RoleError("unsafe_role_attributes_or_memberships");
}

class RoleError extends Error {}

async function provisionWebhookRoles(db: Client) {
  // The trusted operator explicitly invokes this command. No migration creates roles.
  await db.query("SET LOCAL createrole_self_grant = 'set'");
  for (const [name, access] of [
    [runtime, "LOGIN"],
    [owner, "NOLOGIN"],
    [receiver, "LOGIN"],
  ]) {
    await db.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${name}') THEN
        CREATE ROLE ${name} ${access} NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
    END $$`);
  }
  await requireRoles(db);
  const { rows } = await db.query<{ can_set: boolean }>(
    "SELECT pg_has_role(current_user, $1, 'SET') AS can_set",
    [owner],
  );
  if (!rows[0]?.can_set) {
    await db.query(`GRANT ${owner} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
  }
}

async function assertOperator(db: Client, target: string) {
  const { rows } = await db.query<{ name: string; safe: boolean }>(`
    SELECT current_database() AS name, session_user = current_user
      AND current_user NOT IN ('${runtime}', '${owner}', '${receiver}')
      AND datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND current_setting('server_version_num')::integer >= 170000 AS safe
    FROM pg_database WHERE datname = current_database()
  `);
  const result = rows[0];
  if (!result?.safe || result.name !== target)
    throw new RoleError("unexpected_operator_or_database");
}

async function configureWebhook(db: Client, database: string) {
  await requireRoles(db);
  // Remove ambient DDL and app-schema access in this dedicated database. The receiver uses its own
  // schema and does not inherit privileges of the migration role or the function owner.
  await db.query(`REVOKE CREATE, TEMPORARY ON DATABASE ${identifier(database)} FROM PUBLIC;
    GRANT CONNECT ON DATABASE ${identifier(database)} TO ${runtime}, ${receiver};
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    CREATE SCHEMA IF NOT EXISTS devws_webhook;
    REVOKE ALL ON SCHEMA devws_webhook FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO ${runtime}, ${owner};
    GRANT USAGE ON SCHEMA devws_webhook TO ${receiver};
    GRANT USAGE, CREATE ON SCHEMA devws_webhook TO ${owner}`);
  for (const [table, privileges] of Object.entries(appTables)) {
    await db.query(`GRANT ${privileges} ON public.${identifier(table)} TO ${runtime}`);
  }
  for (const privileges of ownerGrants) await db.query(`GRANT ${privileges} TO ${owner}`);
  await db.query(`SET LOCAL ROLE ${owner}`);
  await db.query(await readFile(new URL("../prisma/webhook/ingest.sql", import.meta.url), "utf8"));
  // Custom default privileges can name roles in addition to PUBLIC. Drop every non-owner
  // execution grant; enable the separately authenticated receiver with a separate command.
  const { rows: grantees } = await db.query<{ name: string | null }>(`
    SELECT r.rolname AS name FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    LEFT JOIN pg_roles r ON r.oid = a.grantee
    WHERE p.oid = '${routine}'::regprocedure AND a.grantee <> p.proowner
  `);
  for (const { name } of grantees) {
    await db.query(
      `REVOKE ALL ON FUNCTION ${routine} FROM ${name ? identifier(name) : "PUBLIC"} CASCADE`,
    );
  }
  await db.query(`RESET ROLE; REVOKE CREATE ON SCHEMA devws_webhook FROM ${owner}`);
  await checkWebhook(db, false);
}

async function checkWebhook(db: Client, enabled?: boolean) {
  await requireRoles(db);
  const required = Object.entries(appTables).flatMap(([table, privileges]) =>
    privileges.split(", ").map((privilege) => ({ table, privilege })),
  );
  const { rows: requiredPrivileges } = await db.query<{ safe: boolean }>(
    `SELECT bool_and(CASE WHEN grant_needed.privilege = 'UPDATE ("name")'
        THEN has_column_privilege('${runtime}', rel.id, 'name', 'UPDATE')
        ELSE has_table_privilege('${runtime}', rel.id, grant_needed.privilege) END
        IS TRUE) AS safe
      FROM jsonb_to_recordset($1::jsonb) AS grant_needed("table" text, privilege text)
      CROSS JOIN LATERAL (SELECT to_regclass(format('public.%I', grant_needed."table")) AS id) rel`,
    [JSON.stringify(required)],
  );
  if (!requiredPrivileges[0]?.safe) throw new RoleError("runtime_table_privileges_missing");
  const { rows } = await db.query<{ safe: boolean; enabled: boolean }>(`
    SELECT pg_get_userbyid(p.proowner) = '${owner}' AND p.prosecdef
      AND 'search_path=pg_catalog, pg_temp' = ANY(p.proconfig)
      AND NOT has_function_privilege('${runtime}', p.oid, 'EXECUTE')
      AND NOT has_schema_privilege('${receiver}', 'public', 'USAGE')
      AND has_schema_privilege('${receiver}', 'devws_webhook', 'USAGE')
      AND has_schema_privilege('${runtime}', 'public', 'USAGE')
      AND has_database_privilege('${runtime}', current_database(), 'CONNECT')
      AND has_database_privilege('${receiver}', current_database(), 'CONNECT')
      AND has_table_privilege('${runtime}', 'public."GitHubPullRequestMerge"', 'SELECT')
      AND NOT has_any_column_privilege('${runtime}', 'public."GitHubPullRequestMerge"', 'INSERT, UPDATE, REFERENCES')
      AND NOT has_table_privilege('${runtime}', 'public."GitHubPullRequestMerge"', 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('GitHubWebhookBinding', 'GitHubWebhookDelivery', '_prisma_migrations')
          AND (has_any_column_privilege('${runtime}', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
            OR has_table_privilege('${runtime}', c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN'))
      )
      AND NOT EXISTS (
        SELECT FROM pg_namespace n CROSS JOIN pg_roles r
        WHERE r.rolname IN ('${runtime}', '${receiver}', '${owner}')
          AND has_schema_privilege(r.oid, n.oid, 'CREATE')
      )
      AND NOT EXISTS (
        SELECT FROM pg_roles r WHERE r.rolname IN ('${runtime}', '${receiver}', '${owner}')
          AND has_database_privilege(r.oid, current_database(), 'CREATE, TEMPORARY')
      )
      AND NOT EXISTS (
        SELECT FROM pg_shdepend d JOIN pg_roles r ON r.oid = d.refobjid
        WHERE d.refclassid = 'pg_authid'::regclass AND d.deptype = 'o' AND d.classid <> 'pg_default_acl'::regclass
          AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
          AND (r.rolname IN ('${runtime}', '${receiver}')
            OR (r.rolname = '${owner}' AND (d.classid <> 'pg_proc'::regclass OR d.objid <> p.oid)))
      )
      AND NOT EXISTS (
        SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
        WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND f.oid <> p.oid
          AND has_schema_privilege('${receiver}', n.oid, 'USAGE')
          AND has_function_privilege('${receiver}', f.oid, 'EXECUTE')
      )
      AND NOT EXISTS (
        SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
          AND c.relkind IN ('r', 'v', 'm', 'f', 'p')
          AND (has_any_column_privilege('${receiver}', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
            OR has_table_privilege('${receiver}', c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN'))
      )
      AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee <> p.proowner
          AND (a.grantee <> (SELECT oid FROM pg_roles WHERE rolname = '${receiver}') OR a.is_grantable)
      ) AS safe,
      has_function_privilege('${receiver}', p.oid, 'EXECUTE') AS enabled
    FROM pg_proc p WHERE p.oid = to_regprocedure('${routine}')
  `);
  if (!rows[0]?.safe || (enabled !== undefined && rows[0].enabled !== enabled)) {
    throw new RoleError("unsafe_webhook_privileges");
  }
  return rows[0].enabled;
}

const actions = ["provision", "install", "check", "enable", "disable"] as const;
type Action = (typeof actions)[number];

export async function webhookRoleOperation(db: Client, target: string, action: Action) {
  await db.query(action === "check" ? "BEGIN READ ONLY" : "BEGIN");
  await db.query("SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '3s'");
  try {
    await assertOperator(db, target);
    let enabled = false;
    switch (action) {
      case "provision":
        await provisionWebhookRoles(db);
        break;
      case "install":
        await configureWebhook(db, target);
        break;
      case "enable":
        await checkWebhook(db, false);
        await db.query(
          `SET LOCAL ROLE ${owner}; GRANT EXECUTE ON FUNCTION ${routine} TO ${receiver}; RESET ROLE`,
        );
        enabled = await checkWebhook(db, true);
        break;
      case "disable":
        await db.query(
          `SET LOCAL ROLE ${owner}; REVOKE EXECUTE ON FUNCTION ${routine} FROM ${receiver}; RESET ROLE`,
        );
        break;
      case "check":
        enabled = await checkWebhook(db);
        break;
    }
    await db.query("COMMIT");
    return enabled;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const [action, mode, ...extra] = process.argv.slice(2);
  if (
    !actions.includes(action as Action) ||
    !["--test", "--development"].includes(mode ?? "") ||
    extra.length
  ) {
    throw new RoleError(
      "usage: webhook-db-roles <provision|install|check|enable|disable> <--test|--development>",
    );
  }
  const connectionString =
    mode === "--test" ? process.env.TEST_DATABASE_URL : process.env.DIRECT_URL;
  const target = databaseIdentity(connectionString ?? "");
  if (
    !target.user ||
    (mode === "--test"
      ? !["127.0.0.1", "::1"].includes(target.host)
      : target.database !== "devws_dev")
  ) {
    throw new RoleError("invalid_database_target");
  }
  if (mode === "--test") assertConnectedToTestDatabase(target.database);
  const db = new Client({
    connectionString,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
  });
  try {
    await db.connect();
    if (action === "check" || action === "enable") {
      const runtimeUrl =
        process.env[mode === "--test" ? "DEVWS_TEST_RUNTIME_DATABASE_URL" : "DATABASE_URL"];
      const web = databaseIdentity(runtimeUrl ?? "");
      if (
        web.user !== runtime ||
        web.database !== target.database ||
        web.host !== target.host ||
        web.port !== target.port
      ) {
        throw new RoleError("runtime_connection_mismatch");
      }
      const app = new Client({
        connectionString: runtimeUrl,
        connectionTimeoutMillis: 5_000,
        statement_timeout: 5_000,
      });
      try {
        await app.connect();
        const { rows } = await app.query<{ safe: boolean }>(
          `SELECT current_database() = $1 AND current_user = '${runtime}'
            AND session_user = current_user AS safe`,
          [target.database],
        );
        if (!rows[0]?.safe) throw new RoleError("runtime_connection_mismatch");
        await app.query('SELECT 1 FROM public."GitHubPullRequestMerge" LIMIT 0');
      } finally {
        await app.end();
      }
    }
    const enabled = await webhookRoleOperation(db, target.database, action as Action);
    console.log(
      `webhook_db_roles: ${action} complete${action === "check" ? (enabled ? " (receiver execution enabled)" : " (receiver execution disabled)") : ""}`,
    );
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(
      `webhook_db_roles: ${error instanceof RoleError ? error.message : "operation_failed"}`,
    );
    process.exitCode = 1;
  });
}
