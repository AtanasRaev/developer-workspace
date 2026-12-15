import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { assertConnectedToTestDatabase, databaseIdentity } from "../prisma/db-target-guard.ts";
import { UTC_POSTGRES_OPTIONS, withUtcDatabaseUrl } from "../prisma/postgres-time-zone.ts";
import { READINESS_SQL } from "../src/lib/readiness-sql.ts";

const runtime = "devws_app_runtime";
const owner = "devws_webhook_owner";
const receiver = "devws_webhook_receiver";
const developmentHost = "ep-holy-grass-bhq8xvrq.c-10.eu-central-1.aws.neon.tech";
const routine = "devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz)";
const teamTimerOverlap =
  "public.time_entry_overlaps_team_project_timer(uuid,uuid,timestamptz,timestamptz)";
const appRoutines = [
  "public.guard_project_archive_with_timer()",
  "public.time_entry_overlaps_project_timer(uuid,timestamptz,timestamptz)",
  teamTimerOverlap,
  "public.guard_time_entry_with_timer()",
  "public.guard_time_entry_price_coverage()",
];
const appSearchPath = "pg_catalog, public, pg_temp";
const appTables = {
  Account: "SELECT, INSERT, UPDATE, DELETE",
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
  UserPreferences: "SELECT, INSERT, UPDATE",
  Verification: "SELECT, INSERT, UPDATE, DELETE",
  Workspace: "SELECT, INSERT",
  WorkspaceMember: "SELECT, INSERT, UPDATE, DELETE",
};

type Grant = { table: string; privilege: string; columns?: string[] };

const runtimeGrants: Grant[] = [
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

const ownerGrants: Grant[] = [
  { table: "Workspace", privilege: "SELECT", columns: ["ownerId", "id", "type"] },
  { table: "Workspace", privilege: "UPDATE", columns: ["type"] },
  { table: "WorkspaceMember", privilege: "SELECT", columns: ["workspaceId", "userId", "role"] },
  { table: "WorkspaceMember", privilege: "UPDATE", columns: ["role"] },
  { table: "Project", privilege: "SELECT", columns: ["workspaceId", "id", "archivedAt"] },
  { table: "Project", privilege: "UPDATE", columns: ["archivedAt"] },
  {
    table: "ProjectGitHubRepository",
    privilege: "SELECT",
    columns: ["projectId", "workspaceId", "repositoryId", "binding", "accessLost", "verifiedAt"],
  },
  {
    table: "CompletedTimerSessionPullRequest",
    privilege: "SELECT",
    columns: ["workspaceId", "projectId", "repositoryId", "number", "removedAt"],
  },
  {
    table: "GitHubWebhookBinding",
    privilege: "SELECT",
    columns: ["singleton", "workspaceId", "installationId", "repositoryId", "accountId", "binding"],
  },
  { table: "GitHubWebhookBinding", privilege: "UPDATE", columns: ["singleton"] },
  { table: "GitHubWebhookDelivery", privilege: "SELECT", columns: ["deliveryId", "bodyDigest"] },
  {
    table: "GitHubWebhookDelivery",
    privilege: "INSERT",
    columns: ["deliveryId", "workspaceId", "bodyDigest"],
  },
  {
    table: "GitHubPullRequestMerge",
    privilege: "SELECT",
    columns: ["workspaceId", "repositoryId", "number", "mergedAt"],
  },
  {
    table: "GitHubPullRequestMerge",
    privilege: "INSERT",
    columns: ["workspaceId", "projectId", "repositoryId", "number", "mergedAt"],
  },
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

async function grantTables(db: Client, role: string, grants: Grant[]) {
  const statements = grants.map(({ table, privilege, columns }) => {
    const columnList = columns ? ` (${columns.map(identifier).join(", ")})` : "";
    return `GRANT ${privilege}${columnList} ON public.${identifier(table)} TO ${role}`;
  });
  await db.query(statements.join(";\n"));
}

async function provisionWebhookRoles(db: Client, database: string) {
  if (
    (await db.query("SELECT to_regnamespace('devws_webhook') IS NOT NULL AS installed")).rows[0]
      ?.installed
  ) {
    throw new RoleError("ingest_schema_already_present");
  }
  // The trusted operator explicitly invokes this command. No migration creates roles.
  for (const [name, access] of [
    [runtime, "LOGIN"],
    [receiver, "LOGIN"],
    [owner, "NOLOGIN"],
  ]) {
    await db.query(
      name === owner
        ? "SET LOCAL createrole_self_grant = 'set'"
        : "SET LOCAL createrole_self_grant = ''",
    );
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
  // Preserve ambient grants. Refuse persistent DDL privileges instead of revoking them
  // from existing clients. Place the session's temporary schema after the app schema.
  await checkRoleBoundaries(db);
  for (const signature of appRoutines) {
    await db.query(`ALTER FUNCTION ${signature} SET search_path = ${appSearchPath}`);
  }
  await db.query(`GRANT CONNECT ON DATABASE ${identifier(database)} TO ${runtime}, ${receiver};
    GRANT USAGE ON SCHEMA public TO ${runtime}`);
  await db.query(`GRANT EXECUTE ON FUNCTION ${teamTimerOverlap} TO ${runtime}`);
  await grantTables(db, runtime, runtimeGrants);
  await checkTableGrants(db, runtime, runtimeGrants);
  await checkReceiverTableGrants(db);
  await checkTableGrants(db, owner, []);
  await checkCallableRoutines(db);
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

async function configureWebhook(db: Client, firstInstallOnly: boolean) {
  await requireRoles(db);
  await db.query(
    firstInstallOnly ? "CREATE SCHEMA devws_webhook" : "CREATE SCHEMA IF NOT EXISTS devws_webhook",
  );
  const { rows } = await db.query<{ trusted: boolean }>(`
    SELECT pg_get_userbyid(nspowner) = current_user AS trusted
    FROM pg_namespace WHERE nspname = 'devws_webhook'
  `);
  if (!rows[0]?.trusted) throw new RoleError("unexpected_webhook_schema_owner");
  // The receiver uses its own schema. Only the owner can read the app rows used by ingest.
  await db.query(`REVOKE ALL ON SCHEMA devws_webhook FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO ${owner};
    GRANT USAGE ON SCHEMA devws_webhook TO ${receiver};
    GRANT USAGE, CREATE ON SCHEMA devws_webhook TO ${owner}`);
  await grantTables(db, owner, ownerGrants);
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

async function checkTableGrants(db: Client, role: string, grants: Grant[]) {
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

export function checkReceiverTableGrants(db: Client) {
  return checkTableGrants(db, receiver, []);
}

async function checkRoleBoundaries(db: Client) {
  const { rows } = await db.query<{ safe: boolean }>(`
    SELECT true
      AND NOT EXISTS (
        SELECT FROM pg_namespace n CROSS JOIN pg_roles r
        WHERE r.rolname IN ('${runtime}', '${receiver}', '${owner}')
          AND n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
          AND has_schema_privilege(r.oid, n.oid, 'CREATE')
      )
      AND NOT EXISTS (
        SELECT FROM pg_roles r WHERE r.rolname IN ('${runtime}', '${receiver}', '${owner}')
          AND has_database_privilege(r.oid, current_database(), 'CREATE')
      )
      AND NOT EXISTS (
        SELECT FROM pg_shdepend d JOIN pg_roles r ON r.oid = d.refobjid
        WHERE d.refclassid = 'pg_authid'::regclass AND d.deptype = 'o' AND d.classid <> 'pg_default_acl'::regclass
          AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
          AND CASE WHEN d.dbid = 0 THEN true ELSE
            coalesce((pg_identify_object(d.classid, d.objid, d.objsubid)).schema, '')
              !~ '^pg_(toast_)?temp_[0-9]+$'
          END
          AND (r.rolname IN ('${runtime}', '${receiver}')
            OR (r.rolname = '${owner}' AND NOT EXISTS (
              SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                AND n.nspname = 'devws_webhook' AND p.proname = 'github_webhook_ingest'
                AND oidvectortypes(p.proargtypes) = 'uuid, text, text, text, text, bigint, timestamp with time zone'
            )))
      )
      AS safe
  `);
  if (!rows[0]?.safe) throw new RoleError("unexpected_role_ownership_or_ddl");
}

async function checkCallableRoutines(db: Client) {
  const { rows } = await db.query<{ safe: boolean }>(
    `
    SELECT (
      SELECT count(*) = cardinality($1::text[]) AND bool_and(
        pg_get_userbyid(p.proowner) = current_user AND NOT p.prosecdef
        AND coalesce($2 = ANY(p.proconfig), false)
      )
      FROM pg_proc p WHERE p.oid = ANY($1::regprocedure[])
    ) AND NOT EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN pg_roles r
      WHERE r.rolname IN ('${runtime}', '${receiver}', '${owner}')
        AND n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
        AND (
          (n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
          OR p.prosecdef OR EXISTS (
            SELECT FROM pg_depend d
            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
          )
        )
        AND p.oid NOT IN (
          'pg_catalog.plpgsql_call_handler()'::regprocedure,
          'pg_catalog.plpgsql_inline_handler(internal)'::regprocedure,
          'pg_catalog.plpgsql_validator(oid)'::regprocedure
        )
        AND p.oid <> ALL($1::regprocedure[])
        AND p.oid IS DISTINCT FROM to_regprocedure('${routine}')::oid
        AND has_schema_privilege(r.oid, n.oid, 'USAGE')
        AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
    ) AS safe
  `,
    [appRoutines, `search_path=${appSearchPath}`],
  );
  if (!rows[0]?.safe) throw new RoleError("unsafe_callable_routines");
}

async function checkWebhook(db: Client, enabled?: boolean) {
  await requireRoles(db);
  await checkTableGrants(db, runtime, runtimeGrants);
  await checkTableGrants(db, owner, ownerGrants);
  await checkReceiverTableGrants(db);
  await checkRoleBoundaries(db);
  await checkCallableRoutines(db);
  const { rows } = await db.query<{ safe: boolean; enabled: boolean }>(`
    SELECT pg_get_userbyid(p.proowner) = '${owner}' AND p.prosecdef
      AND 'search_path=pg_catalog, pg_temp' = ANY(p.proconfig)
      AND NOT has_function_privilege('${runtime}', p.oid, 'EXECUTE')
      AND has_schema_privilege('${receiver}', 'devws_webhook', 'USAGE')
      AND has_schema_privilege('${runtime}', 'public', 'USAGE')
      AND has_database_privilege('${runtime}', current_database(), 'CONNECT')
      AND has_database_privilege('${receiver}', current_database(), 'CONNECT')
      AND EXISTS (
        SELECT FROM pg_namespace n WHERE n.oid = p.pronamespace
          AND pg_get_userbyid(n.nspowner) = current_user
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
type RuntimeEvidence = { pid: number; queryStartedAt: string };

export function parseCatalogEvidence(
  action: string,
  mode: string | undefined,
  args: string[],
): RuntimeEvidence | undefined {
  if (!args.length) return undefined;
  const [flag, pidText, queryStartedAt] = args;
  const pid = Number(pidText);
  if (
    mode !== "--development" ||
    (action !== "install" && action !== "check") ||
    args.length !== 3 ||
    flag !== "--catalog-evidence" ||
    !pidText ||
    !/^[1-9][0-9]{0,9}$/.test(pidText) ||
    pid > 2_147_483_647 ||
    !queryStartedAt ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(queryStartedAt) ||
    !Number.isFinite(Date.parse(queryStartedAt))
  ) {
    throw new RoleError("invalid_catalog_evidence");
  }
  return { pid, queryStartedAt };
}

export function assertCatalogTarget(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== developmentHost ||
    (url.port || "5432") !== "5432" ||
    url.username !== "neondb_owner" ||
    !url.password ||
    url.pathname !== "/devws_dev" ||
    url.hash ||
    url.searchParams.size !== 1 ||
    url.searchParams.get("sslmode") !== "verify-full"
  ) {
    throw new RoleError("invalid_catalog_target");
  }
  return url;
}

async function verifyRuntimeEvidence(db: Client, evidence: RuntimeEvidence) {
  // Match a completed readiness query on this database. Never return activity text.
  const { rows } = await db.query<{ safe: boolean }>(
    `SELECT EXISTS (
      SELECT FROM pg_stat_activity
      WHERE datname = current_database() AND usename = $1 AND pid = $2
        AND backend_type = 'client backend' AND state = 'idle' AND query = $4
        AND query_start = $3::timestamptz
        AND query_start BETWEEN statement_timestamp() - interval '2 minutes' AND statement_timestamp()
    ) AS safe`,
    [runtime, evidence.pid, evidence.queryStartedAt, READINESS_SQL],
  );
  if (!rows[0]?.safe) throw new RoleError("runtime_evidence_not_observed");
}

export async function webhookRoleOperation(
  db: Client,
  target: string,
  action: Action,
  runtimeEvidence?: RuntimeEvidence,
) {
  if (runtimeEvidence && action !== "install" && action !== "check") {
    throw new RoleError("invalid_catalog_evidence");
  }
  await db.query(action === "check" ? "BEGIN READ ONLY" : "BEGIN");
  await db.query("SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '3s'");
  try {
    await assertOperator(db, target);
    if (runtimeEvidence) await verifyRuntimeEvidence(db, runtimeEvidence);
    let enabled = false;
    switch (action) {
      case "provision":
        await provisionWebhookRoles(db, target);
        break;
      case "install":
        if (runtimeEvidence) {
          const { rows } = await db.query<{ present: boolean }>(
            "SELECT to_regnamespace('devws_webhook') IS NOT NULL AS present",
          );
          if (rows[0]?.present !== false) throw new RoleError("ingest_schema_already_present");
        }
        await configureWebhook(db, runtimeEvidence !== undefined);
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
        enabled = await checkWebhook(db, runtimeEvidence ? false : undefined);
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
    !action ||
    !actions.includes(action as Action) ||
    !["--test", "--development"].includes(mode ?? "")
  ) {
    throw new RoleError(
      "usage: webhook-db-roles <provision|install|check|enable|disable> <--test|--development> [--catalog-evidence PID UTC_QUERY_START]",
    );
  }
  const runtimeEvidence = parseCatalogEvidence(action, mode, extra);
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
  const catalogUrl = runtimeEvidence ? assertCatalogTarget(connectionString ?? "") : undefined;
  // libpq startup options can select another Neon endpoint.
  if (catalogUrl && process.env.PGOPTIONS) throw new RoleError("invalid_catalog_target");
  const db = new Client({
    ...(catalogUrl
      ? {
          options: UTC_POSTGRES_OPTIONS,
          host: developmentHost,
          port: 5432,
          user: "neondb_owner",
          database: "devws_dev",
          password: decodeURIComponent(catalogUrl.password),
          ssl: { rejectUnauthorized: true },
        }
      : { connectionString: withUtcDatabaseUrl(connectionString!) }),
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
  });
  try {
    await db.connect();
    if (!runtimeEvidence && (action === "install" || action === "check" || action === "enable")) {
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
        connectionString: withUtcDatabaseUrl(runtimeUrl!),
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
    const enabled = await webhookRoleOperation(
      db,
      target.database,
      action as Action,
      runtimeEvidence,
    );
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
