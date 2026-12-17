import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { poolConfig } from "@/lib/db";
import { cliTimerEvidence, webTimerEvidence } from "@/modules/onboarding/timer-evidence";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";

type Plan = {
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Local Hit Blocks": number;
  "Local Read Blocks": number;
  Plans?: Plan[];
};

function planNodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}

async function copiedIndexName(connection: Client, index: string) {
  // PostgreSQL assigns new names to copied indexes. Match the definition after USING.
  const { rows } = await connection.query<{ indexname: string }>(
    `SELECT copy.indexname
     FROM pg_indexes AS source
     JOIN pg_indexes AS copy ON copy.tablename = source.tablename
       AND substring(copy.indexdef FROM ' USING .*$') = substring(source.indexdef FROM ' USING .*$')
     WHERE source.schemaname = 'public' AND source.indexname = $1
       AND copy.schemaname = pg_my_temp_schema()::regnamespace::text`,
    [index],
  );
  expect(rows, `copy of migrated index ${index}`).toHaveLength(1);
  return rows[0]!.indexname;
}

async function expectBoundedPlan(
  connection: Client,
  query: Prisma.Sql,
  relation: string,
  index: string,
) {
  const { rows } = await connection.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.text}`,
    query.values,
  );
  const nodes = planNodes(rows[0]!["QUERY PLAN"][0].Plan);
  const historyScans = nodes.filter((node) => node["Relation Name"] === relation);
  expect(historyScans.map((scan) => scan["Index Name"])).toEqual([index]);
  for (const scan of historyScans) {
    const rows = scan["Actual Rows"] + (scan["Rows Removed by Filter"] ?? 0);
    expect(rows * scan["Actual Loops"]).toBeLessThanOrEqual(20);
    expect(scan["Local Hit Blocks"] + scan["Local Read Blocks"]).toBeLessThan(100);
  }
}

it("uses the partial indexes with 10,000 sessions and 20,000 receipts, with or without a match", async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  // The URL takes precedence over client settings.
  url.searchParams.delete("query_timeout");
  url.searchParams.delete("statement_timeout");
  const connection = new Client(poolConfig(url.toString()));
  const workspaceId = randomUUID();
  const active = randomUUID();
  const archived = randomUUID();

  try {
    await connection.connect();
    // Cancel stalled statements on the server before pg stops waiting for the result.
    await connection.query("SET statement_timeout = 8000");
    await connection.query("SET search_path = pg_catalog, pg_temp");
    const { rows } = await connection.query<{ name: string }>("SELECT current_database() AS name");
    assertConnectedToTestDatabase(rows[0]!.name);
    const timeout = await connection.query<{ setting: string }>(
      "SELECT setting FROM pg_settings WHERE name = 'statement_timeout' AND unit = 'ms'",
    );
    expect(timeout.rows).toEqual([{ setting: "8000" }]);

    // Copy the migrated indexes. The fixture writes only to temporary tables, which
    // have no application triggers and disappear when this connection closes.
    // Use one query per copy so each statement gets its own timeout and releases its locks.
    await connection.query('CREATE TEMP TABLE "Project" (LIKE public."Project" INCLUDING ALL)');
    await connection.query(
      'CREATE TEMP TABLE "ProjectTimerRequest" (LIKE public."ProjectTimerRequest" INCLUDING ALL)',
    );
    await connection.query(
      'CREATE TEMP TABLE "CompletedTimerSession" (LIKE public."CompletedTimerSession" INCLUDING ALL)',
    );
    const seedTargets = await connection.query(`
      SELECT '"Project"'::regclass = 'pg_temp."Project"'::regclass AS projects,
             '"ProjectTimerRequest"'::regclass = 'pg_temp."ProjectTimerRequest"'::regclass AS receipts,
             '"CompletedTimerSession"'::regclass = 'pg_temp."CompletedTimerSession"'::regclass AS sessions
    `);
    expect(seedTargets.rows).toEqual([{ projects: true, receipts: true, sessions: true }]);

    await connection.query(
      `WITH projects AS (
         INSERT INTO "Project" (id, "workspaceId", name, "creationKey", "updatedAt", "archivedAt")
         SELECT CASE n WHEN 1 THEN $2::uuid WHEN 21 THEN $3::uuid ELSE gen_random_uuid() END,
                $1::uuid, 'Synthetic project ' || n, gen_random_uuid(), now(),
                CASE WHEN n = 21 THEN now() END
         FROM generate_series(1, 21) AS n
       ), receipts AS (
         INSERT INTO "ProjectTimerRequest"
           ("workspaceId", "requestKey", "inputRevision", action, "projectId", "terminalProjectId", billable)
         SELECT $1::uuid, gen_random_uuid(), n * 2 + receipt.revision_offset, receipt.action,
                CASE WHEN receipt.action = 'start' THEN history.project_id END,
                CASE WHEN receipt.action = 'stop' AND n <= 5000 THEN history.project_id END,
                CASE WHEN receipt.action = 'stop' THEN false END
         FROM generate_series(1, 10000) AS n
         CROSS JOIN LATERAL (SELECT CASE WHEN n <= 5000 THEN $2::uuid ELSE $3::uuid END AS project_id) AS history
         CROSS JOIN (VALUES ('start', 0), ('stop', 1)) AS receipt(action, revision_offset)
         RETURNING "requestKey", "inputRevision", "projectId"
       )
       INSERT INTO "CompletedTimerSession"
         (id, "workspaceId", "projectId", "startRequestKey", "stoppedAt", "webStartedAndStopped")
       SELECT gen_random_uuid(), $1::uuid, "projectId", "requestKey",
              TIMESTAMPTZ '2026-01-01T00:00:00Z' + "inputRevision" * INTERVAL '1 second',
              "projectId" = $3::uuid
       FROM receipts WHERE "projectId" IS NOT NULL`,
      [workspaceId, active, archived],
    );
    await connection.query('ANALYZE "CompletedTimerSession", "ProjectTimerRequest", "Project"');

    const web = webTimerEvidence(workspaceId);
    const cli = cliTimerEvidence(workspaceId);
    const webIndex = await copiedIndexName(connection, "CompletedTimerSession_onboarding_web_idx");
    const cliIndex = await copiedIndexName(connection, "ProjectTimerRequest_onboarding_cli_idx");
    async function checkPlans() {
      await expectBoundedPlan(connection, web, "CompletedTimerSession", webIndex);
      await expectBoundedPlan(connection, cli, "ProjectTimerRequest", cliIndex);
    }

    expect((await connection.query(web.text, web.values)).rows).toEqual([]);
    expect((await connection.query(cli.text, cli.values)).rows).toEqual([{ started: false }]);
    await checkPlans();

    // Give the active project enough matches to exceed the row bound without the inner LIMIT.
    await connection.query(
      `WITH web_matches AS (
         UPDATE "CompletedTimerSession" SET "webStartedAndStopped" = true
         WHERE "projectId" = $1::uuid AND "stoppedAt" <= '2026-01-01T00:03:20Z'
       )
       UPDATE "ProjectTimerRequest" SET "gitCheckoutState" = 'detached' WHERE "inputRevision" = 202`,
      [active],
    );
    expect((await connection.query(web.text, web.values)).rows).toEqual([{ projectId: active }]);
    expect((await connection.query(cli.text, cli.values)).rows).toEqual([{ started: true }]);
    await checkPlans();
  } finally {
    await connection.end();
  }
});
