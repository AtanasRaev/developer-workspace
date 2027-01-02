import { randomUUID } from "node:crypto";
import type { HerdrHistory } from "@devws/contracts/herdr-history";
import { Temporal } from "@js-temporal/polyfill";
import { Client, type QueryConfig } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as personal } from "@/app/api/v1/account/export.zip/route";
import { GET } from "@/app/api/v1/workspaces/[id]/herdr-history/route";
import { GET as monitor } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/route";
import { POST as assign } from "@/app/api/v1/workspaces/[id]/herdr-profiles/assignments/route";
import { getDb, poolConfig } from "@/lib/db";
import { dayBounds } from "@/modules/herdr/history-day";
import * as historyStore from "@/modules/herdr/history-store";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const today = Temporal.Now.plainDateISO("UTC");
const month = today.subtract({ months: 2 }).with({ day: 1 });
const monday = month.add({ days: 8 - month.dayOfWeek });
const date = monday.toString();
const at = (seconds: number) => new Date(Date.parse(date) + seconds * 1000);
let userId: string, cookie: string, workspaceId: string, deviceId: string, restore: string;

beforeAll(async () => {
  await resetTestDatabase(db);
  ({ userId, cookie } = await createSignedInUser(db, "agent-history@example.test"));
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
async function device(name = "Desk") {
  return db.herdrDevice.create({
    data: { workspaceId, userId, name, credentialDigest: Buffer.alloc(32) },
  });
}
beforeEach(async () => {
  await db.herdrDevice.deleteMany({ where: { workspaceId } });
  await zone("UTC");
  deviceId = (await device()).id;
});

function request(query = "", id = workspaceId, session = cookie) {
  return apiRequest(GET, "/workspaces/" + id + "/herdr-history" + query, {
    cookie: session,
    params: { id },
  });
}
async function read(query = ""): Promise<HerdrHistory> {
  const response = await request(query);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  return (await response.json()).data;
}

type Base = ReturnType<typeof herdrBaseline>;
type Reading = Base["observations"][number];
async function insert(base: Base, sequence: number, time: Date, observations: Reading[]) {
  const kind = sequence === 0 ? "baseline" : observations.length ? "observations" : "heartbeat";
  expect(
    await db.$executeRaw`
    INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
      sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions")
    SELECT ${workspaceId}::uuid,${deviceId}::uuid,gen_random_uuid(),${base.streamId}::uuid,
      ${sequence},${kind},${time},${Buffer.alloc(32)},${JSON.stringify(observations)}::jsonb,
      false,${sequence === 0 && !!base.durableSessions}
    FROM set_config('herdr_test.received_at', ${time.toISOString()}, true)`,
  ).toBe(1);
}
async function start(time = at(0), ids: string[] = [randomUUID()], durable = true) {
  const base = herdrBaseline(ids, time.toISOString());
  if (durable) {
    base.durableSessions = true;
    for (const [i, o] of base.observations.entries())
      o.slotId = (i + 1).toString(16).padStart(64, "0");
  }
  await insert(base, 0, time, base.observations);
  await insert(base, 1, new Date(+time + 1000), []);
  return base;
}
async function timeline() {
  const base = await start();
  for (const [i, [second, status]] of (
    [
      [10, "done"],
      [12, "unknown"],
      [20, "working"],
      [30, "blocked"],
    ] as const
  ).entries()) {
    await insert(base, i + 2, at(second), [
      {
        ...base.observations[0]!,
        observationId: randomUUID(),
        observedAt: at(second).toISOString(),
        status,
      },
    ]);
  }
  return base;
}
const expected = {
  workingMs: 19000,
  waitingMs: 61000,
  idleMs: 0,
  doneMs: 2000,
  noDataMs: 9000,
  finishedTurns: 1,
  attentionEvents: 1,
  sessions: 1,
};
const day = "?date=" + date;
const detail = day + "&detail=true";
async function profile() {
  return db.herdrAgentProfile.create({
    data: { workspaceId, userId, role: "UNSPECIFIED", name: "Agent " + randomUUID().slice(0, 8) },
  });
}
async function project(name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}
async function link(
  base: Base,
  projectId: string,
  agentSessionId = base.observations[0]!.agentSessionId,
) {
  return db.herdrAssociation.create({
    data: { workspaceId, deviceId, userId, streamId: base.streamId, agentSessionId, projectId },
  });
}

it("returns a read-only UTC response without preferences and rejects invalid dates, filters and detail", async () => {
  await db.userPreferences.delete({ where: { userId } });
  const log = vi.spyOn(process.stdout, "write");
  try {
    expect(await read()).toMatchObject({
      period: "day",
      timeZone: "UTC",
      from: today.toString(),
      to: today.toString(),
      complete: true,
      truncated: false,
      days: [{ observed: false, sessions: 0, workingMs: 0 }],
      groups: [],
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("api.request");
  } finally {
    log.mockRestore();
  }
  expect(await db.userPreferences.count({ where: { userId } })).toBe(0);
  for (const query of [
    "date=" + today.add({ days: 1 }).toString(),
    "date=" + today.subtract({ months: 13, days: 1 }).toString(),
    "date=2026-02-29",
    "period=week&detail=true",
    "detail=1",
    "groupBy=agent",
    "period=year",
    "agentType=bad",
    "role=unassigned",
    "projectId=no",
    "deviceId=no",
    "profileId=no",
    "cursor=x",
    "date=" + date + "&date=" + date,
  ]) {
    expect((await request("?" + query)).status, query).toBe(400);
  }
  await read("?date=" + today.subtract({ months: 13 }).toString());
  for (const period of ["week", "month"])
    expect((await read("?period=" + period)).to).toBe(today.toString());
});

it("denies Team owners, members, other accounts, anonymous requests and bearer tokens before saving", async () => {
  await start();
  const other = await createSignedInUser(db, "history-other@example.test");
  const team = await createTeamWorkspace(db, userId, [{ userId: other.userId, role: "MEMBER" }]);
  expect((await request("", team)).status).toBe(404);
  expect((await request("", team, other.cookie)).status).toBe(403);
  const projectId = randomUUID();
  for (const [route, handler] of [
    ["herdr-history", GET],
    ["herdr-monitoring", monitor],
  ] as const) {
    const scoped = (id: string, session?: string, expected?: string) =>
      apiRequest(handler, `/workspaces/${id}/${route}?projectId=${projectId}`, {
        cookie: session,
        params: { id },
        headers: expected ? { "x-expected-user-id": expected } : {},
      });
    expect((await scoped(workspaceId)).status).toBe(401);
    expect((await scoped(workspaceId, cookie, other.userId)).status).toBe(401);
    expect((await scoped(team, cookie)).status).toBe(404);
    for (const role of ["VIEWER", "ADMIN", "MEMBER"] as const) {
      await db.workspaceMember.updateMany({
        where: { workspaceId: team, userId: other.userId },
        data: { role },
      });
      expect((await scoped(team, other.cookie)).status).toBe(403);
    }
  }
  expect((await request("", workspaceId, other.cookie)).status).toBe(404);
  for (const token of ["", "herdr1." + deviceId + "." + "A".repeat(43), "devws_test"]) {
    expect(
      (
        await apiRequest(GET, "/workspaces/" + workspaceId + "/herdr-history", {
          params: { id: workspaceId },
          headers: token ? { authorization: "Bearer " + token } : {},
        })
      ).status,
    ).toBe(401);
  }
  expect(await db.herdrHistoryDay.count()).toBe(0);
});

it("matches saved totals to ordered detail and counts released time separately from UNSPECIFIED", async () => {
  const base = await timeline();
  const p = await profile();
  await db.herdrAgentSession.updateMany({
    where: { deviceId },
    data: { profileId: p.id, releasedAt: at(15) },
  });
  await db.herdrAgentProfile.updateMany({ where: { id: p.id }, data: { archivedAt: new Date() } });
  const result = await read(detail + "&groupBy=role");
  expect(result.totals).toEqual(expected);
  expect(result.days).toEqual([{ date, observed: true, ...expected }]);
  expect(result.groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        key: "UNSPECIFIED",
        totals: expect.objectContaining({ workingMs: 9000, noDataMs: 4000, finishedTurns: 1 }),
      }),
      expect.objectContaining({
        key: "unassigned",
        totals: expect.objectContaining({ workingMs: 10000, noDataMs: 5000, attentionEvents: 1 }),
      }),
    ]),
  );
  expect(result.lanes).toHaveLength(1);
  const lane = result.lanes![0]!;
  expect(lane).toMatchObject({
    agentSessionId: base.observations[0]!.agentSessionId,
    profile: { archived: true, releasedAt: at(15).toISOString() },
    marks: [
      { kind: "finished", time: at(10).toISOString() },
      { kind: "attention", time: at(30).toISOString() },
    ],
  });
  expect(lane.intervals.map((i) => i.state)).toEqual([
    "noData",
    "working",
    "done",
    "noData",
    "working",
    "waiting",
  ]);
  for (const state of ["working", "waiting", "idle", "done", "noData"] as const) {
    expect(
      lane.intervals
        .filter((i) => i.state === state)
        .reduce((sum, i) => sum + Date.parse(i.end) - Date.parse(i.start), 0),
    ).toBe(expected[`${state}Ms`]);
  }
  const left = await read(detail + "&groupBy=profile&role=UNSPECIFIED&profileId=" + p.id);
  expect(left.groups).toMatchObject([{ key: p.id, archived: true }]);
  expect(left.lanes![0]!.intervals.at(-1)!.end).toBe(at(15).toISOString());
  expect(left.lanes![0]!.marks).toHaveLength(1);
  const files = await exportFiles(await apiRequest(personal, "/account/export.zip", { cookie }));
  const parts = JSON.parse(files["herdrHistorySessions.json"]!);
  expect(parts).toHaveLength(2);
  expect(parts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ part: 0, profileName: p.name, finishedTurns: 1 }),
      expect.objectContaining({ part: 1, profileName: null, attentionEvents: 1 }),
    ]),
  );
  const replacement = await profile();
  await db.herdrAgentSession.updateMany({
    where: { deviceId },
    data: { profileId: replacement.id, releasedAt: null },
  });
  expect((await read(detail + "&groupBy=profile")).groups).toMatchObject([
    { key: replacement.id, totals: expected },
  ]);
});

it("applies every filter, reads corrected project links and exports current names without receipts", async () => {
  const base = await timeline();
  const p = await profile();
  await db.herdrAgentSession.updateMany({ where: { deviceId }, data: { profileId: p.id } });
  const projects = day + "&groupBy=project";
  expect((await read(projects)).groups).toMatchObject([{ key: "unassigned" }]);
  const a = await project("First");
  const b = await project("Second");
  await link(base, a.id);
  await link(base, b.id);
  await db.project.updateMany({
    where: { id: a.id },
    data: { archivedAt: new Date(), color: "mint", icon: "orbit" },
  });
  const result = await read(projects + "&detail=true");
  expect(result.totals).toEqual(expected);
  expect(result.groups).toHaveLength(2);
  for (const g of result.groups) expect(g.totals).toEqual(expected);
  expect(result.groups.find((g) => g.key === a.id)?.archived).toBe(true);
  expect(result.lanes![0]?.projects).toHaveLength(2);
  expect(result.groups.find((g) => g.key === a.id)).toMatchObject({
    projectColor: "mint",
    projectIcon: "orbit",
  });
  expect(result.groups.find((g) => g.key === b.id)).toMatchObject({
    projectColor: null,
    projectIcon: null,
  });
  expect(result.lanes![0]?.projects).toEqual(
    expect.arrayContaining([
      { id: a.id, name: a.name, archived: true, color: "mint", icon: "orbit" },
      { id: b.id, name: b.name, archived: false, color: null, icon: null },
    ]),
  );
  const same = await project(a.name);
  await link(base, same.id);
  const scoped = await read(detail + "&groupBy=project&projectId=" + a.id);
  expect(scoped).toMatchObject({
    totals: expected,
    groups: [{ key: a.id, totals: expected }],
    lanes: [{ projects: [{ id: a.id }] }],
  });
  for (const hidden of [b.id, b.name, same.id])
    expect(JSON.stringify(scoped)).not.toContain(hidden);
  await db.project.delete({ where: { id: same.id } });
  const filters = {
    deviceId,
    profileId: p.id,
    projectId: a.id,
    role: "UNSPECIFIED",
    agentType: "codex",
  };
  expect((await read(detail + "&" + new URLSearchParams(filters))).totals).toEqual(expected);
  for (const key of Object.keys(filters)) {
    const value = key === "role" ? "WORKER" : key === "agentType" ? "claude" : randomUUID();
    expect(
      (await read(detail + "&" + new URLSearchParams({ ...filters, [key]: value }))).lanes,
      key,
    ).toEqual([]);
  }
  await db.project.deleteMany({ where: { id: b.id } });
  expect((await read(projects)).groups).toMatchObject([{ key: a.id }]);
  const files = await exportFiles(await apiRequest(personal, "/account/export.zip", { cookie }));
  expect(JSON.parse(files["herdrHistoryDays.json"]!)).toMatchObject([
    { date, timeZone: "UTC", deviceName: "Desk", complete: true },
  ]);
  expect(JSON.parse(files["herdrHistorySessions.json"]!)).toMatchObject([
    {
      profileName: p.name,
      projects: [{ name: a.name, archived: true }],
      workingMs: 19000,
      agentType: "codex",
      date,
    },
  ]);
  expect(JSON.parse(files["herdrHistorySessions.json"]!)[0].projects).toEqual([
    { id: a.id, name: a.name, archived: true },
  ]);
  expect(JSON.stringify(files)).not.toContain(base.observations[0]!.observationId);
  await db.herdrSubmission.deleteMany({ where: { deviceId } });
  const gone = await read(detail);
  expect(gone.totals).toEqual(expected);
  expect(gone.detailAvailable).toBe(false);
  expect(gone).not.toHaveProperty("lanes");
});

it("saves two dates, calculates the newest two and continues pending dates on the next call", async () => {
  for (let i = 0; i < 5; i++) await start(at(i * 86400), [randomUUID()], false);
  const week = day + "&period=week";
  const first = await read(week);
  const pending = monday.add({ days: 2 }).toString();
  expect(first).toMatchObject({
    from: date,
    complete: false,
    incomplete: [{ date: pending, reason: "pending" }],
    totals: { sessions: 4, workingMs: 360000 },
  });
  expect(first.days.map((d) => d.observed)).toEqual([true, true, false, true, true, false, false]);
  expect(await db.herdrHistoryDay.count()).toBe(2);
  const second = await read(week);
  expect(second).toMatchObject({
    complete: true,
    incomplete: [],
    totals: { sessions: 5, workingMs: 450000 },
  });
  expect(await db.herdrHistoryDay.count()).toBe(4);
  const full = await read(day + "&period=month");
  expect(full.totals).toEqual(second.totals);
  expect(full.groups[0]!.days.filter((d) => d.observed)).toEqual(second.days.slice(0, 5));
  expect((await read(day)).totals.workingMs * 5).toBe(full.totals.workingMs);
  expect(await db.herdrHistoryDay.count()).toBe(5);
});

it("skips empty dates and leaves the next date unassigned after release", async () => {
  const base = await start(at(86380));
  await insert(base, 2, at(86401), []);
  const p = await profile();
  await db.herdrAgentSession.updateMany({
    where: { deviceId },
    data: { profileId: p.id, releasedAt: at(86390) },
  });
  await start(at(5 * 86400), [randomUUID()], false);
  const week = await read(day + "&period=week&groupBy=profile");
  expect(week.days.map((d) => d.observed)).toEqual([true, true, false, false, false, true, false]);
  expect(week.groups.find((g) => g.key === p.id)?.days[1]?.observed).toBe(false);
  const next = await read(
    "?date=" + monday.add({ days: 1 }).toString() + "&detail=true&groupBy=profile",
  );
  expect(next.groups).toMatchObject([{ key: "unassigned" }]);
  expect(next.lanes).toMatchObject([{ profile: null }]);
});

it("keeps a durable session across midnight and clips the revoked device at its last instant", async () => {
  const base = await start(at(86380));
  await insert(base, 2, at(86401), []);
  // The update trigger always sets the current time. Use a device with a historical cutoff.
  const revoked = await db.herdrDevice.create({
    data: {
      workspaceId,
      userId,
      name: "Desk",
      credentialDigest: Buffer.alloc(32),
      createdAt: at(0),
      revokedAt: at(86410),
    },
  });
  await db.herdrSubmission.updateMany({ where: { deviceId }, data: { deviceId: revoked.id } });
  deviceId = revoked.id;
  const first = await read(detail);
  const next = await read("?date=" + monday.add({ days: 1 }).toString() + "&detail=true");
  const week = await read(day + "&period=week&groupBy=device");
  expect(first.lanes![0]!.device.revoked).toBe(true);
  expect(first.totals.workingMs).toBe(19000);
  expect(next.totals.workingMs).toBe(10000);
  expect(week.groups).toMatchObject([
    { key: deviceId, label: "Desk", totals: { workingMs: 29000, sessions: 1 } },
  ]);
  expect(week.totals.sessions).toBe(1);
  expect((await read(day + "&period=month")).totals).toEqual(week.totals);
});

it("combines adjacent saved ranges with one local date after a zone change", async () => {
  await start(at(0), [randomUUID()], false);
  await start(at(86400), [randomUUID()], false);
  expect(await historyStore.saveFinishedDays(deviceId, workspaceId, 1)).toBe(1);
  await zone("America/New_York");
  const result = await read(detail);
  expect(result).toMatchObject({
    timeZone: "America/New_York",
    days: [{ date, workingMs: 180000, sessions: 2 }],
  });
  expect(result.lanes).toHaveLength(2);
  expect(await db.herdrHistoryDay.count({ where: { date: new Date(date) } })).toBe(2);
  expect((await read(day)).totals).toEqual(result.totals);
});

it("uses Monday over the year boundary and the full length of a finished month", async () => {
  const jan = today.with({ month: 1, day: 1 });
  const week = await read("?period=week&date=" + jan.toString());
  expect(week.from).toBe(jan.subtract({ days: jan.dayOfWeek - 1 }).toString());
  expect(week.days[0]!.date).toBe(week.from);
  const recent = Array.from({ length: 12 }, (_, i) =>
    today.subtract({ months: i + 1 }).with({ day: 1 }),
  );
  for (const length of [28, 29, 31]) {
    const anchor = recent.find((d) => d.daysInMonth === length);
    if (!anchor) continue;
    const result = await read("?period=month&date=" + anchor.toString());
    expect(result.days).toHaveLength(length);
    expect(result.to).toBe(anchor.with({ day: length }).toString());
  }
});

it.each([
  [3, 23],
  [10, 25],
])("uses Sofia month %i with a %i-hour date", async (m, hours) => {
  await zone("Europe/Sofia");
  let end = today.with({ month: m, day: 31 });
  if (Temporal.PlainDate.compare(end, today) >= 0) end = end.subtract({ years: 1 });
  const sunday = end.subtract({ days: end.dayOfWeek % 7 }).toString();
  const { start: midnight, end: next } = dayBounds(sunday, "Europe/Sofia");
  await start(new Date(+midnight + 1000), [randomUUID()], false);
  await start(new Date(+next - 20000), [randomUUID()], false);
  const result = await read("?date=" + sunday + "&detail=true");
  expect(result.totals).toMatchObject({ workingMs: 109000, sessions: 2 });
  const saved = await db.herdrHistoryDay.findFirstOrThrow({ where: { deviceId } });
  expect(+saved.endAt - +saved.startAt).toBe(hours! * 3600000);
});

it("reports a saved oversized day without detail or invented zero coverage", async () => {
  await db.herdrHistoryDay.create({
    data: {
      workspaceId,
      deviceId,
      date: at(0),
      timeZone: "UTC",
      startAt: at(0),
      endAt: at(86400),
      complete: false,
    },
  });
  const result = await read(detail);
  expect(result).toMatchObject({
    complete: false,
    incomplete: [{ date, reason: "tooLarge" }],
    detailAvailable: false,
    days: [{ observed: false }],
  });
  expect(result).not.toHaveProperty("lanes");
});

it("does not queue a second save ahead of an assignment and reads pending evidence while the writer runs", async () => {
  const base = await start();
  const p = await profile();
  let first: Promise<number> | undefined;
  await db.$transaction(async (blocker) => {
    await blocker.$executeRaw`LOCK TABLE "HerdrHistorySession" IN SHARE MODE`;
    first = historyStore.saveFinishedDays(deviceId, workspaceId);
    await vi.waitFor(async () => {
      const [row] = await blocker.$queryRaw<[{ waiting: boolean }]>`
        SELECT EXISTS (
          SELECT FROM pg_locks WHERE relation='"HerdrHistorySession"'::regclass
            AND mode='RowExclusiveLock' AND NOT granted
        ) AS waiting`;
      expect(row.waiting).toBe(true);
    });
    // This lock permits assignments but blocks the device lock of a save.
    await blocker.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${deviceId}::uuid FOR SHARE`;
    expect(await historyStore.saveFinishedDays(deviceId, workspaceId)).toBe(0);
    const response = await apiRequest(
      assign,
      "/workspaces/" + workspaceId + "/herdr-profiles/assignments",
      {
        cookie,
        params: { id: workspaceId },
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({
          action: "assign",
          deviceId,
          agentSessionId: base.observations[0]!.agentSessionId,
          firstStreamId: base.streamId,
          assignmentRevision: 0,
          profileId: p.id,
        }),
      },
    );
    expect(response.status).toBe(200);
    expect((await read(detail)).lanes).toMatchObject([{ profile: { id: p.id } }]);
    expect(await blocker.herdrHistoryDay.count()).toBe(0);
  });
  expect(await first).toBe(1);
  expect((await read(day)).totals.workingMs).toBe(90000);
});

it("includes a device enrolled with its first baseline during the first save", async () => {
  const originalSave = historyStore.saveFinishedDays;
  const save = vi
    .spyOn(historyStore, "saveFinishedDays")
    .mockImplementationOnce(async (...args) => {
      deviceId = (await device("Laptop")).id;
      const base = herdrBaseline([randomUUID()], at(0).toISOString());
      await insert(base, 0, at(0), base.observations);
      return originalSave(...args);
    });
  try {
    expect(await read(day)).toMatchObject({
      complete: true,
      days: [{ observed: true }],
      totals: { sessions: 1 },
    });
  } finally {
    save.mockRestore();
  }
});

it("limits device work, includes a filtered device beyond the limit and counts legacy streams separately", async () => {
  await db.herdrDevice.createMany({
    data: Array.from({ length: 20 }, () => ({
      workspaceId,
      userId,
      credentialDigest: Buffer.alloc(32),
    })),
  });
  deviceId = (await db.herdrDevice.findFirstOrThrow({ orderBy: { id: "desc" } })).id;
  const agent = randomUUID();
  const first = await start(at(0), [agent], false);
  // The legacy link guard checks the current clock. Restore the receipt clock before replay.
  const freshAt = new Date();
  await db.herdrDevice.update({
    where: { id: deviceId },
    data: { freshAt, lastReceiptAt: freshAt },
  });
  const { id: projectId } = await project("Linked");
  await link(first, projectId);
  await db.herdrDevice.update({
    where: { id: deviceId },
    data: { freshAt: at(1), lastReceiptAt: at(1) },
  });
  await start(at(100), [agent], false);
  expect(await read(day)).toMatchObject({
    complete: false,
    truncated: true,
    totals: { sessions: 0 },
  });
  expect(await db.herdrHistoryDay.count()).toBe(0);
  const foreign = await db.project.create({
    data: {
      workspaceId: await createTeamWorkspace(db, userId),
      name: "Elsewhere",
      creationKey: randomUUID(),
    },
  });
  for (const id of [foreign.id, randomUUID()]) {
    expect(await read(detail + "&projectId=" + id)).toMatchObject({
      complete: true,
      truncated: false,
      totals: { sessions: 0 },
      groups: [],
      lanes: [],
    });
  }
  expect(await read(detail + "&projectId=" + projectId)).toMatchObject({
    complete: true,
    truncated: false,
    totals: { sessions: 1 },
    lanes: [{ streamId: first.streamId }],
  });
  expect(await read(day + "&deviceId=" + deviceId)).toMatchObject({
    complete: true,
    truncated: false,
    totals: { sessions: 2 },
  });
});

it("keeps the longest 60 complete lanes and limits groups independently of totals", async () => {
  const ids: string[] = Array.from({ length: 60 }, () => randomUUID());
  await start(at(0), [randomUUID()], false);
  const base = await start(at(20), ids);
  for (const [i, id] of ids.slice(0, 51).entries())
    await link(base, (await project("Many " + i)).id, id);
  const result = await read(detail + "&groupBy=project");
  expect(result.groups).toHaveLength(50);
  expect(result.truncated).toBe(true);
  expect(result.totals.sessions).toBe(61);
  expect(result.lanes).toHaveLength(60);
  expect(result.lanes!.every((l) => ids.includes(l.agentSessionId))).toBe(true);
  expect((await read(day + "&groupBy=project")).truncated).toBe(true);
  expect((await read(detail)).truncated).toBe(true);
});

it("keeps whole lanes at the shared 3000 interval limit", async () => {
  const base = await start(
    at(0),
    Array.from({ length: 50 }, () => randomUUID()),
    false,
  );
  for (let i = 2; i <= 62; i++) {
    await insert(
      base,
      i,
      at(i),
      base.observations.map((o) => ({
        ...o,
        observationId: randomUUID(),
        observedAt: at(i).toISOString(),
        status: i % 2 ? "working" : "idle",
      })),
    );
  }
  const result = await read(detail);
  expect(result.truncated).toBe(true);
  expect(result.lanes!.length).toBeGreaterThan(0);
  const size = result.lanes![0]!.intervals.length;
  expect(result.lanes!.every((l) => l.intervals.length === size)).toBe(true);
  expect(result.lanes).toHaveLength(Math.floor(3000 / size));
  expect(result.totals.sessions).toBe(50);
});

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Actual Rows": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
};

async function measure(query: string, saved = false) {
  const queries = vi.spyOn(Client.prototype, "query");
  const started = performance.now();
  let result: HerdrHistory;
  try {
    result = await read(query);
    const elapsed = performance.now() - started;
    const statements = queries.mock.calls
      .map((args) => args[0] as unknown as QueryConfig)
      .filter(
        (q) =>
          q.text?.includes('"HerdrSubmission"') || q.text?.startsWith("SET LOCAL enable_seqscan"),
      );
    const explain = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
    await explain.connect();
    try {
      const indexes = new Set<string>();
      await explain.query("BEGIN");
      for (const q of statements) {
        if (q.text.startsWith("SET LOCAL")) {
          await explain.query(q.text);
          continue;
        }
        const { rows } = await explain.query(
          "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + q.text,
          q.values,
        );
        const nodes: PlanNode[] = [rows[0]["QUERY PLAN"][0].Plan];
        for (const node of nodes) {
          nodes.push(...(node.Plans ?? []));
          if (node["Relation Name"] === "HerdrSubmission")
            expect(node["Node Type"]).not.toBe("Seq Scan");
          const index = node["Index Name"];
          if (!index || !/^HerdrSubmission_\w+_idx$/.test(index)) continue;
          indexes.add(index);
          // An empty device can use the device index alone. Neither device should
          // need to read and discard receipts from before the saved period.
          if (saved && !node["Index Cond"]?.includes('"receivedAt" >='))
            expect(node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0), index).toBe(0);
        }
      }
      expect(indexes.size).toBeGreaterThan(0);
      console.info("History measurement", result.period, Math.round(elapsed), [...indexes]);
    } finally {
      await explain.query("ROLLBACK");
      await explain.end();
    }
  } finally {
    queries.mockRestore();
  }
  return result;
}

async function seedReceipts(time: Date, count: number) {
  const base = await start(time);
  for (let n = 2; n < count; n += 250) {
    const last = Math.min(n + 249, count - 1);
    expect(
      await db.$executeRaw`
      INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
        sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline")
      SELECT ${workspaceId}::uuid,${deviceId}::uuid,gen_random_uuid(),${base.streamId}::uuid,
        n,'heartbeat',set_config('herdr_test.received_at',
          (${time}::timestamptz+n*interval '1 second')::text,true)::timestamptz,
        ${Buffer.alloc(32)},'[]',false FROM generate_series(${n}::int,${last}::int) n`,
    ).toBe(last - n + 1);
  }
}

it(
  "reads 5760 receipts today without scanning an oversized earlier day",
  { timeout: 60000 },
  async () => {
    // Keep the entire fixture on one local date at any UTC hour.
    const now = new Date();
    const offset = 12 - now.getUTCHours();
    const timezone = (offset < 0 ? "-" : "+") + String(Math.abs(offset)).padStart(2, "0") + ":00";
    await zone(timezone);
    const recent = new Date(+now - 6 * 3600000);
    const old = new Date(+recent - 86400000);
    for (const [time, count] of [
      [old, 20001],
      [recent, 5760],
    ] as const) {
      await seedReceipts(time, count);
      if (time === old) {
        await db.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('herdr-history:' || (${deviceId}::uuid)::text, 0))`;
          expect(
            (await read("?date=" + today.subtract({ days: 1 }).toString())).incomplete,
          ).toMatchObject([{ reason: "tooLarge" }]);
        });
        expect(await historyStore.saveFinishedDays(deviceId, workspaceId)).toBe(1);
      }
    }
    await db.$executeRaw`ANALYZE "HerdrSubmission"`;
    const result = await measure("");
    expect(result.complete).toBe(true);
    expect(result.totals).toMatchObject({ sessions: 1, workingMs: 5848000 });
    expect(result).not.toHaveProperty("lanes");
    expect(await db.herdrHistoryDay.count()).toBe(1);
  },
);

it("reads 30 saved dates across two devices with 12 sessions per device per date and exports every page", async () => {
  let first = month;
  while (first.daysInMonth !== 30) first = first.subtract({ months: 1 });
  const dates = Array.from({ length: 30 }, (_, i) => new Date(first.add({ days: i }).toString()));
  const agents = Array.from({ length: 12 }, () => randomUUID());
  for (const id of [deviceId, (await device("Second")).id]) {
    const days = dates.map((startAt) => ({
      workspaceId,
      deviceId: id,
      date: startAt,
      startAt,
      endAt: new Date(+startAt + 86400000),
      timeZone: "UTC",
    }));
    await db.herdrHistoryDay.createMany({ data: days });
    await db.herdrHistorySession.createMany({
      data: days.flatMap(({ startAt, endAt }) =>
        agents.map((agentSessionId) => ({
          workspaceId,
          deviceId: id,
          startAt,
          endAt,
          agentSessionId,
          agentType: "codex",
          durable: true,
          part: 0,
          working: 1000,
          blocked: 1000,
          idle: 1000,
          done: 1000,
          noData: 1000,
          observations: 5,
          finishedTurns: 1,
          attentionEvents: 1,
          firstAt: startAt,
          lastAt: new Date(+startAt + 5000),
        })),
      ),
    });
  }
  // Populate the planner statistics without adding receipts to the saved month.
  await seedReceipts(new Date(first.subtract({ days: 2 }).toString()), 5760);
  await db.$executeRaw`ANALYZE "HerdrSubmission"`;
  const saved = await measure("?date=" + first.toString(), true);
  expect(saved.totals.sessions).toBe(24);
  const result = await measure("?period=month&date=" + first.toString(), true);
  expect(result.days).toHaveLength(30);
  expect(result.days.every((d) => d.sessions === 24 && d.workingMs === 24000)).toBe(true);
  expect(result.totals).toEqual({
    sessions: 24,
    workingMs: 720000,
    waitingMs: 720000,
    idleMs: 720000,
    doneMs: 720000,
    noDataMs: 720000,
    finishedTurns: 720,
    attentionEvents: 720,
  });
  const files = await exportFiles(await apiRequest(personal, "/account/export.zip", { cookie }));
  expect(JSON.parse(files["herdrHistoryDays.json"]!)).toHaveLength(60);
  expect(JSON.parse(files["herdrHistorySessions.json"]!)).toHaveLength(720);
});
