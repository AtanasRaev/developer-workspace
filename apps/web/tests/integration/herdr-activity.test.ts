import { createHash, randomUUID } from "node:crypto";
import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { receiveHerdrSubmission } from "@/modules/herdr/intake";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { webhookRoleOperation } from "../../scripts/webhook-db-roles";
import {
  herdrBaseline,
  herdrObservation,
  herdrObservationBatch,
  herdrSignal,
} from "../fixtures/herdr-monitoring";
import { durableTrials } from "../fixtures/herdr-durable-model";
import { connectorTrial } from "../fixtures/herdr-connector";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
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
    acceptDefinition = await installHerdrReceiptClock(operator, testUrl);
  } finally {
    await operator.end();
  }
  url.searchParams.set(
    "options",
    [url.searchParams.get("options"), "-c role=devws_app_runtime"].filter(Boolean).join(" "),
  );
  runtime = new PrismaClient({
    adapter: new PrismaPg({ ...database.poolConfig(url.toString()), max: 1 }),
  });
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

async function startStream(
  agents: string[],
  baseline?: { input: Baseline; receivedAt: string; throughIntake?: boolean },
) {
  const secret = Buffer.alloc(32).toString("base64url");
  const { id } = await runtime.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: createHash("sha256").update(secret).digest() },
    select: { id: true },
  });
  const base = baseline?.input ?? herdrBaseline(agents);
  async function submit(value: unknown, receivedAt?: string, baselineBound = false) {
    const input = HerdrSubmissionInput.parse(value);
    if (baseline?.throughIntake) {
      // The runtime pool has one connection. Use the same receipt clock for the whole call.
      await runtime.$queryRaw`SELECT set_config('herdr_test.received_at', ${receivedAt!}, false)`;
      const connection = vi.spyOn(database, "getDb").mockReturnValue(runtime);
      try {
        await receiveHerdrSubmission(
          new Request("https://example.com/api/v1/herdr/intake", {
            method: "POST",
            headers: {
              authorization: `Bearer herdr1.${id}.${secret}`,
              "content-type": "application/json",
              ...(baselineBound ? { "herdr-baseline-bound": "1" } : {}),
            },
            body: JSON.stringify(input),
          }),
        );
        return await runtime.herdrSubmission.findUniqueOrThrow({
          where: { deviceId_submissionId: { deviceId: id, submissionId: input.submissionId } },
          select: { id: true, attentionPositions: true },
        });
      } finally {
        connection.mockRestore();
        await runtime.$queryRaw`SELECT set_config('herdr_test.received_at', '', false)`;
      }
    }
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

  async function monitor(checkedAt?: string, queries?: ReadQuery[], paging?: HerdrMonitoringQuery) {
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
        paging,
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

it.each(["one batch", "separate receipts"] as const)(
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
      await submit(repeated);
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
            observations: [{ ...idle, observationId: randomUUID() }],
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
            observations: agents.map((agent) => ({
              ...agent,
              status: "idle",
              observedAt: at,
              observationId: randomUUID(),
            })),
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
    startedAt: new Date(base.sentAt),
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

function startReviewStream(base: Baseline) {
  return startStream([], { input: base, receivedAt: base.sentAt, throughIntake: true });
}

function timedSignal(base: Baseline, sequence: number, ms: number, kind?: "gap") {
  return { ...herdrSignal(base, sequence, kind), sentAt: reviewTime(ms) };
}

function timedReading(
  base: Baseline,
  source: Baseline["observations"][number],
  sequence: number,
  status: Baseline["observations"][number]["status"],
  observed: number,
  sent = observed,
) {
  return {
    ...herdrObservation(base, source, sequence, status, reviewTime(observed)),
    sentAt: reviewTime(sent),
  };
}

it("reports the baseline minimum with the existing runtime database grants", async () => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 6_000), reviewTime(6_000));
  const next = {
    ...herdrBaseline([base.observations[0]!.agentSessionId], reviewTime(3_000)),
    gapBeforeBaseline: true,
  };
  next.observations[0]!.status = "working";
  await expect(submit(next, reviewTime(7_000), true)).rejects.toMatchObject({
    code: "CONFLICT",
    minimumBaselineAt: new Date(reviewTime(6_000)),
  });
  next.sentAt = reviewTime(6_000);
  next.observations[0]!.observedAt = next.sentAt;
  expect((await submit(next, reviewTime(7_000), true)).attentionPositions).toEqual([]);
  await submit(timedSignal(next, 1, 6_000), reviewTime(7_001), true);
  const blocked = timedReading(next, next.observations[0]!, 2, "blocked", 6_500);
  const alert = await submit(blocked, reviewTime(7_500), true);
  expect(alert.attentionPositions).toEqual([1]);
  expect((await monitor(reviewTime(7_500))).attention).toMatchObject([{ receiptId: alert.id }]);
});

it("review 234 keeps old observations in history after a replacement baseline", async () => {
  const base = herdrBaseline([], reviewTime(0));
  const [agent, known] = herdrBaseline([randomUUID(), randomUUID()]).observations;
  const { id, submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
  const working = timedReading(base, agent!, 2, "working", 2_000);
  const blocked = timedReading(base, agent!, 3, "blocked", 3_000);
  await submit(working, working.sentAt);
  const original = await submit(blocked, blocked.sentAt);
  expect(original.attentionPositions).toEqual([1]);
  expect((await monitor(blocked.sentAt)).attention).toMatchObject([{ receiptId: original.id }]);
  await submit(timedSignal(base, 4, 4_000, "gap"), reviewTime(4_000));
  expect((await monitor(reviewTime(4_000))).attention).toEqual([]);

  const next = { ...herdrBaseline([], reviewTime(5_000)), gapBeforeBaseline: true };
  await submit(next, next.sentAt);
  await submit(timedSignal(next, 1, 6_000), reviewTime(6_000));
  await submit(
    {
      ...timedSignal(next, 2, 7_000),
      kind: "observations",
      observations: working.observations.map((observation) => ({
        ...observation,
        observationId: randomUUID(),
      })),
    },
    reviewTime(7_000),
  );
  const replay = await submit(
    {
      ...timedSignal(next, 3, 8_000),
      kind: "observations",
      observations: blocked.observations.map((observation) => ({
        ...observation,
        observationId: randomUUID(),
      })),
    },
    reviewTime(8_000),
  );
  expect({
    positions: replay.attentionPositions,
    device: await monitor(reviewTime(8_000)),
    agents: await runtime.herdrAgentState.count({ where: { deviceId: id } }),
  }).toMatchObject({
    positions: [],
    device: {
      coverage: "current",
      readings: [],
      attention: [],
      activity: { byAgentType: [{ attentionEvents: 1 }] },
      history: expect.arrayContaining([expect.objectContaining({ observedAt: blocked.sentAt })]),
    },
    agents: 0,
  });

  // Even with a device clock ahead of the server, the baseline time supplies
  // both the lower bound and the preceding state.
  const seeded = herdrBaseline([known!.agentSessionId], reviewTime(10_000));
  await submit(seeded, reviewTime(9_000));
  await submit(timedSignal(seeded, 1, 10_001), reviewTime(9_001));
  const delayed = timedReading(seeded, known!, 2, "unknown", 9_999, 10_002);
  await submit(delayed, reviewTime(9_002));
  const valid = timedReading(seeded, known!, 3, "blocked", 10_001, 10_003);
  const alert = await submit(valid, reviewTime(9_003));
  expect(alert.attentionPositions).toEqual([1]);
  expect((await monitor(valid.observations[0].observedAt)).attention).toMatchObject([
    { receiptId: alert.id },
  ]);
});

it.each([
  [80_000, 81_000],
  [95_000, 96_000],
])(
  "review 234 excludes delayed readings observed at %i and %i ms after coverage renews",
  async (workingAt, blockedAt) => {
    const base = herdrBaseline([], reviewTime(0));
    const [agent, other] = herdrBaseline([randomUUID(), randomUUID()]).observations;
    const { id, submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    const idle = timedReading(base, other!, 2, "idle", 70_000);
    await submit(idle, idle.sentAt);
    expect((await monitor(reviewTime(91_000))).coverage).toBe("stale");
    await submit(timedSignal(base, 3, 100_000), reviewTime(100_000));
    const working = timedReading(base, agent!, 4, "working", workingAt, 101_000);
    const blocked = timedReading(base, agent!, 5, "blocked", blockedAt, 102_000);
    await submit(working, working.sentAt);
    const delayed = await submit(blocked, blocked.sentAt);
    expect({
      positions: delayed.attentionPositions,
      device: await monitor(blocked.sentAt),
    }).toMatchObject({
      positions: [],
      device: {
        coverage: "current",
        attention: [],
        activity: { byAgentType: [{ attentionEvents: 0 }] },
      },
    });

    await submit(timedSignal(base, 6, 104_000), reviewTime(103_000));
    const freshWorking = timedReading(base, agent!, 7, "working", 100_000, 105_000);
    const freshBlocked = timedReading(base, agent!, 8, "blocked", 101_000, 106_000);
    await submit(freshWorking, reviewTime(104_000));
    const alert = await submit(freshBlocked, reviewTime(105_000));
    expect(alert.attentionPositions).toEqual([1]);
    expect((await monitor(reviewTime(105_000))).attention).toMatchObject([{ receiptId: alert.id }]);
    const oldUnknown = timedReading(base, agent!, 9, "unknown", 99_999, 107_000);
    await submit(oldUnknown, reviewTime(106_000));
    expect(
      await runtime.herdrAgentState.findFirstOrThrow({
        where: { deviceId: id, agentSessionId: agent!.agentSessionId },
      }),
    ).toMatchObject({
      status: "blocked",
      maxObservedAt: new Date(reviewTime(101_000)),
      attentionReceiptId: alert.id,
    });
    expect((await monitor(reviewTime(106_000))).attention).toMatchObject([{ receiptId: alert.id }]);
  },
);

it.each([false, true])(
  "rejects cross-receipt observation ID reuse after alert expiry (changed times: %s)",
  async (changedTimes) => {
    const base = herdrBaseline([randomUUID()], reviewTime(0));
    const { id, submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 50), reviewTime(50));
    const source = base.observations[0]!;
    const working = timedReading(base, source, 2, "working", 100);
    const blocked = timedReading(base, source, 3, "blocked", 200);
    await submit(working, working.sentAt);
    const original = await submit(blocked, blocked.sentAt);
    expect(original.attentionPositions).toEqual([1]);
    await submit(timedSignal(base, 4, 80_000), reviewTime(80_000));
    expect((await monitor(reviewTime(90_199))).attention).toMatchObject([
      { receiptId: original.id },
    ]);
    expect((await monitor(reviewTime(90_200))).attention).toEqual([]);

    const replayAt = (input: typeof working, sequence: number, ms: number) => ({
      ...timedSignal(base, sequence, changedTimes ? ms : 50_000),
      kind: "observations",
      observations: input.observations.map((observation) => ({
        ...observation,
        observedAt: changedTimes ? reviewTime(ms) : observation.observedAt,
      })),
    });
    const before = await db.herdrDevice.findUniqueOrThrow({ where: { id } });
    const coverageBefore = await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } });
    const agentsBefore = await db.herdrAgentState.findMany({ where: { deviceId: id } });
    for (const replay of [replayAt(working, 5, 91_000), replayAt(blocked, 5, 92_000)]) {
      await expect(submit(replay, reviewTime(92_000))).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(await db.herdrDevice.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toEqual(
      coverageBefore,
    );
    expect(await db.herdrAgentState.findMany({ where: { deviceId: id } })).toEqual(agentsBefore);
    expect(await db.herdrSubmission.count({ where: { deviceId: id } })).toBe(5);
    const repeat = timedReading(base, source, 5, "blocked", 93_000);
    expect((await submit(repeat, repeat.sentAt)).attentionPositions).toEqual([]);
    expect((await monitor(repeat.sentAt)).attention).toEqual([]);
  },
);

it("review 234 flags each truncated list and includes alerts for agents outside the first 256", async () => {
  const ids = Array.from({ length: 257 }, () => randomUUID()).sort();
  const base = herdrBaseline(ids.slice(0, 256), reviewTime(0));
  base.observations = base.observations.map((item) => ({ ...item, status: "working" }));
  const overflow = herdrBaseline([ids[256]!]).observations[0]!;
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 50), reviewTime(50));
  const working = timedReading(base, overflow, 2, "working", 100);
  await submit(working, working.sentAt);
  const agentsOnly = await monitor(working.sentAt);

  const blocked = {
    ...timedSignal(base, 3, 200),
    kind: "observations",
    observations: base.observations.map((item) => ({
      ...item,
      status: "blocked",
      observedAt: reviewTime(200),
      observationId: randomUUID(),
    })),
  };
  expect((await submit(blocked, blocked.sentAt)).attentionPositions).toHaveLength(256);
  const last = timedReading(base, overflow, 4, "blocked", 200);
  const marker = await submit(last, last.sentAt);
  expect(marker.attentionPositions).toEqual([1]);
  const result = await monitor(last.sentAt);
  expect(agentsOnly).toMatchObject({ readingsTruncated: true, attentionTruncated: false });
  expect(result).toMatchObject({
    readingsTruncated: true,
    attentionTruncated: true,
    activity: { limited: false, byAgentType: [{ attentionEvents: 257 }] },
  });
  expect(result.readings.map(({ agentSessionId }) => agentSessionId)).toEqual(ids.slice(0, 256));
  expect(result.attention.map(({ agentSessionId }) => agentSessionId)).toEqual(
    ids.slice(-20).reverse(),
  );
  const reached = result.attention.map(({ agentSessionId }) => agentSessionId);
  let page = result;
  for (let pageNumber = 2; pageNumber <= 13; pageNumber++) {
    page = await monitor(
      last.sentAt,
      undefined,
      HerdrMonitoringQuery.parse({ olderAlerts: page.olderAlertCursor }),
    );
    expect(page.attentionTruncated).toBe(pageNumber < 13);
    reached.push(...page.attention.map(({ agentSessionId }) => agentSessionId));
  }
  expect(reached).toEqual([...ids].reverse());
});

it.each([true, false])(
  "review 236 keeps a cleared alert closed after stream replacement (clock rollback: %s)",
  async (rollback) => {
    const { id, base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
    const [agent] = herdrBaseline([randomUUID()]).observations;
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    const working = timedReading(base, agent!, 2, "working", 2_000);
    const blocked = timedReading(base, agent!, 3, "blocked", 3_000);
    await submit(working, working.sentAt);
    expect((await submit(blocked, blocked.sentAt)).attentionPositions).toEqual([1]);
    expect((await monitor(blocked.sentAt)).attention).toHaveLength(1);
    await submit(timedSignal(base, 4, 4_000, "gap"), reviewTime(4_000));
    expect((await monitor(reviewTime(4_000))).attention).toEqual([]);

    const shift = rollback ? 4_000 : 0;
    const next = { ...herdrBaseline([], reviewTime(5_000 - shift)), gapBeforeBaseline: true };
    await submit(next, reviewTime(5_000));
    await submit(timedSignal(next, 1, 6_000 - shift), reviewTime(6_000));
    await submit(
      {
        ...timedSignal(next, 2, 7_000 - shift),
        kind: "observations",
        observations: working.observations.map((observation) => ({
          ...observation,
          observationId: randomUUID(),
        })),
      },
      reviewTime(7_000),
    );
    const replay = await submit(
      {
        ...timedSignal(next, 3, 8_000 - shift),
        kind: "observations",
        observations: blocked.observations.map((observation) => ({
          ...observation,
          observationId: randomUUID(),
        })),
      },
      reviewTime(8_000),
    );
    expect({
      positions: replay.attentionPositions,
      monitor: await monitor(reviewTime(8_000)),
      agentCount: await runtime.herdrAgentState.count({ where: { deviceId: id } }),
    }).toMatchObject({
      positions: [],
      monitor: { readings: [], attention: [], activity: { byAgentType: [{ attentionEvents: 1 }] } },
      agentCount: 0,
    });
  },
);

it.each([
  [100_000, 95_000, 96_000, false],
  [94_000, 95_000, 96_000, false],
  [100_000, 101_000, 102_000, true],
  [105_000, 101_000, 102_000, false],
  [94_000, 98_000, 102_000, true],
] as const)(
  "review 236 checks renewal sent at %i ms and readings at %i and %i ms (alert: %s)",
  async (sent, workingAt, blockedAt, alert) => {
    const { id, base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
    const [agent, other] = herdrBaseline([randomUUID(), randomUUID()]).observations;
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    for (const [sequence, at] of [
      [2, 70_000],
      [3, 98_000],
    ] as const) {
      await submit(timedReading(base, other!, sequence, "idle", at), reviewTime(at));
    }
    expect((await monitor(reviewTime(98_000))).readings).toMatchObject([
      { agentSessionId: other!.agentSessionId, observedAt: reviewTime(98_000) },
    ]);
    await submit(timedSignal(base, 4, sent), reviewTime(100_000));
    await submit(timedReading(base, agent!, 5, "working", workingAt, 101_000), reviewTime(101_000));
    const blocked = await submit(
      timedReading(base, agent!, 6, "blocked", blockedAt, 102_000),
      reviewTime(102_000),
    );
    expect({
      positions: blocked.attentionPositions,
      monitor: await monitor(reviewTime(102_000)),
      agent: await runtime.herdrAgentState.findFirst({
        where: { deviceId: id, agentSessionId: agent!.agentSessionId },
      }),
    }).toMatchObject({
      positions: alert ? [1] : [],
      monitor: {
        attention: alert ? [{ receiptId: blocked.id }] : [],
        activity: { byAgentType: [{ attentionEvents: Number(alert) }] },
      },
      agent: alert ? { status: "blocked" } : null,
    });
    await submit(timedSignal(base, 7, 110_000), reviewTime(110_000));
    expect(await runtime.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toMatchObject(
      {
        startedAt: new Date(reviewTime(Math.max(sent, 98_000))),
      },
    );
  },
);

it("review 236 excludes a pre-baseline reading for a new agent after expiry", async () => {
  const { id, base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
  const [agent, other] = herdrBaseline([randomUUID(), randomUUID()]).observations;
  await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
  await submit(timedReading(base, other!, 2, "idle", 40_000), reviewTime(40_000));
  const blocked = await submit(
    timedReading(base, agent!, 3, "blocked", -1_000, 50_000),
    reviewTime(92_000),
  );
  await submit(timedSignal(base, 4, 100_000), reviewTime(100_000));
  expect({
    positions: blocked.attentionPositions,
    device: await monitor(reviewTime(100_000)),
    agentCount: await runtime.herdrAgentState.count({
      where: { deviceId: id, agentSessionId: agent!.agentSessionId },
    }),
  }).toMatchObject({
    positions: [],
    device: {
      coverage: "current",
      readings: [{ agentSessionId: other!.agentSessionId }],
      attention: [],
      activity: { byAgentType: [{ observations: 2, attentionEvents: 0 }] },
    },
    agentCount: 0,
  });
});

it.each([90_999, 91_000, 92_000])(
  "review 236 preserves the observation lower bound at receipt time %i ms",
  async (received) => {
    const base = herdrBaseline([randomUUID()], reviewTime(0));
    const [agent] = base.observations;
    agent!.status = "working";
    const [other, unseen] = herdrBaseline([randomUUID(), randomUUID()]).observations;
    const { id, submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    await submit(timedReading(base, other!, 2, "idle", 40_000), reviewTime(40_000));
    const state = () =>
      runtime.herdrAgentState.findMany({
        where: { deviceId: id },
        orderBy: { agentSessionId: "asc" },
      });
    const before = await state();
    const delayed = timedReading(base, agent!, 3, "blocked", -1_000, 50_000);
    const done = timedReading(base, unseen!, 3, "done", -500, 50_000).observations[0];
    const receipt = await submit(
      { ...delayed, observations: [delayed.observations[0], { ...done, order: 2 }] },
      reviewTime(received),
    );
    const during = await state();
    await submit(timedSignal(base, 4, 100_000), reviewTime(100_000));
    const after = await monitor(reviewTime(100_000));
    expect({ positions: receipt.attentionPositions, during, after: await state() }).toEqual({
      positions: [],
      during: before,
      after: before,
    });
    expect(after.readings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ agentSessionId: agent!.agentSessionId, status: "working" }),
      ]),
    );
    expect(after.readings).toHaveLength(2);
    expect(after.activity.byAgentType).toMatchObject([{ observations: 4, attentionEvents: 0 }]);
  },
);

it.each([true, false])(
  "review 236 records a forward clock jump under continuous coverage (jump: %s)",
  async (jump) => {
    const base = herdrBaseline([randomUUID()], reviewTime(0));
    const [agent] = base.observations;
    agent!.status = "working";
    const { submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    await submit(timedSignal(base, 2, jump ? 90_000 : 85_000), reviewTime(85_000));
    const receipt = await submit(
      timedReading(base, agent!, 3, "blocked", jump ? 94_000 : 89_000),
      reviewTime(89_000),
    );
    const device = await monitor(reviewTime(94_000));
    expect(receipt.attentionPositions).toEqual(jump ? [] : [1]);
    expect(device.attention).toEqual(
      jump ? [] : [expect.objectContaining({ receiptId: receipt.id })],
    );
    expect(device.readings).toMatchObject([{ status: "blocked" }]);
  },
);

it.each([true, false])(
  "review 236 records rollback ordering under continuous coverage (rollback: %s)",
  async (rollback) => {
    const { id, base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
    const [agent] = herdrBaseline([randomUUID()]).observations;
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    await submit(timedReading(base, agent!, 2, "working", 2_000), reviewTime(2_000));
    const shift = rollback ? 2_000 : 0;
    await submit(timedReading(base, agent!, 3, "unknown", 3_000 - shift), reviewTime(3_000));
    await submit(timedSignal(base, 4, 4_000 - shift), reviewTime(4_000));
    const receipt = await submit(
      timedReading(base, agent!, 5, "blocked", 5_000 - shift),
      reviewTime(5_000),
    );
    expect(receipt.attentionPositions).toEqual(rollback ? [1] : []);
    expect((await monitor(reviewTime(5_000))).attention).toEqual(
      rollback ? [expect.objectContaining({ receiptId: receipt.id })] : [],
    );
    expect(await runtime.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toMatchObject(
      {
        startedAt: new Date(reviewTime(0)),
      },
    );
  },
);

it.each([
  { replay: "unchanged", gapSentAt: 1_000, positions: [] },
  { replay: "omitted", gapSentAt: 1_000, positions: [] },
  { replay: "unchanged", gapSentAt: 2_001, positions: [] },
  { replay: "new ID", gapSentAt: 2_001, positions: [] },
  { replay: "new ID", gapSentAt: 1_000, positions: [1] },
] as const)(
  "checks observation ID reuse at the coverage start ($replay, gap sent at $gapSentAt ms)",
  async ({ replay, gapSentAt, positions }) => {
    const { id, base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
    const [agent] = herdrBaseline([randomUUID()]).observations;
    await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
    const working = timedReading(base, agent!, 2, "working", 2_000);
    await submit(working, reviewTime(2_000));
    await submit(timedSignal(base, 3, gapSentAt, "gap"), reviewTime(3_000));

    const next = { ...herdrBaseline([], reviewTime(1_000)), gapBeforeBaseline: true };
    await submit(next, reviewTime(4_000));
    await submit(timedSignal(next, 1, 1_500), reviewTime(5_000));
    if (replay !== "omitted") {
      const input = {
        ...timedSignal(next, 2, 2_000),
        kind: "observations",
        observations:
          replay === "unchanged"
            ? working.observations
            : working.observations.map((observation) => ({
                ...observation,
                observationId: randomUUID(),
              })),
      };
      if (replay === "unchanged") {
        const before = await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } });
        await expect(submit(input, reviewTime(6_000))).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toEqual(
          before,
        );
        expect(await db.herdrAgentState.count({ where: { deviceId: id } })).toBe(0);
      } else {
        await submit(input, reviewTime(6_000));
      }
    }

    const blocked = timedReading(next, agent!, replay === "new ID" ? 3 : 2, "blocked", 3_000);
    const receipt = await submit(blocked, reviewTime(7_000));
    expect(await runtime.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toMatchObject(
      {
        startedAt: new Date(reviewTime(Math.max(2_000, gapSentAt))),
      },
    );
    expect(receipt.attentionPositions).toEqual(positions);
    expect((await monitor(reviewTime(7_000))).attention).toEqual(
      positions.length ? [expect.objectContaining({ receiptId: receipt.id })] : [],
    );
  },
);

async function startReviewAlertStream(count: number) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const base = herdrBaseline(ids, reviewTime(0));
  base.observations = base.observations.map((observation) => ({
    ...observation,
    status: "working",
  }));
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
  await submit(
    herdrObservationBatch(base, base.observations, 2, "blocked", reviewTime(2_000)),
    reviewTime(2_000),
  );
  function pageAt(ms: number, query?: { olderAlerts?: string; newerAlerts?: string }) {
    return monitor(reviewTime(ms), undefined, HerdrMonitoringQuery.parse(query ?? {}));
  }
  return { ids, base, submit, pageAt };
}

it.each([21, 41])("review 238 pages newer after the oldest of %i alerts clears", async (count) => {
  const { ids, base, submit, pageAt } = await startReviewAlertStream(count);
  const first = await pageAt(2_000);
  const previous =
    count === 21 ? first : await pageAt(2_000, { olderAlerts: first.olderAlertCursor! });
  expect(previous.attention.map(({ agentSessionId }) => agentSessionId)).toEqual(
    ids.slice(1, 21).reverse(),
  );
  const oldest = { olderAlerts: previous.olderAlertCursor! };
  const last = await pageAt(2_000, oldest);
  expect(last.attention).toMatchObject([{ agentSessionId: ids[0] }]);

  await submit(timedReading(base, base.observations[0]!, 3, "idle", 3_000), reviewTime(3_000));
  const empty = await pageAt(3_000, oldest);
  expect(empty).toMatchObject({ attention: [], attentionTruncated: false, olderAlertCursor: null });
  const returnCursor = count === 21 ? last.newerAlertCursor : empty.newerAlertCursor;
  expect(returnCursor).not.toBeNull();
  const returned = await pageAt(3_000, { newerAlerts: returnCursor! });
  expect(returned).toMatchObject({
    attention: previous.attention,
    attentionTruncated: false,
    olderAlertCursor: null,
  });
  if (count === 41) {
    expect(await pageAt(3_000, { newerAlerts: returned.newerAlertCursor! })).toMatchObject({
      attention: first.attention,
      attentionTruncated: true,
      olderAlertCursor: expect.any(String),
      newerAlertCursor: null,
    });
  }
});

it("review 240 omits the newer cursor after all 20 newer alerts clear", async () => {
  const { ids, base, submit, pageAt } = await startReviewAlertStream(41);
  const first = await pageAt(2_000);
  expect(first.attention.map(({ agentSessionId }) => agentSessionId)).toEqual(
    ids.slice(21).reverse(),
  );
  expect(first.olderAlertCursor).toEqual(expect.any(String));

  await submit(
    herdrObservationBatch(base, base.observations.slice(21), 3, "idle", reviewTime(3_000)),
    reviewTime(3_000),
  );
  const older = await pageAt(3_000, { olderAlerts: first.olderAlertCursor! });
  expect(older.attention.map(({ agentSessionId }) => agentSessionId)).toEqual(
    ids.slice(1, 21).reverse(),
  );
  expect(older.attentionTruncated).toBe(true);
  expect(older.olderAlertCursor).toEqual(expect.any(String));
  const last = await pageAt(3_000, { olderAlerts: older.olderAlertCursor! });
  expect(last).toMatchObject({
    attention: [{ agentSessionId: ids[0] }],
    attentionTruncated: false,
    olderAlertCursor: null,
    newerAlertCursor: expect.any(String),
  });
  expect(older.newerAlertCursor).toBeNull();
});

it("review 236 reaches the oldest alert when a newer alert clears between pages", async () => {
  const { base, submit, monitor } = await startReviewStream(herdrBaseline([], reviewTime(0)));
  const agents = herdrBaseline(Array.from({ length: 21 }, () => randomUUID())).observations;
  await submit(timedSignal(base, 1, 1_000), reviewTime(1_000));
  for (const [sequence, status] of [
    [2, "working"],
    [3, "blocked"],
  ] as const) {
    await submit(
      {
        ...timedSignal(base, sequence, sequence * 1_000),
        kind: "observations",
        observations: agents.map((item) => ({
          ...item,
          status,
          observedAt: reviewTime(sequence * 1_000),
          observationId: randomUUID(),
        })),
      },
      reviewTime(sequence * 1_000),
    );
  }
  const first = await monitor(reviewTime(3_000));
  expect(first.attention.map(({ agentSessionId }) => agentSessionId)).toEqual(
    agents
      .slice(1)
      .reverse()
      .map(({ agentSessionId }) => agentSessionId),
  );
  expect(first.attentionTruncated).toBe(true);
  await submit(timedReading(base, agents.at(-1)!, 4, "idle", 4_000), reviewTime(4_000));
  const paging = HerdrMonitoringQuery.parse({ olderAlerts: first.olderAlertCursor });
  const older = await monitor(reviewTime(4_000), undefined, paging);
  expect(older.attention).toMatchObject([{ agentSessionId: agents[0]!.agentSessionId }]);
  expect(older.attentionTruncated).toBe(false);
  const newer = await monitor(
    reviewTime(4_000),
    undefined,
    HerdrMonitoringQuery.parse({ newerAlerts: older.newerAlertCursor }),
  );
  expect(newer.attention).toEqual([...first.attention.slice(1), ...older.attention]);
  expect(newer.newerAlertCursor).toBeNull();

  for (const index of [0, 1]) {
    const otherScope = [...paging.olderAlerts!];
    otherScope[index] = randomUUID();
    const firstPage = await monitor(
      reviewTime(4_000),
      undefined,
      HerdrMonitoringQuery.parse({ olderAlerts: otherScope.join("~") }),
    );
    expect(firstPage.attention).toEqual(newer.attention);
    expect(firstPage.newerAlertCursor).toBeNull();
  }
  for (const [index, invalid] of [
    [0, "device"],
    [1, "stream"],
    [2, "yesterday"],
    [3, "2147483648"],
    [4, "257"],
    [5, "agent"],
  ] as const) {
    const fields = [...paging.olderAlerts!];
    fields[index] = invalid;
    expect(HerdrMonitoringQuery.safeParse({ olderAlerts: fields.join("~") }).success).toBe(false);
  }
  expect(
    HerdrMonitoringQuery.safeParse({
      olderAlerts: first.olderAlertCursor,
      newerAlerts: older.newerAlertCursor,
    }).success,
  ).toBe(false);

  await submit(timedReading(base, agents[0]!, 5, "idle", 5_000), reviewTime(5_000));
  const emptied = await monitor(reviewTime(5_000), undefined, paging);
  expect(emptied.attention).toEqual([]);
  expect(emptied.olderAlertCursor).toBeNull();
  const returned = await monitor(
    reviewTime(5_000),
    undefined,
    HerdrMonitoringQuery.parse({ newerAlerts: emptied.newerAlertCursor }),
  );
  expect(returned.attention).toEqual(first.attention.slice(1));
});

it("checks provider values under the runtime role before it updates coverage", async () => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const source = base.observations[0]!;
  source.provider = "herdr-core";
  const { id, submit, monitor } = await startStream([], { input: base, receivedAt: base.sentAt });
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const blocked = timedReading(base, source, 2, "blocked", 4000);
  const sample = blocked.observations[0]!;
  const other = { ...sample, provider: "herdr", observationId: randomUUID(), order: 2 };
  // Bypass the API schema. Each rejected insert must leave sequence 2 available.
  await runtime.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('herdr_test.received_at', ${blocked.sentAt}, true)`;
    for (const [sequence, stream, kind, observations] of [
      [2, base.streamId, "observations", [other]],
      [2, base.streamId, "observations", [sample, other]],
      [0, randomUUID(), "baseline", [sample, other]],
      [0, randomUUID(), "baseline", [{ ...sample, provider: "other" }]],
      [0, randomUUID(), "baseline", [{ ...sample, provider: undefined }]],
    ] as const) {
      expect(
        await tx.$executeRaw`
        INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
          sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline")
        VALUES (${workspaceId}::uuid, ${id}::uuid, gen_random_uuid(), ${stream}::uuid,
          ${sequence}, ${kind}, ${new Date(blocked.sentAt)}, decode(repeat('00', 32), 'hex'),
          ${JSON.stringify(observations)}::jsonb, false)
      `,
      ).toBe(0);
    }
  });
  const receipt = await submit(blocked, reviewTime(4000));
  expect(await monitor(reviewTime(5000))).toMatchObject({
    coverage: "current",
    readings: [{ provider: "herdr-core", status: "blocked" }],
    attention: [{ receiptId: receipt.id }],
    activity: {
      byAgentType: [
        { observations: 2, attentionEvents: 1, observedMilliseconds: { working: 3000 } },
      ],
    },
  });
  expect(await db.herdrAgentIdentity.findFirst({ where: { deviceId: id } })).toMatchObject({
    agentSessionId: source.agentSessionId,
    sequence: 2,
  });
});

function durableInventory(
  ids: string[],
  ms: number,
  status: "working" | "blocked" | "done" = "working",
) {
  const base = herdrBaseline(ids, reviewTime(ms));
  base.durableSessions = true;
  for (const [i, r] of base.observations.entries()) {
    r.slotId = i.toString(16).padStart(64, "0");
    r.status = status;
  }
  return base;
}

it.each([
  { prior: "working", count: 1 },
  { prior: "blocked", count: 0 },
  { prior: "idle", count: 0 },
  { prior: "unknown", count: 0 },
  { prior: "done", count: 0 },
] as const)("checks finished turns from $prior to Done", async ({ prior, count }) => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const agent = base.observations[0]!;
  agent.status = prior;
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const done = timedReading(base, agent, 2, "done", 2000);
  await submit(done, done.sentAt);
  await submit(done, done.sentAt);
  await submit(timedReading(base, agent, 3, "done", 3000), reviewTime(3000));
  expect((await monitor(reviewTime(4000))).activity.byAgentType).toMatchObject([
    { finishedTurns: count, attentionEvents: 0 },
  ]);
});

it("saves finished turns by batch position and keeps attention separate", async () => {
  const { base, submit, monitor } = await startStream([]);
  const [a, b] = herdrBaseline().observations;
  const readings = [
    "done",
    "working",
    "working",
    "done",
    "done",
    "working",
    "done",
    "blocked",
    "done",
  ] as const;
  const batch = {
    ...herdrSignal(base, 2),
    kind: "observations",
    observations: readings.map((status, index) => ({
      ...(index === 2 ? b! : a!),
      status,
      observationId: randomUUID(),
      order: index + 1,
      observedAt: new Date(Date.parse(base.sentAt) + 100 + index).toISOString(),
    })),
  };
  const saved = await submit(batch);
  expect(saved.attentionPositions).toEqual([8]);
  expect(
    await runtime.herdrAlert.findMany({
      where: { receiptId: saved.id },
      orderBy: { position: "asc" },
    }),
  ).toMatchObject([
    { position: 4, kind: "finished", resolvedAt: null },
    { position: 7, kind: "finished", resolvedAt: null },
    { position: 8, kind: "attention", resolvedAt: null },
  ]);
  expect(
    await runtime.$queryRaw`SELECT "finishedPositions" FROM "HerdrSubmission" WHERE id=${saved.id}::uuid`,
  ).toEqual([{ finishedPositions: [4, 7] }]);
  expect((await monitor()).activity.byAgentType).toMatchObject([
    { sessions: 2, finishedTurns: 2, attentionEvents: 1 },
  ]);
});

it.each([89_999, 90_000])("checks finished turns when Done arrives %i ms late", async (age) => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  await submit(timedSignal(base, 2, 60000), reviewTime(60000));
  await submit(
    timedReading(base, base.observations[0]!, 3, "done", 10000, 65000),
    reviewTime(10000 + age),
  );
  expect((await monitor(reviewTime(101000))).activity.byAgentType).toMatchObject([
    { finishedTurns: Number(age < 90_000) },
  ]);
});

it.each([
  "no heartbeat",
  "gap",
  "expired",
  "late",
  "tie",
  "different type",
  "legacy age",
  "revoked",
] as const)("excludes finished turns with %s", async (reason) => {
  const base = herdrBaseline([randomUUID()], reviewTime(0));
  const { id, submit, monitor } = await startReviewStream(base);
  let seq = 0;
  async function signal(ms: number, kind?: "gap") {
    await submit(timedSignal(base, ++seq, ms, kind), reviewTime(ms));
  }
  if (reason !== "no heartbeat") await signal(1000);
  if (reason === "gap") await signal(2000, "gap");
  if (reason === "legacy age") await signal(60000);
  if (reason === "expired") await signal(91000);
  const agent = { ...base.observations[0]! };
  if (reason === "different type") agent.agentType = "claude";
  if (reason === "late" || reason === "tie")
    await submit(timedReading(base, agent, ++seq, "working", 3000), reviewTime(3000));
  const time = reason === "expired" || reason === "legacy age" ? 92000 : 4000;
  const input = timedReading(
    base,
    agent,
    ++seq,
    "done",
    reason === "late" ? 2000 : reason === "tie" ? 3000 : time,
    time,
  );
  if (reason === "revoked") {
    await db.herdrDevice.update({ where: { id }, data: { revokedAt: new Date(reviewTime(3500)) } });
    await expect(submit(input, input.sentAt)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  } else if (reason === "gap") {
    await expect(submit(input, input.sentAt)).rejects.toMatchObject({ code: "CONFLICT" });
  } else await submit(input, input.sentAt);
  expect(
    await runtime.$queryRaw`SELECT "finishedPositions" FROM "HerdrSubmission" WHERE "deviceId"=${id}::uuid AND cardinality("finishedPositions")>0`,
  ).toEqual([]);
  expect(
    (await monitor(reviewTime(time + 1000))).activity.byAgentType.every(
      (row) => row.finishedTurns === 0,
    ),
  ).toBe(true);
});

it.each([
  "baseline",
  "reading",
  "gapBeforeBaseline",
  "gap",
  "expired",
  "replaced",
  "ended",
] as const)("checks durable finished turns after quiet work with %s", async (form) => {
  const ids = [randomUUID(), randomUUID()];
  const base = durableInventory(ids, 0);
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  await submit(timedSignal(base, 2, 60000), reviewTime(60000));
  if (form === "reading") {
    await submit(timedReading(base, base.observations[1]!, 3, "done", 120000), reviewTime(120000));
  } else {
    if (form === "gap") await submit(timedSignal(base, 3, 100000, "gap"), reviewTime(100000));
    const next = durableInventory(
      [ids[0]!, form === "replaced" ? randomUUID() : ids[1]!],
      form === "expired" ? 150000 : 120000,
    );
    next.gapBeforeBaseline = form === "gapBeforeBaseline" || form === "gap";
    if (form === "ended") {
      next.endedSessionIds = [ids[1]!];
      next.observations.pop();
    } else next.observations[1]!.status = "done";
    await submit(next, next.sentAt);
  }
  expect(await runtime.herdrAlert.count({ where: { workspaceId, kind: "finished" } })).toBe(
    Number(form === "reading" || form === "baseline"),
  );
  expect((await monitor(reviewTime(151000))).activity.byAgentType).toMatchObject([
    { finishedTurns: Number(form === "reading" || form === "baseline"), attentionEvents: 0 },
  ]);
});

it("resolves only the matching position before the receipt exists", async () => {
  const base = durableInventory([randomUUID()], 0);
  const { submit } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const batch = {
    ...timedSignal(base, 2, 6000),
    kind: "observations",
    observations: (["blocked", "working", "blocked"] as const).map((status, i) => ({
      ...base.observations[0]!,
      order: i + 1,
      status,
      observationId: randomUUID(),
      observedAt: reviewTime(2000 + i * 1000),
    })),
  };
  const receipt = await submit(batch, batch.sentAt);
  expect(receipt.attentionPositions).toEqual([1, 3]);
  expect(
    await runtime.herdrAlert.findMany({
      where: { receiptId: receipt.id },
      orderBy: { position: "asc" },
    }),
  ).toMatchObject([
    { position: 1, resolvedAt: new Date(reviewTime(3000)) },
    { position: 3, resolvedAt: null },
  ]);
});

it("carries the exact baseline alert through quiet streams until each agent resumes", async () => {
  const ids = [randomUUID(), randomUUID()];
  const base = durableInventory(ids, 0);
  const { submit, monitor, id } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const blocked = durableInventory(ids, 2000, "blocked");
  const receipt = await submit(blocked, blocked.sentAt);
  await submit(blocked, blocked.sentAt);
  await submit(timedSignal(blocked, 1, 3000), reviewTime(3000));
  await submit(timedSignal(blocked, 2, 60000), reviewTime(60000));
  await submit(
    timedReading(blocked, blocked.observations[1]!, 3, "blocked", 100000),
    reviewTime(100000),
  );
  const next = durableInventory(ids, 110000, "blocked");
  next.observations[0]!.status = "working";
  await submit(next, next.sentAt);
  await submit(timedSignal(next, 1, 111000), reviewTime(111000));
  expect((await monitor(reviewTime(111500))).attention).toEqual([]);
  const where = { deviceId: id };
  expect(
    await runtime.herdrAgentState.findFirst({ where: { ...where, agentSessionId: ids[1] } }),
  ).toMatchObject({ attentionReceiptId: receipt.id, attentionPosition: 2, attentionAt: null });
  const alerts = () => runtime.herdrAlert.findMany({ where, orderBy: { position: "asc" } });
  expect(await alerts()).toMatchObject(
    ids.map((agentSessionId, i) => ({
      agentSessionId,
      kind: "attention",
      receiptId: receipt.id,
      position: i + 1,
      observedAt: new Date(blocked.sentAt),
      resolvedAt: i ? null : new Date(next.sentAt),
    })),
  );
  const resume = timedReading(next, next.observations[1]!, 2, "working", 112000, 113000);
  await submit(resume, resume.sentAt);
  await submit(resume, resume.sentAt);
  await submit(timedSignal(next, 3, 114000, "gap"), reviewTime(114000));
  expect((await alerts()).map((a) => a.resolvedAt?.toISOString())).toEqual([
    next.sentAt,
    reviewTime(112000),
  ]);
});

it.each([
  "idle",
  "done",
  "unknown",
  "gap",
  "expired",
  "carry expired",
  "ended",
  "replaced",
  "late",
  "tie",
] as const)("leaves attention historical after %s", async (reason) => {
  const ids = [randomUUID(), randomUUID()];
  const base = durableInventory(ids, 0);
  const { submit, id } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const a = base.observations[1]!;
  const event = timedReading(base, a, 2, "blocked", 3000);
  await submit(event, event.sentAt);
  await submit(event, event.sentAt);
  if (reason === "late" || reason === "tie") {
    await submit(
      timedReading(base, a, 3, "working", reason === "late" ? 2000 : 3000, 4000),
      reviewTime(4000),
    );
  } else if (reason === "idle" || reason === "unknown" || reason === "done") {
    await submit(timedReading(base, a, 3, reason, 4000), reviewTime(4000));
    await submit(timedReading(base, a, 4, "working", 5000), reviewTime(5000));
  } else if (reason === "expired") {
    await submit(timedSignal(base, 3, 91000), reviewTime(91000));
    await submit(timedReading(base, a, 4, "working", 92000), reviewTime(92000));
  } else {
    if (reason === "gap") await submit(timedSignal(base, 3, 4000, "gap"), reviewTime(4000));
    const next = durableInventory([ids[0]!, reason === "replaced" ? randomUUID() : ids[1]!], 5000);
    next.gapBeforeBaseline = reason === "gap";
    if (reason === "ended") {
      next.observations.pop();
      next.endedSessionIds = [ids[1]!];
    }
    if (reason === "carry expired") next.observations[1]!.status = "blocked";
    await submit(next, next.sentAt);
    await submit(timedSignal(next, 1, 91000), reviewTime(91000));
    if (reason === "carry expired")
      await submit(
        timedReading(next, next.observations[1]!, 2, "working", 92000),
        reviewTime(92000),
      );
  }
  expect(await runtime.herdrAlert.findMany({ where: { deviceId: id } })).toMatchObject([
    { kind: "attention", resolvedAt: null },
  ]);
});

it.each([2, 5, 30])("keeps the start and alerts once after %i quiet minutes", async (minutes) => {
  const ids = [randomUUID(), randomUUID()];
  const base = durableInventory(ids, 0);
  const { id, submit, monitor } = await startReviewStream(base);
  const end = minutes * 60000;
  let seq = 0;
  for (let t = 1000; t < end; t += 30000) await submit(timedSignal(base, ++seq, t), reviewTime(t));
  const [a, b] = base.observations;
  await submit(timedReading(base, b!, ++seq, "working", end), reviewTime(end));
  const state = await runtime.herdrAgentState.findFirstOrThrow({
    where: { workspaceId, deviceId: id, agentSessionId: ids[1]! },
  });
  expect(state.workingSince?.toISOString()).toBe(base.sentAt);
  const alert = await submit(
    timedReading(base, a!, ++seq, "blocked", end + 1),
    reviewTime(end + 1),
  );
  expect(alert.attentionPositions).toEqual([1]);
  const next = durableInventory([ids[0]!], end + 2000, "blocked");
  await submit(next, next.sentAt);
  await submit(timedSignal(next, 1, end + 3000), reviewTime(end + 3000));
  const current = await monitor(reviewTime(end + 4000));
  expect(current.attention).toMatchObject([
    { receiptId: alert.id, observedAt: reviewTime(end + 1) },
  ]);
  expect(current.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
});

it.each(["idle", "blocked"] as const)(
  "preserves an alert and its deadline after late %s evidence",
  async (status) => {
    const ids = [randomUUID()];
    const base = durableInventory(ids, 0);
    const { submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 3000), reviewTime(3000));
    const a = base.observations[0]!;
    const event = await submit(timedReading(base, a, 2, "blocked", 23000), reviewTime(23000));
    await submit(timedReading(base, a, 3, status, 20000, 28000), reviewTime(28000));
    const before = await monitor(reviewTime(30000));
    expect(before.attention).toMatchObject([{ receiptId: event.id }]);
    const next = durableInventory([...ids, randomUUID()], 45000, "blocked");
    await submit(next, next.sentAt);
    await submit(timedSignal(next, 1, 46000), reviewTime(46000));
    const after = await monitor(reviewTime(112999));
    expect(after.attention).toEqual(before.attention);
    expect(after.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
    expect((await monitor(reviewTime(113000))).attention).toEqual([]);
  },
);

it.each(["working", "idle"] as const)(
  "requires ordered evidence for a new baseline alert after late %s",
  async (status) => {
    const ids = [randomUUID()];
    const base = durableInventory(ids, 0);
    const { submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1000), reviewTime(1000));
    await submit(timedReading(base, base.observations[0]!, 2, "working", 20000), reviewTime(20000));
    await submit(
      timedReading(
        base,
        base.observations[0]!,
        3,
        status,
        status === "idle" ? 20000 : 19000,
        22000,
      ),
      reviewTime(22000),
    );
    const next = durableInventory([...ids, randomUUID()], 24000, "blocked");
    await submit(next, next.sentAt);
    await submit(timedSignal(next, 1, 25000), reviewTime(25000));
    expect(await monitor(reviewTime(26000))).toMatchObject({
      attention: [],
      activity: { byAgentType: [{ attentionEvents: 0 }] },
    });
  },
);

it.each(["before", "at", "after"] as const)(
  "alerts once when the agent set changes %s Blocked",
  async (when) => {
    const ids = [randomUUID()];
    const base = durableInventory(ids, 0);
    const { submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1000), reviewTime(1000));
    const next = durableInventory(
      [...ids, randomUUID()],
      10000,
      when === "before" ? "working" : "blocked",
    );
    if (when === "after")
      await submit(timedReading(base, base.observations[0]!, 2, "blocked", 5000), reviewTime(5000));
    await submit(next, next.sentAt);
    await submit(timedSignal(next, 1, 11000), reviewTime(11000));
    if (when === "before")
      await submit(
        timedReading(next, next.observations[0]!, 2, "blocked", 15000),
        reviewTime(15000),
      );
    expect(await monitor(reviewTime(16000))).toMatchObject({
      attention: [
        {
          agentSessionId: ids[0],
          observedAt: reviewTime(when === "after" ? 5000 : when === "at" ? 10000 : 15000),
        },
      ],
      activity: { byAgentType: [{ attentionEvents: 1 }] },
    });
  },
);

it("keeps the legacy age limit for quiet Working and Blocked readings", async () => {
  const base = herdrBaseline([randomUUID(), randomUUID()], reviewTime(0));
  base.observations[1]!.status = "working";
  const { id, submit, monitor } = await startReviewStream(base);
  for (const [seq, at] of [
    [1, 1000],
    [2, 60000],
    [3, 110000],
  ] as const)
    await submit(timedSignal(base, seq, at), reviewTime(at));
  await submit(timedReading(base, base.observations[0]!, 4, "working", 120000), reviewTime(120000));
  await submit(timedReading(base, base.observations[1]!, 5, "blocked", 120000), reviewTime(120000));
  const state = await runtime.herdrAgentState.findFirstOrThrow({
    where: { workspaceId, deviceId: id, agentSessionId: base.observations[0]!.agentSessionId },
  });
  expect(state.workingSince?.toISOString()).toBe(reviewTime(120000));
  expect(await monitor(reviewTime(121000))).toMatchObject({
    attention: [],
    activity: { byAgentType: [{ attentionEvents: 0 }] },
  });
});

it("restarts at live alerts when the durable cursor expires", async () => {
  const ids = Array.from({ length: 22 }, () => randomUUID());
  const base = durableInventory(ids, 0);
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  const blocked = durableInventory(ids, 2000, "blocked");
  blocked.observations[0]!.status = "working";
  await submit(blocked, blocked.sentAt);
  await submit(timedSignal(blocked, 1, 3000), reviewTime(3000));
  const first = await monitor(reviewTime(4000));
  const cursor = HerdrMonitoringQuery.parse({ olderAlerts: first.olderAlertCursor });
  const carried = durableInventory(ids, 30000, "blocked");
  await submit(carried, carried.sentAt);
  await submit(timedSignal(carried, 1, 31000), reviewTime(31000));
  expect((await monitor(reviewTime(91999), undefined, cursor)).attention).toMatchObject([
    { agentSessionId: ids[1] },
  ]);
  const reset = await monitor(reviewTime(92000), undefined, cursor);
  expect(reset).toMatchObject({
    attention: [{ agentSessionId: ids[0] }],
    newerAlertCursor: null,
    olderAlertCursor: null,
  });
});

it.each(["working", "idle", "done", "blocked"] as const)(
  "refuses a tied change to %s and accepts the reported minimum",
  async (status) => {
    const ids = [randomUUID()];
    const base = durableInventory(ids, 0);
    const { submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1000), reviewTime(1000));
    const previous = status === "blocked" ? "working" : "blocked";
    const event = await submit(
      timedReading(base, base.observations[0]!, 2, previous, 20000),
      reviewTime(20000),
    );
    const early = durableInventory(ids, 19000);
    early.observations[0]!.status = status;
    await expect(submit(early, reviewTime(20500), true)).rejects.toMatchObject({
      code: "CONFLICT",
      minimumBaselineAt: new Date(reviewTime(20001)),
    });
    const tied = durableInventory(ids, 20000);
    tied.observations[0]!.status = status;
    await expect(submit(tied, reviewTime(20500), true)).rejects.toMatchObject({
      code: "CONFLICT",
      minimumBaselineAt: new Date(reviewTime(20001)),
    });
    await expect(submit(tied, reviewTime(20500))).rejects.toMatchObject({ code: "CONFLICT" });
    const same = durableInventory(ids, 20000, previous);
    await submit(same, reviewTime(20500), true);
    await submit(timedSignal(same, 1, 21000), reviewTime(21000));
    await submit(timedReading(same, same.observations[0]!, 2, "blocked", 22000), reviewTime(22000));
    const current = await monitor(reviewTime(22000));
    expect(current.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
    if (previous === "blocked") expect(current.attention).toMatchObject([{ receiptId: event.id }]);
    const next = durableInventory(ids, 22000);
    await expect(submit(next, reviewTime(22500), true)).rejects.toMatchObject({
      code: "CONFLICT",
      minimumBaselineAt: new Date(reviewTime(22001)),
    });
    const recovery = durableInventory(ids, 22001);
    await submit(recovery, reviewTime(22500), true);
    await submit(timedSignal(recovery, 1, 23000), reviewTime(23000));
    expect((await monitor(reviewTime(23000))).attention).toEqual([]);
  },
);

it.each(["legacy", "gap", "unknown", "uncovered"] as const)(
  "accepts a baseline tie with %s evidence and the requested time bound",
  async (source) => {
    const ids = [randomUUID()];
    const base = source === "legacy" ? herdrBaseline(ids, reviewTime(0)) : durableInventory(ids, 0);
    const { submit, monitor } = await startReviewStream(base);
    const covered = source !== "uncovered";
    if (covered) await submit(timedSignal(base, 1, 1000), reviewTime(1000));
    await submit(
      timedReading(base, base.observations[0]!, covered ? 2 : 1, "blocked", 20000),
      reviewTime(20000),
    );
    const next = durableInventory(ids, 20000);
    next.gapBeforeBaseline = source === "gap";
    if (source === "unknown") next.observations[0]!.status = "unknown";
    await submit(next, reviewTime(20500), true);
    await submit(timedSignal(next, 1, 21000), reviewTime(21000));
    expect(await monitor(reviewTime(21000))).toMatchObject({
      attention: [],
      readings: [{ status: next.observations[0]!.status }],
    });
  },
);

it.each([90999, 91000, 91001, 121000])(
  "checks pending evidence at the first new heartbeat at %i ms",
  async (first) => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const base = durableInventory(ids, 0);
    const { id, submit, monitor } = await startReviewStream(base);
    await submit(timedSignal(base, 1, 1000), reviewTime(1000));
    const event = await submit(
      timedReading(base, base.observations[0]!, 2, "blocked", 75000),
      reviewTime(75000),
    );
    const next = durableInventory(ids, 81000);
    next.observations[0]!.status = "blocked";
    next.observations[2]!.status = "blocked";
    const transition = await submit(next, next.sentAt);
    expect((await monitor(reviewTime(82000))).attention).toEqual([]);
    await submit(timedSignal(next, 1, first), reviewTime(first));
    await submit(timedSignal(next, 2, 122000), reviewTime(122000));
    const current = await monitor(reviewTime(123000));
    expect(current.attention.map((a) => a.receiptId)).toEqual(
      first < 91000 ? [transition.id, event.id] : [],
    );
    expect(current.activity.byAgentType).toMatchObject([{ attentionEvents: 2 }]);
    const state = await runtime.herdrAgentState.findFirstOrThrow({
      where: { workspaceId, deviceId: id, agentSessionId: ids[1]! },
    });
    expect(state.workingSince?.toISOString()).toBe(first < 91000 ? base.sentAt : next.sentAt);
  },
);

it("matches ordered state, alert, deadlines and Working in 300 durable histories (62302)", async () => {
  for (const [trial, { rows, snapshots }] of durableTrials(62302, 300).entries()) {
    // Commit once per history. Check the trigger after each receipt.
    await runtime.$transaction(async (tx) => {
      const { id } = await tx.herdrDevice.create({
        data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
        select: { id: true },
      });
      for (const [index, row] of rows.entries()) {
        const where = `trial ${trial}, receipt ${index}`;
        const insert = (row: (typeof rows)[number]) => tx.$queryRaw<
          { markers: number[]; finishedPositions: number[] }[]
        >`
        INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
          sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions","endedSessionIds")
        SELECT ${workspaceId}::uuid,${id}::uuid,${row.id}::uuid,${row.streamId}::uuid,
          ${row.sequence},${row.kind},${row.sentAt},decode(repeat('00',32),'hex'),
          ${JSON.stringify(row.observations)}::jsonb,${row.gapBeforeBaseline},${row.kind === "baseline"},${row.endedSessionIds}::uuid[]
        FROM set_config('herdr_test.received_at', ${row.receivedAt.toISOString()}, true)
        RETURNING "attentionPositions" || "baselineAttention" AS markers, "finishedPositions"
      `;
        const state = () => tx.$queryRaw`
        SELECT a.status,a."workingSince",a."attentionAt" AS "alertAt",c."carryUntil",
          c."heartbeatReceivedAt"+interval '90 seconds' AS "heartbeatDeadline"
        FROM "HerdrCoverage" c LEFT JOIN "HerdrAgentState" a USING ("workspaceId","deviceId","periodSequence")
        WHERE c."workspaceId"=${workspaceId}::uuid AND c."deviceId"=${id}::uuid
      `;
        if (row.conflict) {
          const events = () =>
            tx.$queryRaw`SELECT count(*),sum(cardinality("attentionPositions")+cardinality("baselineAttention")+cardinality("finishedPositions")) FROM "HerdrSubmission" WHERE "workspaceId"=${workspaceId}::uuid AND "deviceId"=${id}::uuid`;
          const before = await events();
          expect(await insert(row.conflict), where).toEqual([]);
          expect(await state(), where).toEqual([snapshots[index - 1]]);
          expect(await events(), where).toEqual(before);
        }
        const [saved] = await insert(row);
        expect(saved?.markers, where).toEqual(row.attentionPositions);
        expect(saved?.finishedPositions, where).toEqual(row.finishedPositions);
        expect(await state(), where).toEqual([snapshots[index]]);
      }
    });
  }
});

async function connectorProject() {
  return (
    await db.project.create({ data: { workspaceId, name: "Synthetic", creationKey: randomUUID() } })
  ).id;
}

it("keeps a linked run through two inventory changes and more than 90 seconds of quiet work despite lost replies", async () => {
  await connectorTrial(
    runtime,
    userId,
    workspaceId,
    await connectorProject(),
    0,
    async ({ control, clock, read, link, snapshot, deviceId }) => {
      control.lose = true;
      const id = await read("working", false);
      await link(id);
      for (const neighbor of [false, true, false, false]) {
        clock.advance(30000);
        expect(await read("working", neighbor)).toBe(id);
      }
      clock.advance(1);
      await read("blocked", false);
      const quiet = await snapshot();
      expect(quiet.device.attention).toMatchObject([{ agentSessionId: id }]);
      expect(quiet.device.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
      await read("working", false);
      await read("blocked", false);
      const { device, link: association, rows } = await snapshot();
      expect(rows).toHaveLength(2);
      expect(device.attention.map((a) => a.agentSessionId)).toEqual([id]);
      expect(association).toMatchObject({ agentSessionId: id, streamId: device.streamId });
      const bodies = control.attempts;
      for (let i = 0; i < bodies.length; i += 2) expect(bodies[i]).toBe(bodies[i + 1]);
      expect(control.responses.every((s) => s === 204)).toBe(true);
      const stamps = [...new Set(bodies)]
        .map((b) => HerdrSubmissionInput.parse(JSON.parse(b)))
        .filter((r) => r.kind === "observations")
        .map((o) => Date.parse(o.observations[0]!.observedAt));
      expect(stamps).toEqual([clock.now(), clock.now() + 1, clock.now() + 2]);
      await db.herdrDevice.update({ where: { id: deviceId }, data: { revokedAt: new Date() } });
      control.lose = false;
      clock.advance(30000);
      await read("working", false);
      expect(control.revoked).toBe(true);
    },
  );
});

// Keep each seed's original sequence of 30 trials. A group has its own time and rate limits.
const connectorGroups = Array.from({ length: 10 }, (_, i) => {
  const seed = 62900 + i;
  let value = seed;
  function pick(n: number) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor((value / 2 ** 32) * n);
  }
  return Array.from({ length: 6 }, (_, group) => ({
    seed,
    group,
    trials: Array.from({ length: 5 }, (_, index) => ({
      trial: group * 5 + index,
      replace: pick(3) === 0,
      block: pick(2) === 0,
      network: pick(4),
      neighbor: pick(2) === 0,
    })),
  }));
}).flat();

it.each(["process", "direct", "shell"] as const)(
  "keeps one linked %s run and one real alert after a missing foreground",
  async (kind) => {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      await connectorProject(),
      0,
      async ({ read, clock, link, snapshot, control }) => {
        const id = await read("working", false);
        await link(id);
        clock.advance(500);
        expect(await read("working", false, 1, "missing")).toBe("");
        clock.advance(500);
        expect(await read("working", false, 1, "unchanged")).toBe(id);
        const returned = await snapshot();
        expect(returned.rows).toHaveLength(1);
        expect(returned.link).toMatchObject({
          agentSessionId: id,
          streamId: returned.device.streamId,
        });
        expect(returned.device.attention).toEqual([]);
        clock.advance(500);
        expect(await read("blocked", false)).toBe(id);
        const result = await snapshot();
        expect(result.rows).toHaveLength(1);
        expect(result.device.attention.map((a) => a.agentSessionId)).toEqual([id]);
        expect(result.device.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
      kind,
    );
  },
);

it.each(connectorGroups)(
  "matches sessions, alerts and links for connector histories with seed $seed, group $group",
  async ({ trials }) => {
    const project = await connectorProject();
    for (const { trial, replace, block, network, neighbor } of trials) {
      const kind = (["process", "direct", "shell"] as const)[trial % 3]!;
      await connectorTrial(
        runtime,
        userId,
        workspaceId,
        project,
        trial,
        async ({ control, clock, read, link, snapshot, delivery }) => {
          const first = await read("working", neighbor);
          const original = await link(first);
          // Neither an absent process nor a new program with the old report owns a new run.
          // In legacy mode only the missing foreground changes membership here.
          const interrupted = neighbor
            ? (["old", "missing"] as const)
            : (["missing", "old"] as const);
          for (const event of interrupted) {
            clock.advance(500);
            expect(await read("working", neighbor, 1, event)).toBe("");
          }
          clock.advance(500);
          expect(await read("working", neighbor, 1, "unchanged")).toBe(first);
          const resumed = await snapshot();
          expect(resumed.rows).toHaveLength(1 + Number(neighbor));
          expect(resumed.rows.every((row) => !row.ended)).toBe(true);
          expect(resumed.link).toMatchObject({
            agentSessionId: first,
            streamId: resumed.device.streamId,
          });
          expect(resumed.device.attention).toEqual([]);
          clock.advance(30000);
          await read("working", neighbor);
          clock.advance(30000);
          control.lose = network === 1;
          if (network === 2) delivery.interrupt(true);
          if (network === 3) control.delay = 60000;
          const active = await read(block ? "blocked" : "working", !neighbor, replace ? 2 : 1);
          const result = await snapshot();
          const split = replace || (kind === "shell" && network === 2);
          expect(active === first).toBe(!split);
          expect(result.rows).toHaveLength(2 + Number(split));
          // Both modes can see these commands. This bound applies to these
          // histories only. An interactive shell is tested separately.
          const legacySessions = 1 + Number(neighbor) + (1 + Number(!neighbor));
          expect(result.rows.length).toBeLessThanOrEqual(legacySessions);
          expect(result.rows.filter((r) => r.ended).map((r) => r.agentSessionId)).toEqual(
            split ? [first] : [],
          );
          expect(result.link.agentSessionId).toBe(first);
          expect(result.link.streamId).toBe(split ? original : result.device.streamId);
          expect(result.device.attention.map((a) => a.agentSessionId)).toEqual(
            block && !replace && network < 2 ? [first] : [],
          );
          // An exec with a fresh report changes the known program even if Linux kept the PID.
          clock.advance(500);
          const replacement = await read(
            block ? "working" : "blocked",
            !neighbor,
            replace ? 2 : 1,
            "exec",
          );
          expect([first, active]).not.toContain(replacement);
          const after = await snapshot();
          // A delayed first heartbeat expires coverage before this reading. A present
          // temporary neighbor also needs a fresh ID on the corrective baseline.
          const neighborRestart = network === 3 && !neighbor && kind === "shell";
          const ended = new Set([first, active]);
          if (neighborRestart) {
            const other = result.rows.filter((row) => !row.ended && row.agentSessionId !== active);
            expect(other).toHaveLength(1);
            ended.add(other[0]!.agentSessionId);
          }
          expect(after.rows).toHaveLength(3 + Number(split) + Number(neighborRestart));
          expect(
            after.rows
              .filter((row) => row.ended)
              .map((row) => row.agentSessionId)
              .sort(),
          ).toEqual([...ended].sort());
          expect(after.rows.some((row) => row.agentSessionId === replacement && !row.ended)).toBe(
            true,
          );
          expect(after.link).toMatchObject({ agentSessionId: first, streamId: original });
          expect(after.device.attention).toEqual([]);
          // Missing foreground removes the target from the legacy set. Its return starts another
          // stream. An exec in the same process does not change legacy membership.
          const omittedAndReturned = Number(neighbor) + 1 + Number(neighbor);
          // Legacy delivery also starts a complete stream after a 60-second heartbeat delay.
          const afterDelay = network === 3 ? 1 + Number(!neighbor) : 0;
          expect(after.rows.length).toBeLessThanOrEqual(
            legacySessions + omittedAndReturned + afterDelay,
          );
          expect(control.responses.every((s) => s === 204)).toBe(true);
        },
        kind,
      );
    }
  },
);

it.each(["shell", "herdr"] as const)(
  "keeps one %s run through 200 inventories and starts new evidence after a gap",
  async (kind) => {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      await connectorProject(),
      0,
      async ({ read, link, snapshot, clock, delivery, reopen, control, deviceId }) => {
        const first = await read("working", false);
        await link(first);
        for (let n = 1; n < 200; n++) {
          clock.advance(500);
          const status = Math.floor(n / 4) % 2 ? "blocked" : "working";
          expect(await read(status, Math.floor(n / 20) % 2 === 1)).toBe(first);
        }
        const result = await snapshot();
        expect(result.device.attention.map((a) => a.agentSessionId)).toEqual([first]);
        expect(result.device.activity.byAgentType).toMatchObject([{ attentionEvents: 25 }]);
        expect(result.link.agentSessionId).toBe(first);
        expect(result.link.streamId).toBe(result.device.streamId);
        expect(result.rows.filter((row) => row.agentSessionId === first)).toHaveLength(1);
        expect(result.rows.length).toBeLessThanOrEqual(1 + 5 * 2 + 4);
        expect(control.attempts.join("")).not.toMatch(/SENSITIVE|PLANTED|docker|bash/);
        delivery.interrupt(true);
        clock.advance(500);
        const second = await read("working", false);
        expect(second).not.toBe(first);
        expect((await snapshot()).device.attention).toEqual([]);
        const current = await runtime.herdrAgentState.findFirstOrThrow({
          where: { deviceId, agentSessionId: second },
        });
        expect(current.workingSince?.getTime()).toBe(clock.now());
        clock.advance(500);
        const restarted = await reopen();
        const third = await restarted.read("blocked", false);
        expect(third).not.toBe(second);
        expect((await snapshot()).device.attention).toEqual([]);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
      kind,
    );
  },
);

it("reconciles an expired uncommitted receipt after minutes offline and marks the gap", async () => {
  await connectorTrial(
    runtime,
    userId,
    workspaceId,
    await connectorProject(),
    0,
    async ({ control, clock, read, link, snapshot }) => {
      const first = await read("working", false);
      await link(first);
      clock.advance(10000);
      control.offline = true;
      await read("blocked", true);
      const pending = control.attempts.at(-1);
      clock.advance(180000);
      control.offline = false;
      await read("working", false);
      expect(control.attempts.at(-1)).toBe(pending);
      expect(control.responses.at(-1)).toBe(409);
      clock.advance(10000);
      await read("blocked", false);
      const baseline = JSON.parse(control.attempts.at(-2)!);
      expect(baseline.gapBeforeBaseline).toBe(true);
      expect(baseline.endedSessionIds).toEqual([]);
      const result = await snapshot();
      expect(result.rows).toHaveLength(1);
      expect(result.device.attention).toEqual([]);
      expect(result.link.agentSessionId).toBe(first);
    },
  );
});

it("recovers at every journal publication in a baseline, heartbeat and change", async () => {
  const project = await connectorProject();
  for (let step = 1; step <= 5; step++) {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      project,
      step,
      async ({ control, clock, read, link, snapshot, reopen }) => {
        control.stopAt = step;
        await expect(
          (async () => {
            await read("working", false);
            clock.advance(1000);
            await read("blocked", false);
          })(),
        ).rejects.toThrow("HERDR_LOCAL_STATE_UNAVAILABLE");
        control.stopAt = 0;
        clock.advance(2000);
        const fresh = await reopen();
        await fresh.read("blocked", false);
        clock.advance(1000);
        const id = await fresh.read("blocked", false);
        await link(id);
        const result = await snapshot();
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]!.agentSessionId).toBe(id);
        expect(control.responses.every((s) => s === 204)).toBe(true);
        expect(new Set(control.attempts).size).toBe(control.attempts.length);
      },
    );
  }
});

it("reports a brief Blocked change, a missing shell, independent retries and a confirmed exit", async () => {
  await connectorTrial(
    runtime,
    userId,
    workspaceId,
    await connectorProject(),
    646,
    async ({ socket, link, snapshot, baselines, submissions, control }) => {
      const { step } = await socket();
      const a = ["t1", "codex"] as [string, string];
      const b = ["t2", "docker compose exec x codex"] as [string, string];
      const shell = ["t3", "docker exec x bash"] as [string, string];
      const absent = ["t1", null, "blocked"] as [string, null, string];
      await step([a, b, shell]);
      await step([a, b, shell]);
      const initial = baselines()[0]!.observations;
      await step([absent, [...b, "blocked"], shell]);
      const brief = submissions().at(-1)!;
      expect(brief.kind).toBe("observations");
      if (brief.kind !== "observations") throw new Error("Missing observation");
      expect(brief.observations).toHaveLength(1);
      const id = brief.observations[0]!.agentSessionId;
      await link(id);
      expect((await snapshot()).device.attention).toMatchObject([{ agentSessionId: id }]);
      await step([a, ["t2", null], shell], 26000);
      expect(submissions().at(-1)!.kind).toBe("heartbeat");
      await step([absent, b]);
      expect(baselines()[1]!.observations.map((o) => o.status)).toEqual(["working", "working"]);
      const removed = initial.find(
        (o) => !baselines()[1]!.observations.some((n) => n.slotId === o.slotId),
      )!;
      await step([absent, b, shell]);
      expect(baselines()[2]!.endedSessionIds).toEqual([removed.agentSessionId]);
      expect(baselines()[2]!.observations).toHaveLength(3);
      await step([absent, ["t2", null], shell]);
      expect(baselines()[3]!.observations).toHaveLength(2);
      expect(baselines()[3]!.observations.some((o) => o.agentSessionId === id)).toBe(true);
      await step([a, ["t2", null], ["t3", "finished"]]);
      const result = await snapshot();
      expect(result.rows).toHaveLength(4);
      expect(result.rows.filter((r) => r.ended)).toHaveLength(2);
      expect(result.device.attention).toEqual([]);
      expect(result.device.activity.byAgentType).toMatchObject([{ attentionEvents: 1 }]);
      expect(result.link).toMatchObject({ agentSessionId: id, streamId: result.device.streamId });
      expect(control.responses.every((s) => s === 204)).toBe(true);
    },
  );
});

it.each([false, true])(
  "keeps the pending report with its original process, restart %s",
  async (restart) => {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      await connectorProject(),
      646,
      async ({ socket, clock, link, snapshot, baselines, control }) => {
        const driver = await socket();
        control.offline = true;
        await driver.step([["t1", "codex", "idle", 1000]]);
        expect(control.attempts).toHaveLength(3);
        const first = baselines()[0]!.observations[0]!;
        await driver.step([["t1", null, "blocked", 2000]]);
        const shell: [string, string, string, number] = ["t1", "bash", "blocked", 2000];
        clock.jump(-5000);
        if (restart) await driver.restart();
        control.offline = false;
        await driver.step([shell], 9000);
        if (!restart) await driver.step([shell]);
        expect(control.attempts.slice(0, 4)).toEqual(Array(4).fill(control.attempts[0]));
        expect(control.responses).toEqual([204, 204]);
        await link(first.agentSessionId);
        for (let i = 0; i < 4; i++) await driver.step([shell]);
        expect(
          baselines()
            .slice(4)
            .map((b) => b.observations),
        ).toEqual([[]]);
        const result = await snapshot();
        expect(result.rows).toMatchObject([{ agentSessionId: first.agentSessionId, ended: false }]);
        expect(result.device.attention).toEqual([]);
        await driver.step([["t1", "bash", "blocked", 2001]]);
        expect(baselines().at(-1)!.endedSessionIds).toEqual([first.agentSessionId]);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
    );
  },
);

it.each([
  ["python wrapper.py", "ssh host"],
  ["ssh host", "vim"],
  ["vim", "tmux attach"],
  ["PLANTED_one", "PLANTED_two"],
])("does not give an old report or link to a replacement from %s to %s", async (from, to) => {
  await connectorTrial(
    runtime,
    userId,
    workspaceId,
    await connectorProject(),
    646,
    async ({ socket, link, snapshot, baselines, control }) => {
      const { step } = await socket();
      await step([["t1", from, "working", 1000]]);
      const first = baselines()[0]!.observations[0]!;
      const original = await link(first.agentSessionId);
      await step([["t1", to, "working", 1000]]);
      expect(control.attempts).toHaveLength(2);
      await step([["t1", to, "blocked", 2000]]);
      const result = await snapshot();
      expect(result.rows).toHaveLength(2);
      expect(baselines()[1]!.endedSessionIds).toEqual([first.agentSessionId]);
      expect(result.link.streamId).toBe(original);
      expect(result.device.streamId).not.toBe(original);
      expect(result.device.attention).toEqual([]);
      expect(result.device.activity.byAgentType).toMatchObject([{ attentionEvents: 0 }]);
      expect(control.attempts.join("")).not.toMatch(/PLANTED|python|ssh|vim|tmux/);
      expect(control.responses.every((s) => s === 204)).toBe(true);
    },
  );
});

it("counts a visible same-PID client replacement even when legacy mode sees one run", async () => {
  const project = await connectorProject();
  for (const legacy of [false, true]) {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      project,
      646,
      async ({ socket, link, snapshot, baselines, control }) => {
        const { step } = await socket(legacy);
        await step([["t1", "docker exec x bash", "working", 1000]]);
        const first = baselines()[0]!.observations[0]!;
        const original = await link(first.agentSessionId);
        await step([["t1", "podman exec x bash", "blocked", 2000]]);
        const result = await snapshot();
        expect(result.device.activity.byAgentType).toMatchObject([{ sessions: legacy ? 1 : 2 }]);
        expect(baselines()).toHaveLength(legacy ? 1 : 2);
        expect(result.device.streamId === original).toBe(legacy);
        expect(result.device.attention).toHaveLength(legacy ? 1 : 0);
        if (!legacy) expect(baselines()[1]!.endedSessionIds).toEqual([first.agentSessionId]);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
    );
  }
});

// Use the same 300 draws for two places. Check the submission after each
// list so that even a one-list Blocked report must reach intake on time.
it.each(connectorGroups)(
  "delivers changes during overlapping uncertainty with seed $seed, group $group",
  async ({ trials }) => {
    const project = await connectorProject();
    for (const { trial, block, neighbor, network, replace } of trials) {
      await connectorTrial(
        runtime,
        userId,
        workspaceId,
        project,
        trial,
        async ({ clock, socket, link, snapshot, baselines, submissions, control }) => {
          const driver = await socket();
          const { step } = driver;
          const programs = ["codex", "docker compose exec x codex", "docker exec x bash"];
          const left = programs[trial % 3]!;
          const right = programs[(trial + 1) % 3]!;
          await step([
            ["t1", left],
            ["t2", right, "idle"],
          ]);
          const ids = ["working", "idle"].map(
            (s) => baselines()[0]!.observations.find((r) => r.status === s)!.agentSessionId,
          );
          await link(ids[0]!);
          const previous = ["working", "idle"];
          let alerts = 0;
          const first = neighbor ? 1 : 0;
          control.lose = network === 1;
          for (const [visible, state] of [
            [first, "blocked"],
            [-1, "working"],
            [1 - first, block ? "blocked" : "working"],
            [first, "working"],
            [1 - first, replace ? "idle" : "blocked"],
          ] as const) {
            const start = control.attempts.length;
            await step([
              ["t1", visible === 0 ? left : null, state],
              ["t2", visible === 1 ? right : null, state],
            ]);
            const sent = submissions()
              .slice(start)
              .filter((r) => r.kind === "observations");
            const changed = visible !== -1 && state !== previous[visible];
            expect(sent).toHaveLength(changed ? (control.lose ? 2 : 1) : 0);
            if (changed) {
              expect(sent[0]!.observations).toMatchObject([
                { agentSessionId: ids[visible], status: state },
              ]);
              if (state === "blocked") alerts++;
              previous[visible] = state;
            }
          }
          expect(baselines()).toHaveLength(1);
          const result = await snapshot();
          expect(result.rows).toHaveLength(2);
          expect(result.rows.every((r) => !r.ended)).toBe(true);
          expect(result.link).toMatchObject({
            agentSessionId: ids[0],
            streamId: result.device.streamId,
          });
          expect(result.device.activity.byAgentType).toMatchObject([
            { sessions: 2, attentionEvents: alerts },
          ]);
          expect(result.device.attention.map((o) => o.agentSessionId)).toEqual(
            ids.filter((_, i) => previous[i] === "blocked"),
          );

          // Follow the same two places across a break. On an outage, SSH
          // reports while the earlier baseline is pending. Bash cannot reuse it.
          control.lose = false;
          const a: TrialRow = ["t1", left, previous[0]!, clock.now() + 100];
          const b: TrialRow = ["t2", "ssh host", "working", clock.now() + 100];
          const stale: TrialRow = ["t2", "bash", "working", b[3]];
          if (network >= 2) {
            control.offline = true;
            const start = control.attempts.length;
            await step([a]);
            expect(control.attempts.slice(start)).toEqual(Array(3).fill(control.attempts[start]));
            await step([a, b]);
            control.offline = false;
          }
          if (network % 2) await driver.restart();
          else await driver.gap();
          if (network >= 2) {
            await step([a, stale], 9000);
            expect(control.attempts.at(-2)).toBe(control.attempts.at(-3));
            await step([a, stale]);
            expect(baselines().at(-1)!.observations).toHaveLength(1);
          }
          await step([a, b]);
          const last = baselines().at(-1)!;
          expect(last.gapBeforeBaseline).toBe(network < 2);
          expect(last.observations).toHaveLength(2);
          const split = trial % 3 === 2;
          const after = await snapshot();
          expect(after.rows).toHaveLength(3 + Number(split));
          expect(
            after.rows
              .filter((row) => row.ended)
              .map((row) => row.agentSessionId)
              .sort(),
          ).toEqual((split ? ids : [ids[1]!]).slice().sort());
          expect(after.link.streamId === after.device.streamId).toBe(!split);
          expect(after.device.activity.byAgentType).toMatchObject([{ attentionEvents: alerts }]);
          expect(control.responses.every((s) => s === 204)).toBe(true);
        },
      );
    }
  },
);

it.each([58400, 61000, 95000])("drops held evidence before a gap at %i ms", async (elapsed) => {
  await connectorTrial(
    runtime,
    userId,
    workspaceId,
    await connectorProject(),
    652,
    async ({ socket, baselines, link, snapshot, control }) => {
      const { step } = await socket();
      const command = "docker compose exec x codex";
      const agent: [string, string, string, number] = ["t1", command, "working", 1000];
      const other: [string, string, string, number] = ["t2", "codex", "idle", 1000];
      await step([agent]);
      const id = baselines()[0]!.observations[0]!.agentSessionId;
      await link(id);
      await step([agent], 24900);
      await step([["t1", null, "blocked", 2000], other], elapsed - 24900);
      expect(baselines()[1]).toMatchObject({
        gapBeforeBaseline: true,
        observations: [{ status: "idle" }],
        endedSessionIds: [],
      });
      await step([["t1", command, "blocked", 2000], other], 1000);
      expect(baselines().map((b) => b.gapBeforeBaseline)).toEqual([false, true, false]);
      expect(baselines().at(-1)!.observations).toContainEqual(
        expect.objectContaining({ agentSessionId: id, status: "blocked" }),
      );
      const result = await snapshot();
      expect(result.device.attention).toEqual([]);
      expect(result.device.activity.byAgentType).toMatchObject([
        { attentionEvents: 0, observedMilliseconds: { working: Math.min(elapsed, 90000) } },
      ]);
      expect(result.rows).toHaveLength(2);
      expect(result.link.agentSessionId).toBe(id);
      expect(control.responses.every((s) => s === 204)).toBe(true);
    },
  );
});

it.each(["before", "after", "none"])(
  "persists a changed report owner during an outage, restart %s acceptance",
  async (restart) => {
    const project = await connectorProject();
    for (const shared of [true, false]) {
      await connectorTrial(
        runtime,
        userId,
        workspaceId,
        project,
        652,
        async ({ socket, control, baselines, link, snapshot }) => {
          const driver = await socket();
          control.offline = true;
          await driver.step([["t1", "codex", "idle", 1000, shared ? 42 : 41]]);
          expect(control.attempts).toHaveLength(3);
          const id = baselines()[0]!.observations[0]!.agentSessionId;
          const compose: [string, string, string, number, number] = [
            "t1",
            "docker compose exec x codex",
            "working",
            2000,
            42,
          ];
          const bash: [string, string, string, number, number] = [
            "t1",
            "bash",
            "working",
            2000,
            shared ? 42 : 43,
          ];
          await driver.step([compose], 2000);
          if (restart === "before") await driver.restart();
          control.offline = false;
          await driver.step([restart === "after" ? compose : bash], 9000);
          expect(control.attempts.slice(0, 4)).toEqual(Array(4).fill(control.attempts[0]));
          expect(control.responses).toEqual([204, 204]);
          await link(id);
          if (restart === "after") await driver.restart();
          for (let i = 0; i < 4; i++) await driver.step([bash], 500);
          expect(
            baselines()
              .slice(4)
              .map((b) => b.observations),
          ).toEqual([[]]);
          expect((await snapshot()).rows).toMatchObject([{ agentSessionId: id, ended: false }]);
          expect(control.responses).toEqual([204, 204, 204, 204]);
        },
      );
    }
  },
);

it.each(["pane_closed", "pane_moved"] as const)(
  "keeps the other pane's one-list change after %s",
  async (event) => {
    const project = await connectorProject();
    for (const legacy of [false, true])
      for (const duplicate of [false, true]) {
        await connectorTrial(
          runtime,
          userId,
          workspaceId,
          project,
          652,
          async ({ panes, baselines, link, snapshot, submissions, control }) => {
            await panes(event, duplicate, legacy);
            const id = baselines()[0]!.observations.find(
              (o) => o.agentType === "codex",
            )!.agentSessionId;
            await link(id);
            const states = submissions().flatMap((r) =>
              "observations" in r
                ? r.observations.filter((o) => o.agentType === "codex").map((o) => o.status)
                : [],
            );
            expect(states).toEqual(
              legacy ? ["working", "working"] : ["working", "blocked", "working"],
            );
            if (!legacy) {
              expect(baselines()[1]).toMatchObject({
                gapBeforeBaseline: false,
                observations: [{ agentSessionId: id, status: "blocked" }],
              });
              expect((await snapshot()).device.activity.byAgentType).toContainEqual(
                expect.objectContaining({ agentType: "codex", sessions: 1, attentionEvents: 1 }),
              );
            }
            expect(control.responses.every((s) => s === 204)).toBe(true);
          },
          "herdr",
        );
      }
  },
);

// Cross each state at the receipt boundary with every interruption. A change of
// approval stops the old sender and starts a new one on the same enrollment.
const boundaries = [
  "gap",
  "restart",
  "503 series",
  "clock back",
  "clock forward",
  "support lost",
  "approval withdrawn",
  "terminal closed",
] as const;
const phases = [
  "hold",
  "temporary ID",
  "provisional ID",
  "owner",
  "pending baseline",
  "first heartbeat",
  "finished",
] as const;
type TrialRow = [string, string | null, string, number];
it.each(phases.flatMap((phase) => boundaries.map((event) => ({ phase, event }))))(
  "receipt boundary: $phase / $event",
  async ({ phase, event }) => {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      await connectorProject(),
      652,
      async ({ socket, control, clock, baselines, submissions, deviceId }) => {
        const driver = await socket();
        const temporary = phase === "temporary ID";
        const pending = phase !== "hold" && !temporary;
        const heartbeat = phase === "first heartbeat";
        const withdrawn = event === "approval withdrawn";
        const closed = event === "terminal closed" || phase === "finished";
        const initial: TrialRow = ["t1", temporary ? "vim" : "codex", "working", 1000];
        const next: TrialRow = ["t1", "docker compose exec x codex", "blocked", 2000];
        const missing: TrialRow = ["t1", null, "blocked", 2000];
        const finish: TrialRow = ["t1", "finished", "done", 2000];
        const neighbor: TrialRow = ["t2", "codex", "idle", 1000];
        control.offline = pending && !heartbeat;
        control.failHeartbeat = heartbeat;
        await driver.step([initial]);
        const first = baselines()[0]!.observations[0]!;
        if (phase === "hold") await driver.step([missing]);
        if (phase === "owner" || phase === "provisional ID") await driver.step([next]);
        if (phase === "finished") await driver.step([finish]);
        const provisional = driver.queuedIds().at(-1);
        if (phase === "provisional ID") {
          expect(provisional).toBeDefined();
          expect(provisional).not.toBe(first.agentSessionId);
        }
        if (pending)
          expect(control.attempts.slice(-3)).toEqual(Array(3).fill(control.attempts.at(-1)));
        const last =
          phase === "hold"
            ? missing
            : phase === "owner"
              ? (["t1", "bash", "blocked", 2000] as TrialRow)
              : phase === "provisional ID"
                ? next
                : initial;
        const rows = closed ? [neighbor] : [last, neighbor];
        switch (event) {
          case "gap":
            await driver.gap();
            break;
          case "support lost":
            control.support = false;
            await driver.restart();
            break;
          case "approval withdrawn":
          case "restart":
            await driver.restart(withdrawn);
            break;
          case "clock back":
          case "clock forward":
            clock.jump(event === "clock back" ? -5000 : 5000);
            await driver.step(rows);
            break;
          case "terminal closed":
            await driver.step([finish]);
            break;
          case "503 series": {
            control.offline = true;
            const start = control.attempts.length;
            await driver.step(rows, 9000);
            expect(control.attempts.slice(start)).toEqual(Array(3).fill(control.attempts[start]));
            if (pending) expect(control.attempts[start]).toBe(control.attempts[start - 1]);
            break;
          }
        }
        const before = control.attempts.length;
        control.offline = control.failHeartbeat = false;
        await driver.step(rows, 9000);
        if (pending || event === "503 series") {
          if (withdrawn) expect(control.attempts[before]).not.toBe(control.attempts[before - 1]);
          else {
            expect(control.attempts[before]).toBe(control.attempts[before - 1]);
            if (!heartbeat)
              expect(submissions()[before + 1]).toMatchObject({
                kind: "heartbeat",
                sequence: 1,
                streamId: submissions()[before]!.streamId,
              });
          }
        }
        await driver.step(rows);
        if (event === "support lost") {
          expect(baselines().at(-1)!.durableSessions).toBeUndefined();
          control.support = true;
          await driver.restart();
          await driver.step(rows);
        }
        const recovered = baselines().at(-1)!;
        expect(recovered.durableSessions).toBe(true);
        if (event !== "terminal closed") expect(recovered.gapBeforeBaseline).toBe(true);
        expect(recovered.observations.filter((o) => o.status === "idle")).toHaveLength(1);
        const target = recovered.observations.find((o) => o.slotId === first.slotId);
        const firstAccepted = !withdrawn || !pending || heartbeat;
        const replaced = temporary || phase === "provisional ID";
        if (closed || phase === "hold" || phase === "owner") expect(target).toBeUndefined();
        else {
          expect(target?.status).toBe(last[2]);
          expect(target!.agentSessionId === first.agentSessionId).toBe(firstAccepted && !replaced);
          if (phase === "provisional ID") {
            const restarted = withdrawn || event === "restart" || event === "support lost";
            expect(target!.agentSessionId === provisional).toBe(!restarted);
          }
        }
        const saved = await runtime.herdrAgentSession.findMany({
          where: { deviceId, agentSessionId: first.agentSessionId },
        });
        expect(saved.map((r) => r.ended)).toEqual(firstAccepted ? [closed || replaced] : []);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
    );
  },
);

it("excludes interactive Bash from the count comparison because only durable mode sees it", async () => {
  const project = await connectorProject();
  for (const legacy of [true, false]) {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      project,
      652,
      async ({ socket, baselines, control }) => {
        const { step } = await socket(legacy);
        for (let i = 0; i < 4; i++) await step([["t1", "bash", "working", 1000]]);
        expect(baselines()).toHaveLength(1);
        expect(baselines()[0]!.observations).toHaveLength(legacy ? 0 : 1);
        expect(control.responses).toEqual([204, 204]);
      },
    );
  }
});
it.each([false, true])(
  "keeps the argument vector fixed while the visible title changes: %s",
  async (changing) => {
    await connectorTrial(
      runtime,
      userId,
      workspaceId,
      await connectorProject(),
      652,
      async ({ socket, baselines, snapshot, link, control }) => {
        const { step } = await socket();
        for (let i = 0; i < 10; i++) {
          await step([
            [
              "t1",
              "wrapper fixed",
              i % 2 ? "blocked" : "working",
              1000 + i,
              42,
              "PLANTED state editor-v" + (changing ? i : 0),
            ],
          ]);
          if (i === 0) await link(baselines()[0]!.observations[0]!.agentSessionId);
        }
        const result = await snapshot();
        expect(result.device.activity.byAgentType).toMatchObject([
          { sessions: changing ? 10 : 1, attentionEvents: changing ? 0 : 5 },
        ]);
        expect(result.link.streamId === result.device.streamId).toBe(!changing);
        expect(control.attempts.join("")).not.toMatch(/PLANTED|editor-v|wrapper/);
        expect(control.responses.every((s) => s === 204)).toBe(true);
      },
    );
  },
);

it.each([
  ["baseline", "blocked"],
  ["reading", "blocked"],
  ["baseline", "done"],
  ["reading", "done"],
] as const)("requires ordered evidence after late Unknown for %s to %s", async (form, status) => {
  const ids = [randomUUID()];
  const base = durableInventory(ids, 0);
  const a = base.observations[0]!;
  const { submit, monitor } = await startReviewStream(base);
  await submit(timedSignal(base, 1, 1000), reviewTime(1000));
  await submit(timedReading(base, a, 2, "working", 20000), reviewTime(20000));
  await submit(timedReading(base, a, 3, "unknown", 19000, 22000), reviewTime(22000));
  await submit(timedSignal(base, 4, 50000), reviewTime(50000));
  await submit(timedSignal(base, 5, 100000), reviewTime(100000));
  if (form === "baseline") {
    const next = durableInventory(ids, 140000, status);
    await submit(next, next.sentAt);
    await submit(timedSignal(next, 1, 141000), reviewTime(141000));
  } else {
    await submit(timedReading(base, a, 6, status, 140000), reviewTime(140000));
  }
  expect(await monitor(reviewTime(142000))).toMatchObject({
    attention: [],
    activity: { byAgentType: [{ attentionEvents: 0, finishedTurns: 0 }] },
  });
});
