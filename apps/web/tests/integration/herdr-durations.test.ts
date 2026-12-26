import { randomUUID } from "node:crypto";
import { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getDb, poolConfig } from "@/lib/db";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import { herdrBaseline, herdrObservation, herdrSignal } from "../fixtures/herdr-monitoring";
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
          sequence, kind, "sentAt", digest, observations, "gapBeforeBaseline")
        VALUES ($1,$2,$3,$4,$5,$6,$7,decode(repeat('00',32),'hex'),$8,$9)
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
  expect((await monitor()).activity).toMatchObject({
    limited: true,
    byAgentType: [
      { sessions: 3, observations: 254, observedMilliseconds: { working: 3600000, idle: 0 } },
    ],
  });
  const empty = { ...herdrBaseline([], time(-4)), gapBeforeBaseline: true };
  await submit(empty);
  await submit({ ...herdrSignal(empty, 1), sentAt: time(-3) });
  const ended = await monitor();
  expect(ended.readings).toEqual([]);
  // The last Done reading before the retained receipts was at -73.25 s.
  // Both covered states end at the replacement baseline.
  expect(ended.activity.byAgentType).toMatchObject([
    {
      sessions: 2,
      observedMilliseconds: {
        working: Date.parse(time(-4)) - Date.parse(ended.activity.windowStart),
        idle: 0,
        done: 69_250,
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
    if (next > second) return;
    const count = 1 + Math.floor((second - next) / 30);
    await heartbeats(deviceData.id, base.streamId, sequence, time(next), count);
    next += 30 * count;
    sequence += count;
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

it("reports a missing prefix only when the change limit hides the baseline", async () => {
  const { through, change, monitor } = await stream(2, 1);
  await through(-4500);
  for (let i = 0; i < 257; i++) {
    const second = -4500 + i * 3;
    await through(second);
    await change(0, second, i % 2 ? "working" : "idle");
  }
  await through(-30);
  expect((await monitor()).activity).toMatchObject({ limited: true, byAgentType: [] });
});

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

it("limits a replaced stream when its heartbeat proof exceeds the read limit", async () => {
  const { through, replace, monitor } = await stream(19, 1);
  await through(-60);
  expect((await monitor()).activity).toMatchObject({
    limited: false,
    byAgentType: [{ observedMilliseconds: { working: 3600000 } }],
  });
  await replace(-30, []);
  expect((await monitor()).activity).toMatchObject({ limited: true, byAgentType: [] });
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
