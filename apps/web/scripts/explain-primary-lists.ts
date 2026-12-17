import pg from "pg";
import { assertConnectedToTestDatabase, assertTestDatabaseUrl } from "../prisma/db-target-guard.ts";

const connectionString = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL, [
  process.env.DATABASE_URL,
  process.env.DIRECT_URL,
]);
const url = new URL(connectionString);
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
  throw new Error("Use a disposable loopback test database.");
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const identity = await client.query<{ name: string }>("SELECT current_database() AS name");
  assertConnectedToTestDatabase(identity.rows[0]?.name ?? "");
  await client.query("BEGIN");
  await client.query(`
    CREATE TEMP TABLE perf_project (LIKE public."Project" INCLUDING INDEXES) ON COMMIT DROP;
    CREATE TEMP TABLE perf_task (LIKE public."Task" INCLUDING INDEXES) ON COMMIT DROP;
    CREATE TEMP TABLE perf_entry (LIKE public."TimeEntry" INCLUDING INDEXES) ON COMMIT DROP;
    CREATE TEMP TABLE perf_invoice (LIKE public."Invoice" INCLUDING INDEXES) ON COMMIT DROP;
    CREATE TEMP TABLE perf_client (LIKE public."Client" INCLUDING INDEXES) ON COMMIT DROP;
    CREATE TEMP TABLE perf_scope AS
      SELECT gen_random_uuid() AS workspace, gen_random_uuid() AS project
      FROM generate_series(1, 4);
    INSERT INTO perf_project (id, "workspaceId", "creationKey", name, "archivedAt", revision, "createdAt", "updatedAt")
      SELECT gen_random_uuid(), workspace, gen_random_uuid(), 'Project ' || n,
        CASE WHEN n % 100 = 0 THEN now() END, 0, now(), now()
      FROM perf_scope CROSS JOIN generate_series(1, 20000) n;
    INSERT INTO perf_task (id, "workspaceId", "projectId", "creationKey", title, type, priority, status, revision, "createdAt", "updatedAt")
      SELECT gen_random_uuid(), workspace, project, gen_random_uuid(), 'Task ' || n,
        'FEATURE', 'NORMAL', 'TODO', 0, now(), now()
      FROM perf_scope CROSS JOIN generate_series(1, 20000) n;
    INSERT INTO perf_entry (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", billable, revision, "createdAt", "updatedAt")
      SELECT gen_random_uuid(), workspace, project, gen_random_uuid(),
        now() - n * interval '1 minute', now() - (n - 1) * interval '1 minute', true, 0, now(), now()
      FROM perf_scope CROSS JOIN generate_series(1, 20000) n;
    INSERT INTO perf_invoice (id, "workspaceId", "projectId", "projectName", "clientName", "clientId", currency, total, "createdAt")
      SELECT gen_random_uuid(), workspace, project, 'Project', 'Client', gen_random_uuid(), 'USD', 0, now()
      FROM perf_scope CROSS JOIN generate_series(1, 20000) n;
    INSERT INTO perf_client (id, "workspaceId", name, "updatedAt")
      SELECT gen_random_uuid(), workspace, 'Client ' || lpad(n::text, 5, '0'), now()
      FROM perf_scope CROSS JOIN generate_series(1, 20000) n;
    ANALYZE perf_project;
    ANALYZE perf_task;
    ANALYZE perf_entry;
    ANALYZE perf_invoice;
    ANALYZE perf_client;
  `);
  const scope = await client.query<{ workspace: string; project: string }>(
    "SELECT workspace, project FROM perf_scope LIMIT 1",
  );
  const { workspace, project } = scope.rows[0]!;
  for (const [label, sql] of [
    [
      "Active projects",
      'SELECT id FROM perf_project WHERE "workspaceId" = $1 AND "archivedAt" IS NULL ORDER BY id DESC LIMIT 21',
    ],
    [
      "Archived projects",
      'SELECT id FROM perf_project WHERE "workspaceId" = $1 AND "archivedAt" IS NOT NULL ORDER BY id DESC LIMIT 21',
    ],
    [
      "Clients",
      'SELECT id, name FROM perf_client WHERE "workspaceId" = $1 ORDER BY name, id LIMIT 21',
    ],
    [
      "Tasks",
      'SELECT id, title FROM perf_task WHERE "workspaceId" = $1 AND "projectId" = $2 ORDER BY id DESC LIMIT 21',
    ],
    [
      "Time entries",
      'SELECT id, "startsAt" FROM perf_entry WHERE "workspaceId" = $1 AND "projectId" = $2 ORDER BY "startsAt" DESC, id DESC LIMIT 21',
    ],
    [
      "Invoices",
      'SELECT id, number FROM perf_invoice WHERE "workspaceId" = $1 AND "projectId" = $2 ORDER BY id DESC LIMIT 21',
    ],
  ] as const) {
    const { rows } = await client.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,
      sql.includes("$2") ? [workspace, project] : [workspace],
    );
    console.log(label);
    // Keep plan details in the terminal without sample IDs.
    for (const row of rows) {
      console.log(
        row["QUERY PLAN"].replaceAll(workspace, ":workspace").replaceAll(project, ":project"),
      );
    }
  }
} finally {
  await client.query("ROLLBACK");
  await client.end();
}
