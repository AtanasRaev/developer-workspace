import { randomUUID } from "node:crypto";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { webhookRoleOperation } from "../../scripts/webhook-db-roles";
import { herdrBaseline, herdrObservation, herdrSignal } from "../fixtures/herdr-monitoring";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = database.getDb();
let runtime: PrismaClient;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  const testUrl = process.env.TEST_DATABASE_URL!;
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseIdentity(testUrl).host)) {
    throw new Error("Herdr activity tests require an isolated loopback PostgreSQL cluster.");
  }
  const url = new URL(testUrl);
  const operator = new Client(database.poolConfig(url.toString()));
  await operator.connect();
  try {
    const { rows } = await operator.query<{ name: string; installed: boolean }>(
      "SELECT current_database() AS name, to_regnamespace('devws_webhook') IS NOT NULL AS installed",
    );
    assertConnectedToTestDatabase(rows[0]!.name);
    if (!rows[0]!.installed) await webhookRoleOperation(operator, rows[0]!.name, "provision");
  } finally {
    await operator.end();
  }
  url.searchParams.set(
    "options",
    [url.searchParams.get("options"), "-c role=devws_app_runtime"].filter(Boolean).join(" "),
  );
  runtime = new PrismaClient({ adapter: new PrismaPg(database.poolConfig(url.toString())) });
  expect(await runtime.$queryRaw`SELECT current_user::text AS role`).toEqual([
    { role: "devws_app_runtime" },
  ]);
});

afterAll(async () => {
  await runtime?.$disconnect();
});

beforeEach(async () => {
  await resetTestDatabase(db);
  ({ userId } = await createSignedInUser(db, "herdr-activity-owner@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
});

async function startStream(agents: string[]) {
  const { id } = await runtime.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
    select: { id: true },
  });
  const base = herdrBaseline(agents);
  async function submit(value: unknown) {
    const input = HerdrSubmissionInput.parse(value);
    const [receipt] = await runtime.$queryRaw<{ id: string }[]>`
      INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
        "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline")
      VALUES (${workspaceId}::uuid, ${id}::uuid, ${input.submissionId}::uuid,
        ${input.streamId}::uuid, ${input.sequence}, ${input.kind}, ${new Date(input.sentAt)},
        decode(repeat('00', 32), 'hex'), ${JSON.stringify("observations" in input ? input.observations : [])}::jsonb,
        ${input.kind === "baseline" && input.gapBeforeBaseline})
      RETURNING id
    `;
    expect(receipt?.id).toBeDefined();
    return receipt!.id;
  }
  await submit(base);
  await submit(herdrSignal(base, 1));
  async function monitor() {
    const connection = vi.spyOn(database, "getDb").mockReturnValueOnce(runtime);
    try {
      const result = await getHerdrMonitoring(
        { authMethod: "session", userId, sessionId: randomUUID() },
        workspaceId,
      );
      return result.devices.find((device) => device.id === id)!;
    } finally {
      connection.mockRestore();
    }
  }
  const time = (offset: number) => new Date(Date.parse(base.sentAt) + offset).toISOString();
  return { id, base, submit, monitor, time };
}

it.each([
  { leavesSummary: "heartbeat", boundary: 257, renewals: [], summaryEvents: 1 },
  { leavesSummary: "Blocked receipt", boundary: 258, renewals: [117, 147, 177], summaryEvents: 0 },
])(
  "keeps the original alert when the $leavesSummary leaves the summary",
  async ({ boundary, renewals, summaryEvents }) => {
    const { base, submit, monitor, time } = await startStream([randomUUID(), randomUUID()]);
    const [first, second] = base.observations;
    const blocked = herdrObservation(base, first!, 2, "blocked", time(100));
    const receiptId = await submit(blocked);
    const attention = [
      {
        receiptId,
        agentSessionId: first!.agentSessionId,
        agentType: first!.agentType,
        observedAt: blocked.observations[0].observedAt,
      },
    ];
    const unrelated = (sequence: number) =>
      herdrObservation(base, second!, sequence, "idle", time(100 + sequence));

    for (let sequence = 3; sequence < boundary; sequence++) {
      await submit(renewals.includes(sequence) ? herdrSignal(base, sequence) : unrelated(sequence));
    }
    expect(await monitor()).toMatchObject({
      coverage: "current",
      activity: { limited: true, byAgentType: [{ attentionEvents: 1 }] },
      attention,
    });

    await submit(unrelated(boundary));
    expect(await monitor()).toMatchObject({
      coverage: "current",
      activity: { limited: true, byAgentType: [{ attentionEvents: summaryEvents }] },
      attention,
    });

    await submit(herdrObservation(base, first!, boundary + 1, "blocked", time(500)));
    expect((await monitor()).attention).toEqual(attention);
    await submit(herdrObservation(base, first!, boundary + 2, "idle", time(600)));
    expect((await monitor()).attention).toEqual([]);
  },
);

it.each(["one batch", "separate receipts", "replayed observation ID"] as const)(
  "keeps the Working interval for equal observation times in %s",
  async (variant) => {
    const { id, base, submit, monitor, time } = await startStream([]);
    // Put the first heartbeat before both observation times.
    const heartbeatAt = new Date(time(100));
    await db.$executeRaw`
      UPDATE "HerdrSubmission"
      SET "receivedAt" = CASE sequence WHEN 0 THEN "sentAt" ELSE ${heartbeatAt}::timestamptz END
      WHERE "deviceId" = ${id}::uuid AND sequence <= 1
    `;
    await db.$executeRaw`
      UPDATE "HerdrDevice" SET "freshAt" = ${heartbeatAt}
      WHERE id = ${id}::uuid
    `;
    const source = herdrBaseline([randomUUID()], time(500)).observations[0]!;
    const working = herdrObservation(base, source, 2, "working", time(500));
    const repeated = herdrObservation(base, source, 3, "working", time(500));
    const idle = herdrObservation(base, source, 4, "idle", time(1500));
    if (variant === "one batch") {
      await submit({
        ...working,
        observations: [working, repeated, idle].map(({ observations }, index) => ({
          ...observations[0],
          order: index + 1,
        })),
      });
    } else {
      await submit(working);
      await submit({
        ...repeated,
        observations:
          variant === "replayed observation ID" ? working.observations : repeated.observations,
      });
      await submit(idle);
    }

    expect(await monitor()).toMatchObject({
      coverage: "current",
      activity: {
        byAgentType: [{ observations: 3, observedMilliseconds: { working: 1000 } }],
      },
    });
  },
);
