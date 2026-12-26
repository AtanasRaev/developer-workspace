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
  const submit = async (value: unknown) => {
    const input = HerdrSubmissionInput.parse(value);
    await client.query("SELECT set_config('herdr_test.received_at', $1, false)", [input.sentAt]);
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
  return { time, submit, monitor };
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
  // The first retained receipt is at -73 s. After the five-second clock
  // allowance, the first certain reading is at -67.75 s. Removal is at -4 s.
  expect(ended.activity.byAgentType).toMatchObject([
    { sessions: 1, observedMilliseconds: { working: 0, done: 63_750 } },
  ]);
});

it("retains the boundary pair after a gap removes the saved heartbeat", async () => {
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
  expect((await monitor()).activity.byAgentType).toMatchObject([
    { observations: 1, observedMilliseconds: { working: 0, idle: 0 } },
  ]);
});
