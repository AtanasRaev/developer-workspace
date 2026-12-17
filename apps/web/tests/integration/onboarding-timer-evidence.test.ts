import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { cliTimerEvidence, webTimerEvidence } from "@/modules/onboarding/timer-evidence";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

type Plan = {
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Shared Hit Blocks": number;
  "Shared Read Blocks": number;
  Plans?: Plan[];
};

function planNodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}

async function expectBoundedPlan(query: Prisma.Sql, relation: string, index: string) {
  const [row] = await db.$queryRaw<{ "QUERY PLAN": [{ Plan: Plan }] }[]>(
    Prisma.sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
  );
  const nodes = planNodes(row!["QUERY PLAN"][0].Plan);
  const historyScans = nodes.filter((node) => node["Relation Name"] === relation);
  expect(historyScans.map((scan) => scan["Index Name"])).toEqual([index]);
  for (const scan of historyScans) {
    const rows = scan["Actual Rows"] + (scan["Rows Removed by Filter"] ?? 0);
    expect(rows * scan["Actual Loops"]).toBeLessThanOrEqual(20);
    expect(scan["Shared Hit Blocks"] + scan["Shared Read Blocks"]).toBeLessThan(100);
  }
}

it("uses the partial indexes with 10,000 sessions and 20,000 receipts, with or without a match", async () => {
  const { userId } = await createSignedInUser(db, "onboarding-history@example.test");
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
  const projects = await db.project.createManyAndReturn({
    data: Array.from({ length: 20 }, (_, i) => ({
      workspaceId,
      name: `Synthetic project ${i}`,
      creationKey: randomUUID(),
    })),
    select: { id: true },
  });
  const active = projects[0]!.id;
  const archived = (
    await db.project.create({
      data: {
        workspaceId,
        name: "Archived history",
        creationKey: randomUUID(),
        archivedAt: new Date(),
      },
    })
  ).id;

  await db.$executeRaw`
    INSERT INTO "ProjectTimerRequest" ("workspaceId", "requestKey", "inputRevision", action, "projectId")
    SELECT ${workspaceId}::uuid, gen_random_uuid(), n * 2, 'start',
           CASE WHEN n <= 5000 THEN ${active}::uuid ELSE ${archived}::uuid END
    FROM generate_series(1, 10000) AS n
  `;
  await db.$executeRaw`
    INSERT INTO "CompletedTimerSession"
      (id, "workspaceId", "projectId", "startRequestKey", "stoppedAt")
    SELECT gen_random_uuid(), "workspaceId", "projectId", "requestKey",
           '2026-01-01'::timestamptz + "inputRevision" * interval '1 second'
    FROM "ProjectTimerRequest" WHERE "workspaceId" = ${workspaceId}::uuid AND action = 'start'
  `;
  await db.$executeRaw`
    INSERT INTO "ProjectTimerRequest"
      ("workspaceId", "requestKey", "inputRevision", action, "terminalProjectId", billable)
    SELECT "workspaceId", gen_random_uuid(), "inputRevision" + 1, 'stop',
           CASE WHEN "projectId" = ${active}::uuid THEN "projectId" END, false
    FROM "ProjectTimerRequest" WHERE "workspaceId" = ${workspaceId}::uuid AND action = 'start'
  `;
  await db.$executeRaw`ANALYZE "CompletedTimerSession", "ProjectTimerRequest", "Project"`;

  const web = webTimerEvidence(workspaceId);
  const cli = cliTimerEvidence(workspaceId);
  async function checkPlans() {
    await expectBoundedPlan(
      web,
      "CompletedTimerSession",
      "CompletedTimerSession_onboarding_web_idx",
    );
    await expectBoundedPlan(cli, "ProjectTimerRequest", "ProjectTimerRequest_onboarding_cli_idx");
  }
  expect(await db.$queryRaw(web)).toEqual([]);
  expect(await db.$queryRaw(cli)).toEqual([{ started: false }]);
  await checkPlans();

  // Make the oldest stop a web stop and a different start a CLI start.
  await db.$executeRaw`
    UPDATE "CompletedTimerSession" SET "webStartedAndStopped" = true
    WHERE "workspaceId" = ${workspaceId}::uuid AND "stoppedAt" = '2026-01-01T00:00:02Z'
  `;
  await db.$executeRaw`
    UPDATE "ProjectTimerRequest" SET "gitCheckoutState" = 'detached'
    WHERE "workspaceId" = ${workspaceId}::uuid AND "inputRevision" = 4
  `;
  expect(await db.$queryRaw(web)).toEqual([{ projectId: active }]);
  expect(await db.$queryRaw(cli)).toEqual([{ started: true }]);
  await checkPlans();
});
