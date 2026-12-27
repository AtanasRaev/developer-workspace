import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDb, poolConfig } from "@/lib/db";
import * as history from "@/modules/herdr/history-day";
import { dayBounds, type HistoryRow, summarizeHerdrDay } from "@/modules/herdr/history-day";
import { saveFinishedDays } from "@/modules/herdr/history-store";
import { durableTrials } from "../fixtures/herdr-durable-model";
import { readDay, shiftTrial } from "../fixtures/herdr-history";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const today = dayBounds("2025-01-03", "UTC");
const yesterday = dayBounds("2025-01-02", "UTC");
const midnight = today.start.getTime();
const at = (seconds: number) => new Date(midnight + seconds * 1000);
let userId: string;
let workspaceId: string;
let deviceId: string;
let restore: string;
const save = (limit?: number) => saveFinishedDays(deviceId, workspaceId, limit);
const days = () =>
  db.herdrHistoryDay.findMany({ where: { deviceId }, orderBy: { startAt: "asc" } });
const sessions = () =>
  db.herdrHistorySession.findMany({ where: { deviceId }, orderBy: { part: "asc" } });

beforeAll(async () => {
  await resetTestDatabase(db);
  ({ userId } = await createSignedInUser(db, "history@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
  const url = process.env.TEST_DATABASE_URL!;
  const operator = new Client(poolConfig(url));
  await operator.connect();
  try {
    restore = await installHerdrReceiptClock(operator, url);
  } finally {
    await operator.end();
  }
});

afterAll(async () => {
  if (restore) await db.$executeRawUnsafe(restore);
});

async function zone(timezone: string) {
  await db.userPreferences.upsert({
    where: { userId },
    create: { userId, timezone },
    update: { timezone },
  });
}

beforeEach(async () => {
  await zone("UTC");
  ({ id: deviceId } = await db.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
  }));
});

type Receipt = Pick<
  HistoryRow,
  "sentAt" | "receivedAt" | "sequence" | "streamId" | "kind" | "observations" | "durableSessions"
> & { gapBeforeBaseline?: boolean; endedSessionIds?: string[] };

async function insert(r: Receipt) {
  const count = await db.$executeRaw`
    INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
      sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions","endedSessionIds")
    SELECT ${workspaceId}::uuid,${deviceId}::uuid,gen_random_uuid(),${r.streamId}::uuid,
      ${r.sequence},${r.kind},${r.sentAt},${Buffer.alloc(32)},${JSON.stringify(r.observations)}::jsonb,
      ${r.gapBeforeBaseline ?? false},${r.durableSessions},${r.endedSessionIds ?? []}::uuid[]
    FROM set_config('herdr_test.received_at', ${r.receivedAt.toISOString()}, true)`;
  expect(count).toBe(1);
}

function base(receivedAt: Date, durableSessions = true, agent = randomUUID()) {
  const input = herdrBaseline([agent], receivedAt.toISOString());
  if (durableSessions) input.observations[0]!.slotId = "a".repeat(64);
  return { ...input, receivedAt, sentAt: receivedAt, durableSessions };
}

it("saves the oldest two dates first, skips empty dates and keeps totals without the raw rows", async () => {
  await db.userPreferences.delete({ where: { userId } });
  for (const second of [-864000, -86400, 0, 40]) await insert(base(at(second)));
  expect(await saveFinishedDays(deviceId, randomUUID())).toBe(0);
  expect(await save()).toBe(2);
  const first = await days();
  expect(first).toMatchObject([
    { startAt: at(-864000), endAt: at(-777600), timeZone: "UTC" },
    { startAt: at(-86400), endAt: at(0), timeZone: "UTC" },
  ]);
  await zone("invalid/zone");
  expect(await save()).toBe(1);
  expect(await days()).toMatchObject([
    ...first,
    { startAt: at(0), endAt: at(86400), timeZone: "UTC" },
  ]);
  await db.herdrSubmission.deleteMany({ where: { deviceId } });
  expect(await save()).toBe(0);
  expect(await sessions()).toHaveLength(4);
});

it.each([
  ["2025-03-30", 23],
  ["2025-10-26", 25],
] as const)("saves the Sofia date %s with %i hours", async (date, hours) => {
  await zone("Europe/Sofia");
  await insert(base(new Date(date)));
  expect(await save()).toBe(1);
  const [day] = await days();
  expect(day).toMatchObject({ date: new Date(date), timeZone: "Europe/Sofia" });
  expect(day!.endAt.getTime() - day!.startAt.getTime()).toBe(hours * 3600000);
});

it.each([
  ["Asia/Tokyo", 15, "2025-01-03"],
  ["America/New_York", 5, "2025-01-02"],
] as const)("starts at the previous end after a change to %s", async (timeZone, hours, date) => {
  for (const second of [-1, 0, hours * 3600]) await insert(base(at(second)));
  expect(await save(1)).toBe(1);
  await zone(timeZone);
  expect(await save()).toBe(2);
  expect(await days()).toMatchObject([
    { startAt: at(-86400), endAt: at(0), timeZone: "UTC" },
    { startAt: at(0), endAt: at(hours * 3600), timeZone, date: new Date(date) },
    { startAt: at(hours * 3600), endAt: at((hours + 24) * 3600), timeZone },
  ]);
});

it("waits ten minutes by the database clock", async () => {
  // Keep the two checks away from the next minute boundary.
  const [clock] = await db.$queryRaw<[{ now: Date }]>`
    SELECT clock_timestamp() AS now FROM pg_sleep(
      CASE WHEN extract(second from now()) >= 57 THEN 3 ELSE 0 END)`;
  await insert(base(new Date(clock.now.getTime() - 3600000)));
  const minute = clock.now.getUTCHours() * 60 + clock.now.getUTCMinutes();
  // Select a fixed offset with local midnight nine minutes ago.
  const offset = (age: number) => {
    const n = ((age - minute + 2160) % 1440) - 720;
    return (n < 0 ? "-" : "+") + new Date(Math.abs(n) * 60000).toISOString().slice(11, 16);
  };
  await zone(offset(9));
  expect(await save()).toBe(0);
  await zone(offset(10));
  expect(await save()).toBe(1);
});

const fields = [
  "working",
  "blocked",
  "done",
  "idle",
  "noData",
  "finishedTurns",
  "attentionEvents",
  "observations",
] as const;

it.each([true, false])(
  "matches both daily and uninterrupted replay (durable=%s)",
  async (durable) => {
    const trial = durableTrials(69201, 1)[0]!;
    const { rows } = shiftTrial(trial, trial.rows[4]!.receivedAt.getTime(), midnight, durable);
    for (const r of rows) await insert({ ...r, endedSessionIds: durable ? r.endedSessionIds : [] });
    const raw = await db.$queryRaw<HistoryRow[]>`
    SELECT * FROM "HerdrSubmission" WHERE "deviceId" = ${deviceId}::uuid`;
    expect(await save()).toBe(2);
    const saved = await sessions();
    const whole = summarizeHerdrDay(raw, { ...yesterday, end: today.end }, today.end);
    for (const bounds of [yesterday, today]) {
      const calculated = readDay(raw, bounds, today.end);
      const actual = saved.filter((s) => +s.startAt === +bounds.start);
      expect(actual).toHaveLength(calculated.size);
      for (const s of calculated.values()) {
        expect(actual).toContainEqual(
          expect.objectContaining({
            agentSessionId: s.agentSessionId,
            streamId: s.streamId,
            agentType: s.agentType,
            durable,
            firstAt: new Date(s.firstAt),
            lastAt: new Date(s.lastAt),
            part: 0,
            ...Object.fromEntries(fields.map((field) => [field, s[field]])),
          }),
        );
      }
    }
    for (const s of whole.values()) {
      const parts = saved.filter(
        (r) => r.streamId === s.streamId && r.agentSessionId === s.agentSessionId,
      );
      for (const field of fields)
        expect(parts.reduce((sum, r) => sum + r[field], 0)).toEqual(s[field]);
    }
  },
);

it.each([
  [88, 1],
  [119, 0],
] as const)(
  "includes a late reading at +%i and carries the stream across midnight without another baseline",
  async (received, finishedTurns) => {
    const first = base(at(-120));
    await insert(first);
    for (const [index, time] of [-60, 10, 80].entries()) {
      await insert({
        ...first,
        kind: "heartbeat",
        sequence: index + 1,
        receivedAt: at(time),
        sentAt: at(time),
        durableSessions: false,
        observations: [],
      });
    }
    await insert({
      ...first,
      kind: "observations",
      sequence: 4,
      receivedAt: at(received),
      sentAt: at(59),
      durableSessions: false,
      observations: [
        {
          ...first.observations[0]!,
          status: "done",
          observationId: randomUUID(),
          observedAt: at(-1).toISOString(),
        },
      ],
    });
    expect(await save()).toBe(2);
    expect(
      await db.herdrHistorySession.findMany({ where: { deviceId }, orderBy: { startAt: "asc" } }),
    ).toMatchObject([
      { working: 59000, done: 1000, observations: 2, finishedTurns },
      { working: 0, done: 170000, observations: 0, finishedTurns: 0 },
    ]);
  },
);

it.each([5, 10, 15, 20])(
  "splits coverage, gaps, readings and marks at release +%i",
  async (cut) => {
    const first = base(at(0));
    const agent = first.observations[0]!;
    await insert(first);
    for (const [index, [time, status]] of (
      [
        [1, null],
        [10, "done"],
        [12, "unknown"],
        [20, "working"],
        [30, "blocked"],
      ] as const
    ).entries()) {
      await insert({
        streamId: first.streamId,
        sequence: index + 1,
        kind: status ? "observations" : "heartbeat",
        durableSessions: false,
        sentAt: at(time),
        receivedAt: at(time),
        observations: status
          ? [{ ...agent, status, observationId: randomUUID(), observedAt: at(time).toISOString() }]
          : [],
      });
    }
    const profile = await db.herdrAgentProfile.create({
      data: { workspaceId, userId, name: "Test " + cut, role: "WORKER" },
    });
    await db.herdrAgentSession.updateMany({
      where: { deviceId },
      data: { profileId: profile.id, releasedAt: at(cut) },
    });
    expect(await save()).toBe(1);
    const leftGap = Math.max(0, cut - 12) * 1000;
    expect(await sessions()).toMatchObject([
      {
        part: 0,
        firstAt: at(0),
        lastAt: at(cut),
        working: Math.min(9, cut - 1) * 1000,
        done: cut <= 10 ? 0 : 2000,
        noData: 1000 + leftGap,
        observations: cut <= 10 ? 1 : 3,
        finishedTurns: Number(cut > 10),
        attentionEvents: 0,
      },
      {
        part: 1,
        firstAt: at(cut),
        lastAt: at(91),
        working: 10000 + Math.max(0, 10 - cut) * 1000,
        done: cut <= 10 ? 2000 : 0,
        blocked: 61000,
        noData: 8000 - leftGap,
        observations: cut <= 10 ? 4 : 2,
        finishedTurns: Number(cut <= 10),
        attentionEvents: 1,
      },
    ]);
  },
);

it("saves one complete result in parallel and removes it with a revoked device", async () => {
  const first = base(at(1), false);
  await insert(first);
  await insert({
    ...first,
    kind: "heartbeat",
    sequence: 1,
    receivedAt: at(2),
    sentAt: at(2),
    observations: [],
  });
  // An update sets revokedAt to the live database clock. Attach the receipts
  // to a device created with a historical revocation to test the cutoff.
  const source = deviceId;
  ({ id: deviceId } = await db.herdrDevice.create({
    data: {
      workspaceId,
      userId,
      credentialDigest: Buffer.alloc(32),
      createdAt: at(0),
      revokedAt: at(8),
    },
  }));
  await db.herdrSubmission.updateMany({ where: { deviceId: source }, data: { deviceId } });
  expect((await Promise.all([save(), save()])).sort()).toEqual([0, 1]);
  expect(await days()).toHaveLength(1);
  expect(await sessions()).toMatchObject([{ working: 6000, lastAt: at(8) }]);
  await db.herdrDevice.delete({ where: { id: deviceId } });
  expect(await save()).toBe(0);
  expect(await days()).toHaveLength(0);
  expect(await sessions()).toHaveLength(0);
});

it("rolls the day back on a failed session insert and retries from the same receipt", async () => {
  await insert(base(at(1)));
  await db.$executeRaw`ALTER TABLE "HerdrHistorySession" ADD CONSTRAINT test_fail CHECK (false) NOT VALID`;
  try {
    await expect(save()).rejects.toThrow();
    expect(await days()).toHaveLength(0);
    expect(await sessions()).toHaveLength(0);
  } finally {
    await db.$executeRaw`ALTER TABLE "HerdrHistorySession" DROP CONSTRAINT test_fail`;
  }
  expect(await save()).toBe(1);
  const [session] = await sessions();
  for (const data of [
    { working: -1 },
    { firstAt: at(-1) },
    { lastAt: at(86401) },
    { part: 2 },
    { endAt: at(86401) },
    { durable: false },
  ]) {
    await expect(
      db.herdrHistorySession.update({ where: { id: session!.id }, data }),
    ).rejects.toThrow();
  }
});

async function heartbeats(first: Receipt, count: number, stepMs: number) {
  // Commit short batches so the intake triggers can reuse the device row.
  for (let start = 1; start <= count; start += 250) {
    const end = Math.min(start + 249, count);
    expect(
      await db.$executeRaw`
    INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
      sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline")
    SELECT ${workspaceId}::uuid, ${deviceId}::uuid, gen_random_uuid(), ${first.streamId}::uuid,
      n + ${first.sequence}::int, 'heartbeat', set_config('herdr_test.received_at',
        (${first.receivedAt}::timestamptz + n * ${stepMs}::int * interval '1 millisecond')::text, true)::timestamptz,
      ${Buffer.alloc(32)}, '[]', false FROM generate_series(${start}::int, ${end}::int) n`,
    ).toBe(end - start + 1);
  }
}

it.each([true, false])(
  "matches complete replay over several days of one stream (seed 69201, durable=%s)",
  async (durable) => {
    const trial = durableTrials(69201, 1)[0]!;
    const start = -2 * 86400 - 450;
    const { rows } = shiftTrial(
      trial,
      trial.rows.at(-1)!.receivedAt.getTime(),
      +at(start),
      durable,
    );
    for (const r of rows) await insert({ ...r, endedSessionIds: durable ? r.endedSessionIds : [] });
    const last = rows.at(-1)!;
    let sequence = last.sequence;
    const beat = (time: number, sent = time) => ({
      streamId: last.streamId,
      kind: "heartbeat" as const,
      sequence: ++sequence,
      sentAt: at(sent),
      receivedAt: at(time),
      durableSessions: false,
      observations: [],
    });
    await insert(beat(start + 30));
    await insert(beat(start + 60));
    // Expire exactly at 90 s. Tie the renewal, a fast reading and a
    // heartbeat whose send clock moved back. Sequence determines their order.
    const renewal = start + 150;
    await insert(beat(renewal));
    await insert({
      ...beat(renewal, renewal + 5),
      kind: "observations",
      observations: [
        {
          ...last.observations[0]!,
          observationId: randomUUID(),
          observedAt: at(renewal + 5).toISOString(),
          status: "working",
        },
      ],
    });
    const tied = beat(renewal, renewal - 1);
    await insert(tied);
    await heartbeats(tied, 2400, 72000);
    sequence += 2400;
    for (const time of [-240, -180, -120, -60, 0]) await insert(beat(time));
    await insert({ ...beat(30), kind: "gap" });

    const raw = await db.$queryRaw<HistoryRow[]>`
      SELECT * FROM "HerdrSubmission" WHERE "deviceId" = ${deviceId}::uuid`;
    const replay = vi.spyOn(history, "summarizeHerdrDay");
    try {
      expect(await save(4)).toBe(4);
      const calls = replay.mock.calls.slice();
      const results = replay.mock.results.slice();
      expect(calls).toHaveLength(4);
      for (const [i, [, bounds, checkedAt]] of calls.entries()) {
        expect(results[i]!.value).toEqual(readDay(raw, bounds, checkedAt));
      }
      const prefix = calls[3]![0].filter(
        (r) => r.kind === "heartbeat" && r.streamId === last.streamId && r.receivedAt < at(0),
      );
      expect(prefix.sort((a, b) => a.sequence - b.sequence)).toMatchObject([
        { receivedAt: at(start - 1), coveredThrough: at(start + 60) },
        { receivedAt: at(renewal), coveredThrough: at(-180) },
        { receivedAt: at(-120), coveredThrough: null },
        { receivedAt: at(-60), coveredThrough: null },
      ]);
      expect(
        await db.herdrHistorySession.findMany({ where: { deviceId, startAt: at(0) } }),
      ).toMatchObject([{ working: 30000 }]);
    } finally {
      replay.mockRestore();
    }
  },
);

it(
  "refuses more than 20000 receipts in the day or its retained prefix",
  { timeout: 30000 },
  async () => {
    const first = base(at(-100));
    await insert(first);
    await heartbeats(first, 20000, 4);
    await insert({
      ...first,
      kind: "heartbeat",
      sequence: 20001,
      observations: [],
      durableSessions: false,
      receivedAt: at(0),
      sentAt: at(0),
    });
    const log = vi.spyOn(process.stdout, "write");
    try {
      expect(await save()).toBe(0);
      expect(JSON.stringify(log.mock.calls)).toContain("HERDR_HISTORY_TOO_LARGE");
      expect(await days()).toHaveLength(0);

      // Advance the fixture cursor. All earlier receipts fall inside the
      // midnight window, so they still exceed the limit after compression.
      await db.herdrHistoryDay.create({
        data: {
          workspaceId,
          deviceId,
          startAt: yesterday.start,
          endAt: today.start,
          date: yesterday.start,
          timeZone: "UTC",
        },
      });
      log.mockClear();
      expect(await save()).toBe(0);
      expect(JSON.stringify(log.mock.calls)).toContain("HERDR_HISTORY_TOO_LARGE");
      expect(await days()).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  },
);
