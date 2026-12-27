import { randomUUID } from "node:crypto";
import { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { Client } from "pg";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it } from "vitest";
import { HerdrObservations } from "@/components/app/herdr-observations";
import { getDb, poolConfig } from "@/lib/db";
import { readRecentHerdrRows } from "@/modules/herdr/activity";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import {
  herdrBaseline,
  herdrObservation,
  herdrObservationBatch,
  herdrSignal,
} from "../fixtures/herdr-monitoring";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const url = process.env.TEST_DATABASE_URL!;
const client = new Client(poolConfig(url));
let restore: string | undefined;
let userId: string;
let workspaceId: string;

beforeAll(async () => {
  await resetTestDatabase(db);
  ({ userId } = await createSignedInUser(db, "duration@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
  await client.connect();
  restore = await installHerdrReceiptClock(client, url);
});
afterAll(async () => {
  if (restore) await client.query(restore);
  await client.end();
});

async function device() {
  const { id } = await db.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
  });
  const monitor = async () => {
    const data = await getHerdrMonitoring(
      { authMethod: "session", userId, sessionId: randomUUID() },
      workspaceId,
      { deviceId: id },
    );
    return HerdrMonitoring.parse(data).devices[0]!;
  };
  const submit = async (value: unknown, receivedAt?: string) => {
    const input = HerdrSubmissionInput.parse(value);
    await client.query("SELECT set_config('herdr_test.received_at', $1, false)", [
      receivedAt ?? input.sentAt,
    ]);
    const result = await client.query(
      `
        INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
          sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline","durableSessions","endedSessionIds")
        VALUES ($1,$2,$3,$4,$5,$6,$7,decode(repeat('00',32),'hex'),$8,$9,$10,$11)
      `,
      [
        workspaceId,
        id,
        input.submissionId,
        input.streamId,
        input.sequence,
        input.kind,
        input.sentAt,
        JSON.stringify("observations" in input ? input.observations : []),
        input.kind === "baseline" && input.gapBeforeBaseline,
        input.kind === "baseline" && !!input.durableSessions,
        input.kind === "baseline" ? (input.endedSessionIds ?? []) : [],
      ],
    );
    expect(result.rowCount).toBe(1);
  };
  const now = Date.now();
  const time = (seconds: number) => new Date(now + seconds * 1000).toISOString();
  return { id, time, submit, monitor };
}

it("carries covered states past the hour and receipt limits without adding observations", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID(), randomUUID()], time(-3900));
  const other = base.observations[1]!;
  other.status = "idle";
  await submit(base);
  let sequence = 0;
  for (let second = -3890; second <= -110; second += 30) {
    await submit({ ...herdrSignal(base, ++sequence), sentAt: time(second) });
  }
  const offline = await monitor();
  expect(offline.freshness).toBe("offline");
  const duration = Date.parse(time(-20)) - Date.parse(offline.activity.windowStart);
  expect(offline.activity.byAgentType).toMatchObject([
    {
      sessions: 2,
      observations: 0,
      attentionEvents: 0,
      observedMilliseconds: { working: duration, idle: duration },
    },
  ]);

  // Add changes after the window starts. The old Idle reading is now only in history.
  const change = (second: number) =>
    submit({
      ...herdrObservation(base, other, ++sequence, "done", time(second)),
      sentAt: time(second),
    });
  await change(-100);
  await submit({ ...herdrSignal(base, ++sequence), sentAt: time(-80) });
  const changed = await monitor();
  expect(changed.activity.byAgentType).toMatchObject([
    {
      sessions: 2,
      observations: 1,
      observedMilliseconds: {
        working: 3600000,
        idle: Date.parse(time(-100)) - Date.parse(changed.activity.windowStart),
      },
    },
  ]);

  // Neither the receipt page nor the history page now contains the Working reading.
  const late = herdrBaseline([randomUUID()]).observations[0]!;
  await submit({
    ...herdrObservation(base, late, ++sequence, "idle", time(-79)),
    sentAt: time(-79),
  });
  for (let i = 0; i < 260; i++) {
    if (i === 8)
      await submit({
        ...herdrObservation(base, late, ++sequence, "working", time(-80)),
        sentAt: time(-73),
      });
    if (i === 10) await submit({ ...herdrSignal(base, ++sequence), sentAt: time(-72.5) });
    await change(-75 + i / 4);
  }
  await submit({ ...herdrSignal(base, ++sequence), sentAt: time(-5) });
  const busy = await monitor();
  expect(busy.activity).toMatchObject({
    limited: true,
    byAgentType: [
      {
        sessions: 3,
        observations: 254,
        observedMilliseconds: {
          working: 3600000,
          idle: Date.parse(time(-100)) - Date.parse(busy.activity.windowStart),
        },
      },
    ],
  });
  const empty = { ...herdrBaseline([], time(-4)), gapBeforeBaseline: true };
  await submit(empty);
  await submit({ ...herdrSignal(empty, 1), sentAt: time(-3) });
  const ended = await monitor();
  expect(ended.readings).toEqual([]);
  // The first Done reading at -100 s is outside the latest 256 submissions.
  // Both covered states end at the replacement baseline.
  expect(ended.activity.byAgentType).toMatchObject([
    {
      sessions: 2,
      observedMilliseconds: {
        working: Date.parse(time(-4)) - Date.parse(ended.activity.windowStart),
        idle: Date.parse(time(-100)) - Date.parse(ended.activity.windowStart),
        done: 96_000,
      },
    },
  ]);
});

it("recovers the covered time before a gap removes the saved heartbeat", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3680));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3670) });
  await submit({ ...herdrSignal(base, 2), sentAt: time(-3590) });
  await submit({ ...herdrSignal(base, 3, "gap"), sentAt: time(-3580) });
  const { activity } = await monitor();
  expect(activity.byAgentType).toMatchObject([
    {
      observations: 0,
      observedMilliseconds: { working: Date.parse(time(-3580)) - Date.parse(activity.windowStart) },
    },
  ]);
});

it("ignores an earlier reading after a renewal at exactly 90 seconds", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3665));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3660) });
  await submit({ ...herdrSignal(base, 2), sentAt: time(-3570) });
  await submit({
    ...herdrObservation(base, base.observations[0]!, 3, "idle", time(-3571)),
    sentAt: time(-3569),
  });
  const { activity } = await monitor();
  expect(activity.byAgentType).toMatchObject([
    {
      observations: 1,
      observedMilliseconds: {
        working: Date.parse(time(-3570)) - Date.parse(activity.windowStart),
        idle: 0,
      },
    },
  ]);
});

async function heartbeats(
  id: string,
  streamId: string,
  sequence: number,
  start: string,
  count: number,
) {
  const receipts = await client.query(
    `INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
       sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline")
     SELECT $1, $2, gen_random_uuid(), $3, $5::int + i, 'heartbeat',
       set_config('herdr_test.received_at', ($4::timestamptz + (i - 1) * interval '30 seconds')::text, false)::timestamptz,
       decode(repeat('00',32),'hex'), '[]', false FROM generate_series(1,$6::int) i`,
    [workspaceId, id, streamId, start, sequence, count],
  );
  expect(receipts.rowCount).toBe(count);
}

async function stream(hours: number, count: number) {
  const deviceData = await device();
  const { time, submit } = deviceData;
  const agents = Array.from({ length: count }, () => randomUUID());
  let base = herdrBaseline(agents, time(-hours * 3600));
  let sequence = 0;
  let next = -hours * 3600;
  await submit(base);
  async function through(second: number) {
    // Keep each insert below the query timeout even on a busy test server.
    while (next <= second) {
      const count = Math.min(512, 1 + Math.floor((second - next) / 30));
      await heartbeats(deviceData.id, base.streamId, sequence, time(next), count);
      next += 30 * count;
      sequence += count;
    }
  }
  async function replace(second: number, ids: string[]) {
    base = herdrBaseline(ids, time(second));
    sequence = 0;
    next = second;
    await submit(base);
  }
  async function change(
    index: number,
    second: number,
    status: (typeof base.observations)[number]["status"],
    observed = second,
  ) {
    await submit({
      ...herdrObservation(base, base.observations[index]!, ++sequence, status, time(observed)),
      sentAt: time(second),
    });
  }
  async function gap(second: number) {
    await submit({ ...herdrSignal(base, ++sequence, "gap"), sentAt: time(second) });
  }
  return { ...deviceData, agents, through, replace, change, gap };
}

it.each([
  ["another agent starts", -300, 1, 2, true],
  ["short reconnect", -1800, 1, 1, true],
  ["all agents end", -600, 2, 0, true],
  ["no new heartbeat", -60, 2, 2, false],
] as const)("keeps earlier coverage when %s", async (_, at, count, remaining, resume) => {
  const { agents, time, through, replace, monitor } = await stream(2, count);
  await through(at - 30);
  await replace(at, [...agents, randomUUID()].slice(0, remaining));
  if (resume) await through(-30);
  const { activity } = await monitor();
  const earlier = Date.parse(time(at)) - Date.parse(activity.windowStart);
  const later = resume ? 3600000 - earlier : 0;
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        sessions: count + remaining,
        observations: remaining,
        observedMilliseconds: {
          working: earlier + (remaining ? later : 0),
          blocked: (count === 2 ? earlier : 0) + (remaining === 2 ? later : 0),
        },
      },
    ],
  });
});

it("ends each missing agent at its own replacement baseline", async () => {
  const { agents, time, through, replace, monitor } = await stream(2, 2);
  for (const second of [-2700, -1800, -900]) {
    await through(second - 30);
    await replace(second, second === -1800 ? [] : agents.slice(0, 1));
  }
  await through(-30);
  const { activity } = await monitor();
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        sessions: 4,
        observations: 2,
        observedMilliseconds: {
          working: 2700000,
          blocked: Date.parse(time(-2700)) - Date.parse(activity.windowStart),
        },
      },
    ],
  });
});

it.each([30, 60])("keeps the previous state after %i changes of another agent", async (changes) => {
  const { through, time, monitor, change } = await stream(3, 2);
  for (let i = 0; i < changes; i++) {
    const second = -10000 + i * 90;
    await through(second);
    await change(1, second, i % 2 ? "idle" : "blocked");
  }
  await through(-300);
  await change(0, -300, "done");
  await through(-30);
  const { activity } = await monitor();
  const working = Date.parse(time(-300)) - Date.parse(activity.windowStart);
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [{ observations: 1, observedMilliseconds: { working, done: 3600000 - working } }],
  });
});

it("recovers a state from an eight-hour stream with four agents", async () => {
  const { through, time, monitor, change } = await stream(8, 4);
  await through(-28500);
  await change(0, -28500, "idle");
  for (let i = 0; i < 80; i++) {
    const second = -28000 + i * 300;
    await through(second);
    await change(1 + (i % 3), second, i % 2 ? "idle" : "blocked");
  }
  await through(-4200);
  await change(0, -4200, "working");
  await through(-1200);
  await change(0, -1200, "done");
  await through(-30);
  const { activity } = await monitor();
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        sessions: 4,
        observedMilliseconds: {
          working: Date.parse(time(-1200)) - Date.parse(activity.windowStart),
        },
      },
    ],
  });
});

it("accepts a change within five seconds of the first heartbeat in the hour", async () => {
  const { through, time, monitor, change } = await stream(2, 2);
  for (let i = 0; i < 60; i++) {
    const second = -7000 + i * 50;
    await through(second);
    await change(1, second, "idle");
  }
  await through(-3630);
  await change(0, -3629, "idle");
  await through(-3570);
  await change(0, -3569, "working");
  await through(-30);
  const { activity } = await monitor();
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        observedMilliseconds: {
          working: Date.parse(activity.windowStart) + 3600000 - Date.parse(time(-3569)),
        },
      },
    ],
  });
});

it("does not restore a replaced stream across a hole before the hour", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3800));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3790) });
  await submit({ ...herdrSignal(base, 2), sentAt: time(-3700) });
  await submit({ ...herdrSignal(base, 3), sentAt: time(-3630) });
  await submit({ ...herdrSignal(base, 4), sentAt: time(-3570) });
  await submit(herdrBaseline([], time(-3540)));
  expect((await monitor()).activity).toMatchObject({ limited: false, byAgentType: [] });
});

it("ends the previous stream at a gap even when replacement comes later", async () => {
  const { through, time, monitor, gap, replace } = await stream(2, 1);
  await through(-1800);
  await gap(-1799);
  await replace(-1720, []);
  const { activity } = await monitor();
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        observedMilliseconds: {
          working: Date.parse(time(-1799)) - Date.parse(activity.windowStart),
        },
      },
    ],
  });
});

it("clips activity at revocation after a replacement baseline", async () => {
  const { id, agents, through, replace, monitor } = await stream(2, 1);
  await through(-300);
  await replace(-290, agents);
  await through(-30);
  const result = await db.herdrDevice.update({
    where: { id },
    data: { revokedAt: new Date() },
  });
  await client.query("SELECT pg_sleep(0.005)");
  const { activity } = await monitor();
  const end = result.revokedAt!.getTime();
  expect(Date.parse(activity.windowStart) + 3600000).toBeGreaterThan(end);
  expect(activity.byAgentType).toMatchObject([
    {
      sessions: 2,
      observedMilliseconds: { working: end - Date.parse(activity.windowStart) },
    },
  ]);
});

it("discards a reversed reading before the hour and retains its time bound", async () => {
  const { through, change, replace, monitor } = await stream(2, 1);
  await through(-3630);
  await change(0, -3610, "working");
  await change(0, -3605, "working", -3611);
  await through(-3570);
  await change(0, -3569, "idle", -3610);
  await through(-60);
  await replace(-50, []);
  expect((await monitor()).activity).toMatchObject({
    limited: false,
    byAgentType: [],
  });
});

it.each([2047, 2048, 2049])("checks the baseline among %i earlier changes", async (count) => {
  const { id, time, submit, monitor } = await device();
  // An empty baseline counts as a change. Even 2,049 changes fit the reading limit.
  const base = herdrBaseline([], time(-10800));
  const agent = herdrBaseline([randomUUID()]).observations[0]!;
  await submit(base);
  let sequence = 0;
  let next = -10800;
  for (let i = 1; i < count; i++) {
    const second = -10800 + i * 3;
    if (second >= next) {
      await submit({ ...herdrSignal(base, ++sequence), sentAt: time(next) });
      next += 30;
    }
    const sentAt = time(second);
    await submit({
      ...herdrObservation(base, agent, ++sequence, i % 2 ? "idle" : "working", sentAt),
      sentAt,
    });
  }
  await heartbeats(id, base.streamId, sequence, time(next), -next / 30);
  expect((await monitor()).activity).toMatchObject(
    count > 2048
      ? { limited: true, byAgentType: [] }
      : {
          limited: false,
          byAgentType: [
            {
              observations: 0,
              observedMilliseconds: { [count % 2 ? "working" : "idle"]: 3600000 },
            },
          ],
        },
  );
});

it.each([2047, 2049])("checks %i earlier readings in eight batches", async (count) => {
  const { id, time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3900));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3900) });
  // Include the baseline reading in the limit. The remaining readings
  // repeat the same state and fit in eight observation submissions.
  for (let i = 0; i < 8; i++) {
    const length = Math.min(256, count - 1 - i * 256);
    const batch = Array.from({ length }, (_, index) => ({
      ...base.observations[0]!,
      order: index + 1,
    }));
    await submit(herdrObservationBatch(base, batch, i + 2, "working", time(-3890 + i)));
  }
  await heartbeats(id, base.streamId, 9, time(-3870), 129);
  expect((await monitor()).activity).toMatchObject(
    count > 2048
      ? { limited: true, byAgentType: [] }
      : {
          limited: false,
          byAgentType: [{ observations: 0, observedMilliseconds: { working: 3600000 } }],
        },
  );
});

it.each(["current", "replaced"])(
  "keeps unchanged agents in a %s eight-hour stream",
  async (kind) => {
    const { agents, through, change, replace, monitor, time } = await stream(8, 6);
    // Two agents keep their states. Each of four others changes every four minutes.
    // Commit the history together so disk waits do not move the first change out of the hour.
    await client.query("BEGIN");
    try {
      for (let i = 0; i < 475; i++) {
        const second = -28800 + 20 + i * 60;
        await through(second);
        await change(2 + (i % 4), second, i % 8 < 4 ? "idle" : "done");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    const replaced = kind === "replaced";
    if (replaced) {
      await through(-330);
      await replace(-300, [...agents, randomUUID()]);
    }
    await through(-30);
    const { activity } = await monitor();
    // The evening baseline includes the same Working and Blocked agents,
    // the four changing agents and one new Blocked agent.
    const afterStart = replaced
      ? Date.parse(activity.windowStart) + 3600000 - Date.parse(time(-300))
      : 0;
    expect(activity).toMatchObject({
      limited: false,
      byAgentType: [
        {
          sessions: replaced ? 13 : 6,
          observations: replaced ? 62 : 55,
          observedMilliseconds: { working: 3600000, blocked: 3600000 + 5 * afterStart },
        },
      ],
    });
  },
);

it("uses the highest device time before a replaced stream starts", async () => {
  const { time, submit, monitor } = await device();
  const earlier = herdrBaseline([], time(-3730));
  await submit(earlier);
  await submit({ ...herdrSignal(earlier, 1), sentAt: time(-3700) }, time(-3705));
  const base = herdrBaseline([randomUUID()], time(-3703));
  await submit(base);
  for (let i = 1; i <= 4; i++)
    await submit({ ...herdrSignal(base, i), sentAt: time(-3720 + i * 30) });
  await submit(herdrBaseline([], time(-3570)));
  expect((await monitor()).activity).toMatchObject({ limited: false, byAgentType: [] });
});

it("orders tied receipts before the hour by baseline time", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3720));
  const empty = herdrBaseline([], time(-3630));
  if (base.streamId > empty.streamId)
    [base.streamId, empty.streamId] = [empty.streamId, base.streamId];
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3690) });
  await submit({ ...herdrSignal(base, 2), sentAt: time(-3630) });
  await submit(empty);
  expect((await monitor()).activity).toMatchObject({ limited: false, byAgentType: [] });
});

it("respects batch order, a tied unknown and the next later reading before the hour", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-3750));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-3740) });
  const sample = base.observations[0]!;
  await submit({
    ...herdrObservation(base, sample, 2, "working", time(-3720)),
    sentAt: time(-3710),
    observations: (["idle", "unknown", "done", "blocked"] as const).map((status, i) => ({
      ...sample,
      status,
      order: i + 1,
      observationId: randomUUID(),
      observedAt: time(i === 3 ? -3710 : -3720),
    })),
  });
  for (let i = 3; i <= 7; i++)
    await submit({ ...herdrSignal(base, i), sentAt: time(-3780 + i * 30) });
  const { activity } = await monitor();
  expect(activity).toMatchObject({
    limited: false,
    byAgentType: [
      {
        observations: 0,
        observedMilliseconds: {
          blocked: Date.parse(time(-3480)) - Date.parse(activity.windowStart),
        },
      },
    ],
  });
});

it.each([4095, 4096, 4097])("checks coverage for %i earlier receipts", async (count) => {
  // The first retained heartbeat is 65 seconds before the hour.
  const start = -3665 - (count - 1) * 30;
  const { through, replace, monitor, time } = await stream(-start / 3600, 1);
  await through(-35);
  expect((await monitor()).activity).toMatchObject({
    limited: false,
    byAgentType: [{ observedMilliseconds: { working: 3600000 } }],
  });
  await replace(-30, []);
  const { activity } = await monitor();
  expect(activity).toMatchObject(
    count > 4096
      ? { limited: true, byAgentType: [] }
      : {
          limited: false,
          byAgentType: [
            {
              observations: 0,
              observedMilliseconds: {
                working: Date.parse(time(-30)) - Date.parse(activity.windowStart),
              },
            },
          ],
        },
  );
});

it("does not extend an old state past a baseline tied at the receipt limit", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-350));
  const empty = herdrBaseline([], time(-300));
  if (base.streamId > empty.streamId)
    [base.streamId, empty.streamId] = [empty.streamId, base.streamId];
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-340) });
  await submit({ ...herdrSignal(base, 2), sentAt: time(-300) });
  await submit({ ...herdrSignal(base, 3), sentAt: time(-300) });
  await submit(empty);
  for (let i = 1; i <= 255; i++) await submit({ ...herdrSignal(empty, i), sentAt: time(-270 + i) });
  expect((await monitor()).activity).toMatchObject({ limited: true, byAgentType: [] });
});

it("does not apply a later heartbeat to an interval that a fast reading closed", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-100));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-99) });
  await submit(
    {
      ...herdrObservation(base, base.observations[0]!, 2, "idle", time(-6)),
      sentAt: time(-6),
    },
    time(-10),
  );
  await submit({ ...herdrSignal(base, 3), sentAt: time(-6) }, time(-10));
  expect((await monitor()).activity).toMatchObject({
    limited: false,
    byAgentType: [{ observations: 2, observedMilliseconds: { working: 90000 } }],
  });
});

it("checks the start of a retained baseline after a backward clock step", async () => {
  const { id, time, submit, monitor } = await device();
  const earlier = herdrBaseline([], time(-3700));
  await submit(earlier);
  await submit({ ...herdrSignal(earlier, 1), sentAt: time(-3686) }, time(-3691));
  // The earlier heartbeat is outside the 90-second lookback. Its device time
  // still excludes the baseline reading from the new coverage period.
  const base = herdrBaseline([randomUUID()], time(-3687));
  await submit(base);
  await heartbeats(id, base.streamId, 0, time(-3680), 100);
  await submit(herdrBaseline([], time(-700)));
  expect((await monitor()).activity).toMatchObject({ limited: false, byAgentType: [] });
});

it("counts only retained finished turns in a limited hour", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-60));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-59) });
  for (const [seq, status] of [
    [2, "done"],
    [3, "working"],
    [4, "done"],
  ] as const) {
    const sentAt = time(-59 + seq);
    await submit({ ...herdrObservation(base, base.observations[0]!, seq, status, sentAt), sentAt });
  }
  for (let seq = 5; seq < 260; seq++)
    await submit({ ...herdrSignal(base, seq), sentAt: time(-54 + seq / 5) });
  expect((await monitor()).activity).toMatchObject({
    limited: true,
    byAgentType: [{ observations: 1, finishedTurns: 1 }],
  });
});

it("checks heartbeat expiry for a fast reading outside the latest 256 submissions", async () => {
  const { time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID()], time(-540));
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: time(-539) });
  await submit(
    { ...herdrObservation(base, base.observations[0]!, 2, "idle", time(-445)), sentAt: time(-445) },
    time(-450),
  );
  for (let i = 0; i < 260; i++)
    await submit({ ...herdrSignal(base, 3 + i), sentAt: time(-450 + i * 1.7) });
  expect((await monitor()).activity).toMatchObject({
    limited: true,
    byAgentType: [
      {
        sessions: 1,
        observations: 0,
        attentionEvents: 0,
        observedMilliseconds: { working: 90000 },
      },
    ],
  });
});

async function delayedBoundary(
  kind: "gap" | "baseline",
  received: number,
  { fast = true, omitted = false } = {},
) {
  const { time, submit, monitor } = await device();
  const at = (second: number) => time(second - 300);
  const base = herdrBaseline([randomUUID(), randomUUID()], at(0));
  base.observations[1]!.agentType = "claude";
  base.observations[1]!.status = "working";
  await submit(base);
  await submit({ ...herdrSignal(base, 1), sentAt: at(1) });
  const sentAt = at(fast ? 15 : 10);
  await submit(
    {
      ...herdrObservation(base, base.observations[0]!, 2, "idle", sentAt),
      sentAt,
    },
    at(10),
  );
  const end = at(fast ? 12 : 8);
  await submit(
    kind === "gap" ? { ...herdrSignal(base, 3, "gap"), sentAt: end } : herdrBaseline([], end),
    at(received),
  );
  if (omitted) {
    // Keep the boundary but move the change outside the latest 256 submissions.
    const replacement = herdrBaseline([], at(16));
    await submit(replacement);
    for (let i = 1; i <= 254; i++)
      await submit({ ...herdrSignal(replacement, i), sentAt: at(16 + i) });
  }
  const { activity } = await monitor();
  const observedMilliseconds = { working: fast ? 11000 : 7000, idle: 0 };
  expect(activity).toMatchObject({
    limited: omitted,
    byAgentType: [
      { agentType: "claude", observations: omitted ? 0 : 1, observedMilliseconds },
      { agentType: "codex", observations: omitted ? 0 : 2, observedMilliseconds },
    ],
  });
}

it.each(["gap", "baseline"] as const)(
  "ends both agents at the delayed %s across the fast reading time",
  async (kind) => {
    for (const received of [14.999, 15, 15.001]) await delayedBoundary(kind, received);
  },
);

it("ends an omitted fast reading at the retained delayed gap", async () => {
  await delayedBoundary("gap", 15.001, { omitted: true });
});

it("ends an on-time change at the earlier send time of a delayed gap", async () => {
  await delayedBoundary("gap", 11, { fast: false });
});

it("explains time with zero observations only for the affected group", async () => {
  const { id, time, submit, monitor } = await device();
  const base = herdrBaseline([randomUUID(), randomUUID()], time(-3900));
  base.observations[1]!.agentType = "claude";
  await submit(base);
  await heartbeats(id, base.streamId, 0, time(-3890), 130);
  await submit({
    ...herdrObservation(base, base.observations[1]!, 131, "idle", time(-10)),
    sentAt: time(-10),
  });
  const result = await monitor();
  const html = renderToStaticMarkup(
    createElement(HerdrObservations, {
      data: {
        checkedAt: time(0),
        devices: [result],
        associations: [],
        associationsTruncated: false,
      },
      names: new Map(),
      deviceFilter: {},
    }),
  );
  expect(html).toContain("1 session · 0 observations");
  expect(html).toContain("Working 1 h");
  expect(
    html.match(/An earlier reading can supply time while heartbeats continue\./g),
  ).toHaveLength(1);
});

it("counts A once while B joins and leaves, and excludes time without coverage", async () => {
  const { time, submit, monitor } = await device();
  const a = randomUUID(),
    b = randomUUID();
  const baseline = async (second: number, ids: string[], gap = false, ends: string[] = []) => {
    const base = herdrBaseline(ids, time(second));
    base.durableSessions = true;
    base.gapBeforeBaseline = gap;
    base.endedSessionIds = ends;
    base.observations.forEach((row, i) => {
      row.slotId = String(i).repeat(64);
    });
    await submit(base);
    await submit({ ...herdrSignal(base, 1), sentAt: base.sentAt });
    return base;
  };
  await baseline(-160, [a]);
  await baseline(-130, [a, b]);
  const alone = await baseline(-100, [a], false, [b]);
  await submit({ ...herdrSignal(alone, 2, "gap"), sentAt: time(-80) });
  const restart = await baseline(-50, [a], true);
  await submit({ ...herdrSignal(restart, 2, "gap"), sentAt: time(-20) });
  expect((await monitor()).activity.byAgentType).toMatchObject([
    { sessions: 2, observations: 5, observedMilliseconds: { working: 110000, blocked: 30000 } },
  ]);
});

it("uses heartbeat coverage for a quiet durable agent and stops at expiry", async () => {
  const { id, time, submit, monitor } = await device();
  const agentSessionId = randomUUID();
  const baseline = async (second: number, status: "working" | "blocked") => {
    const base = herdrBaseline([agentSessionId], time(second));
    base.durableSessions = true;
    Object.assign(base.observations[0]!, { status, slotId: "c".repeat(64) });
    await submit(base);
    await submit({ ...herdrSignal(base, 1), sentAt: base.sentAt });
    return base;
  };
  const workingSince = async () =>
    (
      await db.herdrAgentState.findFirstOrThrow({
        where: { workspaceId, deviceId: id, agentSessionId },
      })
    ).workingSince?.toISOString();
  const first = await baseline(-400, "working");
  await submit({ ...herdrSignal(first, 2), sentAt: time(-340) });
  await baseline(-280, "working");
  expect(await workingSince()).toBe(first.sentAt);
  const renewed = await baseline(-160, "working");
  expect(await workingSince()).toBe(renewed.sentAt);
  await submit({ ...herdrSignal(renewed, 2), sentAt: time(-100) });
  await submit({ ...herdrSignal(renewed, 3), sentAt: time(-40) });
  const blocked = await baseline(-10, "blocked");
  expect((await monitor()).attention).toMatchObject([
    { agentSessionId, observedAt: blocked.sentAt },
  ]);
});

it.each(["blocked", "done"] as const)(
  "uses a marked %s baseline before the hour for duration only",
  async (status) => {
    const { time, submit, id, monitor } = await device();
    const agent = randomUUID();
    const inventory = async (second: number, status: "working" | "blocked" | "done") => {
      const base = herdrBaseline([agent], time(second));
      base.durableSessions = true;
      Object.assign(base.observations[0]!, { status, slotId: "b".repeat(64) });
      await submit(base);
      return base;
    };
    const before = await inventory(-3950, "working");
    await heartbeats(id, before.streamId, 0, time(-3940), 1);
    const marked = await inventory(-3900, status);
    await heartbeats(id, marked.streamId, 0, time(-3890), 130);
    expect(
      await db.$queryRaw`SELECT "baselineAttention","finishedPositions" FROM "HerdrSubmission" WHERE "workspaceId"=${workspaceId}::uuid AND "deviceId"=${id}::uuid AND "streamId"=${marked.streamId}::uuid AND sequence=0`,
    ).toEqual([
      {
        baselineAttention: status === "blocked" ? [1] : [],
        finishedPositions: status === "done" ? [1] : [],
      },
    ]);
    expect((await monitor()).activity).toMatchObject({
      limited: false,
      byAgentType: [
        {
          observations: 0,
          attentionEvents: 0,
          sessions: 1,
          finishedTurns: 0,
          observedMilliseconds: { [status]: 3600000 },
        },
      ],
    });
  },
);

it("bounds durable time by independent coverage across three streams (61402)", async () => {
  let seed = 61402;
  const pick = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  for (let trial = 0; trial < 48; trial++) {
    const { time, submit, monitor } = await device();
    const agent = randomUUID();
    let working = 0,
      idle = 0;
    for (let i = 0; i < 3; i++) {
      const skew = [-8, 0, 4][pick(3)]!;
      const start = -600 + 180 * i;
      const beat = start + 10 + pick(10);
      const change = beat + 15 + pick(15);
      const gap = change + 20 + pick(10);
      const base = herdrBaseline([agent], time(start + skew));
      base.durableSessions = true;
      base.gapBeforeBaseline = i > 0;
      base.observations[0]!.slotId = "d".repeat(64);
      await submit(base, time(start));
      await submit({ ...herdrSignal(base, 1), sentAt: time(beat + skew) }, time(beat));
      await submit(
        herdrObservationBatch(base, base.observations, 2, "idle", time(change + skew)),
        time(change),
      );
      await submit({ ...herdrSignal(base, 3, "gap"), sentAt: time(gap + skew) }, time(gap));
      working += (change + skew - beat) * 1000;
      idle += (Math.min(gap, gap + skew) - change - skew) * 1000;
    }
    expect((await monitor()).activity.byAgentType).toMatchObject([
      {
        sessions: 1,
        observations: 6,
        observedMilliseconds: { working, idle, blocked: 0, done: 0 },
      },
    ]);
  }
});

it("compares legacy trigger results with independent intervals (61401)", async () => {
  let seed = 61401;
  const pick = (n: number) =>
    Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  for (let trial = 0; trial < 32; trial++) {
    const { time, submit, monitor } = await device();
    const ids = [randomUUID(), randomUUID()];
    let working = 0,
      blocked = 0,
      observations = 0;
    for (let i = 0; i < 3; i++) {
      const start = -800 + i * 240;
      const skew = [-8, 0, 4][pick(3)]!;
      const beat = start + 10 + pick(10);
      const change = beat + 20 + pick(10);
      const renewed = change + 10;
      const end = renewed + 20 + pick(30);
      const gap = pick(2) === 1;
      const base = herdrBaseline(ids, time(start + skew));
      base.observations[1]!.status = "working";
      await submit(base, time(start));
      await submit({ ...herdrSignal(base, 1), sentAt: time(beat) }, time(beat));
      await submit(
        herdrObservationBatch(base, base.observations, 2, "blocked", time(change + skew)),
        time(change),
      );
      await submit({ ...herdrSignal(base, 3), sentAt: time(renewed) }, time(renewed));
      const late = base.observations.filter(() => pick(2) === 1);
      if (late.length)
        await submit(
          {
            ...herdrObservationBatch(base, late, 4, "idle", time(change + skew - 1)),
            sentAt: time(renewed + 5),
          },
          time(renewed + 5),
        );
      if (gap)
        await submit(
          { ...herdrSignal(base, late.length ? 5 : 4, "gap"), sentAt: time(end + skew) },
          time(end),
        );
      working += 2 * (change + skew - beat) * 1000;
      blocked +=
        (2 - late.length) * ((gap ? end + Math.min(0, skew) : renewed + 90) - change - skew) * 1000;
      observations += 4 + late.length;
    }
    expect((await monitor()).activity.byAgentType).toEqual([
      {
        agentType: "codex",
        sessions: 6,
        observations,
        attentionEvents: 6,
        finishedTurns: 0,
        observedMilliseconds: { working, idle: 0, blocked, done: 0 },
      },
    ]);
  }
});

it("reads a bounded prefix from a large receipt table with the default planner", async () => {
  // Give the planner real statistics even when this test runs alone.
  const target = await device();
  for (let i = 0; i < 8; i++) {
    const { id, time, submit } = i === 0 ? target : await device();
    const base = herdrBaseline([randomUUID()], time(-24000));
    await submit(base);
    await heartbeats(id, base.streamId, 0, time(-23990), 800);
  }
  await client.query('ANALYZE "HerdrSubmission"');
  await db.$transaction(async (tx) => {
    const counts = async () =>
      (
        await tx.$queryRaw<{ sequential: bigint; indexed: bigint }[]>`
 SELECT seq_tup_read AS sequential,idx_tup_fetch AS indexed FROM pg_stat_xact_user_tables
 WHERE relname='HerdrSubmission' AND schemaname=current_schema()`
      )[0]!;
    const before = await counts();
    const rows = await readRecentHerdrRows(tx, workspaceId, target.id, new Date());
    expect(
      rows
        .get(target.id)
        ?.filter((row) => row.evidence)
        .map((row) => row.sequence),
    ).toEqual([0, 1]);
    expect(await tx.$queryRaw`SHOW enable_seqscan`).toEqual([{ enable_seqscan: "on" }]);
    const after = await counts();
    expect(after.sequential - before.sequential).toBe(0n);
    expect(after.indexed - before.indexed).toBeLessThan(512n);
  });
});
