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
let acceptDefinition: string | undefined;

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
    const definition = await operator.query<{ body: string }>(
      "SELECT pg_get_functiondef('accept_herdr_submission()'::regprocedure) AS body",
    );
    acceptDefinition = definition.rows[0]!.body;
    const testClock = acceptDefinition.replace(
      'NEW."receivedAt" := clock_timestamp();',
      `NEW."receivedAt" := coalesce(nullif(current_setting('herdr_test.received_at', true), '')::timestamptz, clock_timestamp());`,
    );
    expect(testClock).not.toBe(acceptDefinition);
    await operator.query(testClock);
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
  if (acceptDefinition) await db.$executeRawUnsafe(acceptDefinition);
});

beforeEach(async () => {
  await resetTestDatabase(db);
  ({ userId } = await createSignedInUser(db, "herdr-activity-owner@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
});

type Baseline = ReturnType<typeof herdrBaseline>;
type ReadQuery = { sql: string; rows: number };

async function startStream(agents: string[], baseline?: { input: Baseline; receivedAt: string }) {
  const { id } = await runtime.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
    select: { id: true },
  });
  const base = baseline?.input ?? herdrBaseline(agents);
  async function submit(value: unknown, receivedAt?: string) {
    const input = HerdrSubmissionInput.parse(value);
    const insert = async (tx: Pick<PrismaClient, "$queryRaw">) => tx.$queryRaw<
      { id: string; attentionPositions: number[] }[]
    >`
      INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
        "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline")
      VALUES (${workspaceId}::uuid, ${id}::uuid, ${input.submissionId}::uuid,
        ${input.streamId}::uuid, ${input.sequence}, ${input.kind}, ${new Date(input.sentAt)},
        decode(repeat('00', 32), 'hex'), ${JSON.stringify("observations" in input ? input.observations : [])}::jsonb,
        ${input.kind === "baseline" && input.gapBeforeBaseline})
      RETURNING id, "attentionPositions"
    `;
    const [receipt] = receivedAt
      ? await runtime.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('herdr_test.received_at', ${receivedAt}, true)`;
          return insert(tx);
        })
      : await insert(runtime);
    expect(receipt?.id).toBeDefined();
    return receipt!;
  }
  await submit(base, baseline?.receivedAt);
  if (!baseline) await submit(herdrSignal(base, 1));

  async function monitor(checkedAt?: string, queries?: ReadQuery[]) {
    const client = runtime.$extends({
      query: {
        async $queryRaw({ args, query }) {
          const sql = (args as unknown as { text: string }).text;
          if (checkedAt && sql.includes("statement_timestamp()")) {
            return [{ checkedAt: new Date(checkedAt) }];
          }
          const result = await query(args);
          if (Array.isArray(result)) queries?.push({ sql, rows: result.length });
          return result;
        },
      },
    });
    const connection = vi
      .spyOn(database, "getDb")
      .mockReturnValueOnce(client as unknown as PrismaClient);
    try {
      const result = await getHerdrMonitoring(
        { authMethod: "session", userId, sessionId: randomUUID() },
        workspaceId,
      );
      if (checkedAt) expect(result.checkedAt).toBe(checkedAt);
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
    const { id: receiptId } = await submit(blocked);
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

const reviewTime = (ms: number) => new Date(Date.UTC(2026, 11, 15, 12) + ms).toISOString();

function reviewReceiptTime(sequence: number) {
  // 90 receipts in each UTC minute, then sequence 360 at noon.
  return -240_000 + Math.floor(sequence / 90) * 60_000 + (sequence % 90) * 20;
}

it.each([false, true])(
  "keeps continuous heartbeat coverage at the former receipt limit (extra Idle: %s)",
  async (extraIdle) => {
    const base = herdrBaseline([], reviewTime(-182_000));
    const [agent, other] = herdrBaseline([randomUUID(), randomUUID()]).observations;
    const { submit, monitor } = await startStream([], { input: base, receivedAt: base.sentAt });
    const heartbeats = new Map([
      [1, -181_980],
      [211, -99_850],
      [326, -23_600],
      [355, -4_750],
    ]);
    for (let sequence = 1; sequence <= (extraIdle ? 361 : 360); sequence++) {
      const heartbeat = heartbeats.get(sequence);
      let offset =
        heartbeat ??
        (sequence === 210 ? -100_500 : sequence === 361 ? 4_000 : reviewReceiptTime(sequence));
      if (sequence >= 2 && sequence < 90) offset += 58_000;
      if (sequence >= 90 && sequence < 180) offset += 3_000;
      if (sequence >= 212 && sequence < 270) offset += 23_000;
      if (sequence >= 327 && sequence < 355) offset += 39_000;
      if (sequence >= 356 && sequence < 360) offset += 58_000;
      const at = reviewTime(offset);
      const input =
        heartbeat !== undefined
          ? herdrSignal(base, sequence)
          : herdrObservation(
              base,
              sequence === 210 ? agent! : other!,
              sequence,
              sequence === 210 ? "working" : "idle",
              at,
            );
      await submit({ ...input, sentAt: at }, at);
    }

    const blocked = herdrObservation(
      base,
      agent!,
      extraIdle ? 362 : 361,
      "blocked",
      reviewTime(-12_000),
    );
    const receivedAt = reviewTime(4_000);
    const marker = await submit({ ...blocked, sentAt: receivedAt }, receivedAt);
    expect(marker.attentionPositions).toEqual([1]);
    expect(await monitor(receivedAt)).toMatchObject({
      coverage: "current",
      attention: [{ receiptId: marker.id, observedAt: reviewTime(-12_000) }],
    });
  },
  30_000,
);

it.each([false, true])(
  "keeps an expired blocked period closed to replay (extra Idle: %s)",
  async (extraIdle) => {
    const base = herdrBaseline([randomUUID()], reviewTime(-177_600));
    const idle = { ...base.observations[0]!, status: "idle" } as const;
    base.observations = [idle];
    const other = herdrBaseline([randomUUID()]).observations[0]!;
    const { submit, monitor } = await startStream([], {
      input: base,
      receivedAt: reviewTime(-182_000),
    });
    const heartbeats = new Map([
      [1, -181_980],
      [95, -177_000],
      [210, -100_500],
      [326, -23_600],
      [355, -4_750],
    ]);
    for (let sequence = 1; sequence <= (extraIdle ? 362 : 361); sequence++) {
      const heartbeat = heartbeats.get(sequence);
      let offset = heartbeat ?? reviewReceiptTime(sequence);
      if (sequence === 2) offset = -181_960;
      if (sequence >= 3 && sequence < 90) offset += 58_000;
      if (sequence > 95 && sequence < 180) offset += 3_000;
      if (sequence === 211) offset = -99_850;
      if (sequence >= 212 && sequence < 270) offset += 23_000;
      if (sequence >= 327 && sequence < 355) offset += 39_000;
      if (sequence >= 356 && sequence < 360) offset += 58_000;
      const at = reviewTime(offset);
      if (sequence === 2) {
        const observedAt = reviewTime(-177_200);
        const blocked = herdrObservation(base, idle, sequence, "blocked", observedAt);
        const receipt = await submit({ ...blocked, sentAt: observedAt }, at);
        expect(receipt.attentionPositions).toEqual([1]);
        expect((await monitor(reviewTime(-177_201))).attention).toEqual([]);
        expect((await monitor(observedAt)).attention).toMatchObject([{ receiptId: receipt.id }]);
      } else if (sequence === 211) {
        await submit(
          {
            ...herdrSignal(base, sequence),
            kind: "observations",
            sentAt: reviewTime(-130_000),
            observations: [idle],
          },
          at,
        );
      } else {
        const sentAt = reviewTime(Math.max(offset, -177_600));
        const input =
          heartbeat === undefined
            ? herdrObservation(base, other, sequence, "idle", sentAt)
            : herdrSignal(base, sequence);
        await submit({ ...input, sentAt }, at);
      }
    }

    expect((await monitor(reviewTime(40))).attention).toEqual([]);
    const sequence = extraIdle ? 363 : 362;
    const blocked = herdrObservation(base, idle, sequence, "blocked", reviewTime(-88_000));
    const receipt = await submit({ ...blocked, sentAt: reviewTime(-45_000) }, reviewTime(100));
    expect(receipt.attentionPositions).toEqual([]);
    expect(await monitor(reviewTime(100))).toMatchObject({ coverage: "current", attention: [] });
  },
  30_000,
);

it("uses the same bounded monitor reads with 256 readings per receipt and 450 receipts", async () => {
  const base = herdrBaseline([], reviewTime(-182_000));
  const { submit, monitor } = await startStream([], { input: base, receivedAt: base.sentAt });
  const agents = herdrBaseline(Array.from({ length: 256 }, () => randomUUID())).observations;
  async function fill(first: number, last: number) {
    for (let sequence = first; sequence <= last; sequence++) {
      const at = reviewTime(-182_000 + 400 * sequence);
      const signal = { ...herdrSignal(base, sequence), sentAt: at };
      if (sequence % 89 === 1) {
        await submit(signal, at);
      } else {
        await submit(
          {
            ...signal,
            kind: "observations",
            observations: agents.map((agent) => ({ ...agent, status: "idle", observedAt: at })),
          },
          at,
        );
      }
    }
  }

  await fill(1, 271);
  const control: ReadQuery[] = [];
  const first = await monitor(reviewTime(-73_600), control);
  await fill(272, 449);
  const loaded: ReadQuery[] = [];
  const second = await monitor(reviewTime(-2_400), loaded);

  expect(loaded).toEqual(control);
  expect(loaded.find(({ sql }) => sql.includes('SELECT "latestReading"'))?.rows).toBe(256);
  expect(loaded.find(({ sql }) => sql.includes('"attentionAt" AS "observedAt"'))).toMatchObject({
    sql: expect.stringContaining('FROM "HerdrAgentState"'),
    rows: 0,
  });
  expect(second).toMatchObject({ coverage: "current", attention: [], activity: { limited: true } });
  expect(second.activity.byAgentType).toEqual(first.activity.byAgentType);
}, 60_000);

it.each([89_999, 90_000])("checks alert expiry and a heartbeat interval of %i ms", async (gap) => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const { id, submit, monitor } = await startStream([], { input: base, receivedAt: base.sentAt });
  const firstHeartbeat = reviewTime(1_000);
  await submit({ ...herdrSignal(base, 1), sentAt: firstHeartbeat }, firstHeartbeat);

  const secondHeartbeatSentAt = reviewTime(1_001);
  await submit({ ...herdrSignal(base, 2), sentAt: secondHeartbeatSentAt }, firstHeartbeat);
  expect(await runtime.herdrCoverage.findFirst({ where: { deviceId: id } })).toMatchObject({
    startedAt: new Date(firstHeartbeat),
    heartbeatReceivedAt: new Date(firstHeartbeat),
    heartbeatObservedAt: new Date(secondHeartbeatSentAt),
  });

  const blockedAt = reviewTime(15_000);
  const blocked = herdrObservation(base, base.observations[0]!, 3, "blocked", blockedAt);
  const receipt = await submit({ ...blocked, sentAt: blockedAt }, reviewTime(10_000));
  expect(receipt.attentionPositions).toEqual([1]);
  expect((await monitor(reviewTime(14_999))).attention).toEqual([]);
  const attention = [{ receiptId: receipt.id, observedAt: blockedAt }];
  expect((await monitor(blockedAt)).attention).toMatchObject(attention);

  const renewedAt = reviewTime(1_000 + gap);
  await submit({ ...herdrSignal(base, 4), sentAt: renewedAt }, renewedAt);
  const later = reviewTime(95_000);
  const repeated = herdrObservation(base, base.observations[0]!, 5, "blocked", later);
  expect((await submit({ ...repeated, sentAt: later }, later)).attentionPositions).toEqual([]);
  expect(await monitor(reviewTime(104_999))).toMatchObject({
    coverage: "current",
    attention: gap === 89_999 ? attention : [],
  });
  expect((await monitor(reviewTime(105_000))).attention).toEqual([]);
});
