import { randomUUID } from "node:crypto";
import { ErrorResponse, TimerSnapshot, type UpdateTimerInput } from "@devws/contracts";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { PATCH as patchEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as postEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as getTimer, PATCH as patchTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb, poolConfig } from "@/lib/db";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const headers = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function personalOwner(email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  return { userId, cookie, workspaceId };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;
type TimerAccess = { workspaceId: string; cookie?: string };
type Interval = { startsAt: Date; endsAt: Date };

function makeProject(owner: Owner, name = "Synthetic timer project") {
  return db.project.create({
    data: { workspaceId: owner.workspaceId, creationKey: randomUUID(), name },
  });
}

function timerRequest(access: TimerAccess, options: Parameters<typeof apiRequest>[2] = {}) {
  return apiRequest(
    options.method === "PATCH" ? patchTimer : getTimer,
    `/workspaces/${access.workspaceId}/timer`,
    { cookie: access.cookie, params: { id: access.workspaceId }, headers, ...options },
  );
}

function updateTimer(access: TimerAccess, body: UpdateTimerInput) {
  return timerRequest(access, { method: "PATCH", body: JSON.stringify(body) });
}

function startTimer(access: TimerAccess, projectId: string, revision = 0) {
  return updateTimer(access, { action: "start", revision, projectId, requestKey: randomUUID() });
}

function changeTimer(access: TimerAccess, action: "pause" | "resume" | "stop", revision: number) {
  return updateTimer(access, { action, revision, requestKey: randomUUID() });
}

function archive(owner: Owner, project: { id: string; revision: number }) {
  return apiRequest(patchProject, `/workspaces/${owner.workspaceId}/projects/${project.id}`, {
    method: "PATCH",
    cookie: owner.cookie,
    params: { id: owner.workspaceId, projectId: project.id },
    headers,
    body: JSON.stringify({ archive: true, revision: project.revision }),
  });
}

function entryRequest(owner: Owner, projectId: string, interval: Interval, entryId?: string) {
  const path = `/workspaces/${owner.workspaceId}/projects/${projectId}/time-entries`;
  const instants = {
    startsAt: wholeSecond(interval.startsAt),
    endsAt: wholeSecond(interval.endsAt),
  };
  return apiRequest(entryId ? patchEntry : postEntry, entryId ? `${path}/${entryId}` : path, {
    method: entryId ? "PATCH" : "POST",
    cookie: owner.cookie,
    params: { id: owner.workspaceId, projectId, ...(entryId ? { entryId } : {}) },
    headers,
    body: JSON.stringify({
      ...instants,
      ...(entryId ? { revision: 0 } : { creationKey: randomUUID() }),
    }),
  });
}

function wholeSecond(instant: Date) {
  return instant.toISOString().replace(".000Z", "Z");
}

function offset(instant: string | Date, seconds: number) {
  return new Date(Math.floor(new Date(instant).getTime() / 1000) * 1000 + seconds * 1000);
}

function elapsed({ startsAt, endsAt }: Interval) {
  return (endsAt.getTime() - startsAt.getTime()) / 1000;
}

async function expectTimer(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  return TimerSnapshot.parse((await response.json()).data);
}

async function expectError(response: Response, status: number, code: string, detail?: string) {
  const { error } = ErrorResponse.parse(await response.json());
  expect(response.status, JSON.stringify(error)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(response.headers.get("x-request-id"));
  if (detail) expect(error.details).toEqual([{ path: [], code: detail }]);
}

function expectConflict(response: Response, detail: string) {
  return expectError(response, 409, "CONFLICT", detail);
}

async function oneWinner(responses: Response[]) {
  const winner = responses.find(({ status }) => status === 200);
  const loser = responses.find(({ status }) => status !== 200);
  expect(winner).toBeDefined();
  expect(loser).toBeDefined();
  await expectConflict(loser!, "timer_stale");
  return expectTimer(winner!);
}

function runningSince(owner: Owner, instant: Date) {
  return db.projectTimer.update({
    where: { workspaceId: owner.workspaceId },
    data: { runningSince: instant, lastTransitionAt: instant },
  });
}

describe("timer requests", () => {
  it("requires the actual Personal workspace owner and validates the write input", async () => {
    const owner = await personalOwner();
    const otherOwner = await personalOwner("other-timer-owner@example.com");
    const foreign = await makeProject(otherOwner);
    const teamId = await createTeamWorkspace(db, owner.userId);
    const payload = {
      action: "start",
      projectId: foreign.id,
      requestKey: randomUUID(),
      revision: 0,
    } as const;
    await expectError(
      await timerRequest({ workspaceId: owner.workspaceId }),
      401,
      "UNAUTHENTICATED",
    );
    await expectError(
      await timerRequest({ workspaceId: "bad" }, { method: "PATCH", body: "{" }),
      401,
      "UNAUTHENTICATED",
    );
    await expectError(
      await timerRequest({ ...owner, workspaceId: otherOwner.workspaceId }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await updateTimer({ ...owner, workspaceId: otherOwner.workspaceId }, payload),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    expect((await timerRequest({ ...owner, workspaceId: teamId })).status).toBe(200);
    await expectError(
      await updateTimer({ ...owner, workspaceId: teamId }, payload),
      404,
      "NOT_FOUND",
    );

    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: otherOwner.userId, role: "OWNER" },
    });
    const member = { workspaceId: owner.workspaceId, cookie: otherOwner.cookie };
    await expectError(await timerRequest(member), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await updateTimer(member, payload), 404, "WORKSPACE_NOT_FOUND");

    await expectError(await updateTimer(owner, payload), 404, "NOT_FOUND");
    await expectError(
      await timerRequest(owner, {
        method: "PATCH",
        body: JSON.stringify(payload),
        headers: { ...headers, origin: "https://foreign.example.com" },
      }),
      403,
      "FORBIDDEN",
    );
    for (const body of [
      "{",
      new Uint8Array([0xff]),
      JSON.stringify({ ...payload, action: "pause" }),
      JSON.stringify({ ...payload, revision: -1 }),
      JSON.stringify({ ...payload, recordedSeconds: 60 }),
    ]) {
      await expectError(
        await timerRequest(owner, { method: "PATCH", body }),
        400,
        "VALIDATION_ERROR",
      );
    }
    await expectError(
      await timerRequest(owner, { method: "PATCH", body: JSON.stringify(payload).padStart(4097) }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
    expect(await db.projectTimer.count()).toBe(0);
    expect(await db.projectTimerRequest.count()).toBe(0);
  });

  it("replays a successful request after an intervening transition and rejects changed or stale requests", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const starting = {
      action: "start",
      projectId: project.id,
      revision: 0,
      requestKey: randomUUID(),
    } as const;
    const running = await expectTimer(await updateTimer(owner, starting));
    expect(running).toMatchObject({ state: "running", revision: 1, projectId: project.id });
    const paused = await expectTimer(await changeTimer(owner, "pause", 1));
    expect(paused).toMatchObject({ state: "paused", revision: 2 });
    expect(await expectTimer(await updateTimer(owner, starting))).toMatchObject({
      state: "paused",
      revision: 2,
      recordedSeconds: paused.recordedSeconds,
    });
    for (const input of [
      { ...starting, revision: 2 },
      { ...starting, projectId: randomUUID() },
      { action: "stop" as const, revision: 0, requestKey: starting.requestKey },
    ]) {
      await expectConflict(await updateTimer(owner, input), "timer_request_key");
    }
    await expectConflict(await changeTimer(owner, "stop", 1), "timer_stale");
    expect(await db.projectTimerRequest.count()).toBe(2);
    expect(await db.timeEntry.count()).toBe(0);
  });

  it("rejects illegal transitions and stops an empty paused timer without saving an entry", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    expect(await expectTimer(await timerRequest(owner))).toMatchObject({
      state: "idle",
      revision: 0,
      projectId: null,
      projectName: null,
      projectColor: null,
      projectIcon: null,
      runningSince: null,
      recordedSeconds: 0,
    });
    for (const action of ["pause", "resume", "stop"] as const) {
      await expectConflict(await changeTimer(owner, action, 0), "timer_state");
    }
    const running = await expectTimer(await startTimer(owner, project.id));
    await expectConflict(await startTimer(owner, project.id, 1), "timer_state");
    await expectConflict(await changeTimer(owner, "resume", 1), "timer_state");

    // This is the saved state of a timer paused in its start second.
    await db.projectTimer.update({
      where: { workspaceId: owner.workspaceId },
      data: { runningSince: null, lastTransitionAt: offset(running.serverNow, -5), revision: 2 },
    });
    await expectConflict(await changeTimer(owner, "pause", 2), "timer_state");
    expect(await expectTimer(await changeTimer(owner, "stop", 2))).toMatchObject({
      state: "idle",
      revision: 3,
    });
    expect(await db.timeEntry.count()).toBe(0);
    expect(await db.projectTimerSegment.count()).toBe(0);
    expect(
      (await db.projectTimer.findUniqueOrThrow({ where: { workspaceId: owner.workspaceId } }))
        .revision,
    ).toBe(3);
    expect(await expectTimer(await startTimer(owner, project.id, 3))).toMatchObject({
      state: "running",
      revision: 4,
    });
  });

  it("reserves the final revision for a stop", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    await expectTimer(await startTimer(owner, project.id));
    const revision = 2_147_483_646;
    await db.projectTimer.update({ where: { workspaceId: owner.workspaceId }, data: { revision } });
    await expectConflict(await changeTimer(owner, "pause", revision), "timer_revision_limit");
    expect(await expectTimer(await changeTimer(owner, "stop", revision))).toMatchObject({
      state: "idle",
      revision: revision + 1,
    });
    await expectConflict(await startTimer(owner, project.id, revision + 1), "timer_revision_limit");
  });

  it("stops a newly started timer without saving a zero-duration entry", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const startResponse = await startTimer(owner, project.id);
    const stopResponse = await changeTimer(owner, "stop", 1);
    const running = await expectTimer(startResponse);
    const stopped = await expectTimer(stopResponse);
    expect(running).toMatchObject({ state: "running", revision: 1 });
    expect(stopped).toMatchObject({ state: "idle", revision: 2 });
    const entries = await db.timeEntry.findMany({ where: { projectId: project.id } });
    expect(entries.length).toBeLessThanOrEqual(1);
    for (const entry of entries) {
      expect(wholeSecond(entry.startsAt)).toBe(running.runningSince);
      expect(elapsed(entry)).toBeGreaterThan(0);
      expect(entry.endsAt.getTime()).toBeLessThanOrEqual(offset(stopped.serverNow, 0).getTime());
    }
  });
});

describe("timer intervals", () => {
  it("reserves work across projects, permits a paused gap, and saves each work interval on stop", async () => {
    const owner = await personalOwner();
    const [tracked, manual] = await Promise.all([
      makeProject(owner),
      makeProject(owner, "Manual project"),
    ]);
    const running = await expectTimer(await startTimer(owner, tracked.id));
    expect(running).toMatchObject({
      state: "running",
      projectId: tracked.id,
      projectName: tracked.name,
      projectColor: null,
      projectIcon: null,
      recordedSeconds: 0,
    });
    expect(running.runningSince).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    await db.project.update({ where: { id: tracked.id }, data: { color: "mint", icon: "orbit" } });
    expect(await expectTimer(await timerRequest(owner))).toMatchObject({
      projectColor: "mint",
      projectIcon: "orbit",
    });
    const firstStart = offset(running.serverNow, -180);
    await runningSince(owner, firstStart);

    const prior = { startsAt: offset(firstStart, -15), endsAt: firstStart };
    const open = { startsAt: firstStart, endsAt: offset(firstStart, 15) };
    const before = await entryRequest(owner, manual.id, prior);
    expect(before.status).toBe(201);
    const {
      data: { id: priorId },
    } = await before.json();
    await expectConflict(await entryRequest(owner, manual.id, open), "timer_overlap");
    await expectConflict(await entryRequest(owner, manual.id, open, priorId), "timer_overlap");

    const paused = await expectTimer(await changeTimer(owner, "pause", 1));
    const closed = await db.projectTimerSegment.findFirstOrThrow({
      where: { workspaceId: owner.workspaceId },
    });
    expect(closed.startsAt).toEqual(firstStart);
    expect(paused).toMatchObject({
      state: "paused",
      revision: 2,
      runningSince: null,
      recordedSeconds: elapsed(closed),
    });
    expect(elapsed(closed)).toBeGreaterThan(0);
    expect(closed.endsAt.getUTCMilliseconds()).toBe(0);
    await expectConflict(await entryRequest(owner, manual.id, open), "timer_overlap");
    await expectConflict(await entryRequest(owner, manual.id, open, priorId), "timer_overlap");
    await expectConflict(await archive(owner, tracked), "timer_unfinished");

    // Move the closed boundary back to leave a deterministic paused gap without a wait.
    const firstEnd = offset(closed.endsAt, -90);
    await db.projectTimerSegment.updateMany({
      where: { workspaceId: owner.workspaceId },
      data: { endsAt: firstEnd },
    });
    await db.projectTimer.update({
      where: { workspaceId: owner.workspaceId },
      data: { lastTransitionAt: firstEnd },
    });
    const gap = { startsAt: firstEnd, endsAt: offset(firstEnd, 15) };
    expect((await entryRequest(owner, manual.id, gap)).status).toBe(201);
    const resumed = await expectTimer(await changeTimer(owner, "resume", 2));
    expect(resumed).toMatchObject({
      state: "running",
      revision: 3,
      recordedSeconds: elapsed({ startsAt: firstStart, endsAt: firstEnd }),
    });
    const secondStart = offset(resumed.serverNow, -25);
    expect(secondStart.getTime()).toBeGreaterThan(gap.endsAt.getTime());
    await runningSince(owner, secondStart);
    expect(await expectTimer(await changeTimer(owner, "stop", 3))).toMatchObject({
      state: "idle",
      revision: 4,
    });

    const entries = await db.timeEntry.findMany({
      where: { projectId: tracked.id },
      orderBy: { startsAt: "asc" },
    });
    expect(entries).toHaveLength(2);
    const session = await db.completedTimerSession.findFirstOrThrow({
      where: { projectId: tracked.id },
    });
    expect(entries.map((entry) => entry.completedSessionId)).toEqual([session.id, session.id]);
    expect(
      await db.timeEntry.count({
        where: { projectId: manual.id, completedSessionId: { not: null } },
      }),
    ).toBe(0);
    expect(entries[0]).toMatchObject({ startsAt: firstStart, endsAt: firstEnd });
    expect(entries[1]).toMatchObject({ startsAt: secondStart });
    expect(elapsed(entries[1]!)).toBeGreaterThan(0);
    expect(entries[1]!.endsAt.getUTCMilliseconds()).toBe(0);
    expect(await db.projectTimerSegment.count()).toBe(0);
    await expectConflict(await entryRequest(owner, manual.id, open), "overlap");
    await expectConflict(await entryRequest(owner, manual.id, open, priorId), "overlap");
    expect(await db.timeEntry.findUniqueOrThrow({ where: { id: priorId } })).toMatchObject({
      ...prior,
      revision: 0,
    });
    expect((await archive(owner, tracked)).status).toBe(200);
    await expectConflict(await startTimer(owner, tracked.id, 4), "timer_project_archived");
  });

  it("rejects a future completed interval at start or resume and a reversed clock at stop", async () => {
    const owner = await personalOwner();
    const [tracked, manual] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const sample = await expectTimer(await timerRequest(owner));
    const future = {
      startsAt: offset(sample.serverNow, 120),
      endsAt: offset(sample.serverNow, 180),
    };
    const addFuture = () =>
      db.timeEntry.create({
        data: {
          ...future,
          workspaceId: owner.workspaceId,
          projectId: manual.id,
          creationKey: randomUUID(),
        },
      });
    const existing = await addFuture();
    await expectConflict(await startTimer(owner, tracked.id), "overlap");
    await db.timeEntry.delete({ where: { id: existing.id } });
    await expectTimer(await startTimer(owner, tracked.id));
    await expectTimer(await changeTimer(owner, "pause", 1));
    await addFuture();
    await expectConflict(await changeTimer(owner, "resume", 2), "overlap");
    await db.projectTimer.update({
      where: { workspaceId: owner.workspaceId },
      data: { lastTransitionAt: future.startsAt },
    });
    await expectConflict(await changeTimer(owner, "stop", 2), "timer_clock");
    expect(await db.projectTimerRequest.count()).toBe(2);
    expect(await expectTimer(await timerRequest(owner))).toMatchObject({
      state: "paused",
      revision: 2,
    });
  });
});

async function lockTransaction() {
  const connection = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await connection.connect();
  try {
    const { rows } = await connection.query<{ database: string; pid: number }>(
      "SELECT current_database() AS database, pg_backend_pid() AS pid",
    );
    assertConnectedToTestDatabase(rows[0]!.database);
    await connection.query("BEGIN");
    return { connection, pid: rows[0]!.pid };
  } catch (error) {
    await connection.end();
    throw error;
  }
}

async function blockedBy(blocker: number): Promise<number> {
  let blocked: number | undefined;
  await expect
    .poll(
      async () => {
        const [row] = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))`;
        blocked = row?.pid;
        return blocked;
      },
      { interval: 25, timeout: 5_000 },
    )
    .toEqual(expect.any(Number));
  return blocked!;
}

function legacyArchive(
  connection: Client,
  owner: Owner,
  project: { id: string; revision: number },
) {
  return connection.query(
    `UPDATE "Project" SET "archivedAt" = now(), "updatedAt" = now(), "revision" = "revision" + 1
     WHERE "workspaceId" = $1 AND id = $2 AND "revision" = $3 AND "archivedAt" IS NULL`,
    [owner.workspaceId, project.id, project.revision],
  );
}

describe("timer write ordering", () => {
  it("keeps legacy manual writes from overlapping a running timer", async () => {
    const owner = await personalOwner();
    const [tracked, manual] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const running = await expectTimer(await startTimer(owner, tracked.id));
    const startsAt = offset(running.serverNow, -60);
    const endsAt = offset(startsAt, 20);
    await runningSince(owner, startsAt);
    const prior = await db.timeEntry.create({
      data: {
        workspaceId: owner.workspaceId,
        projectId: manual.id,
        creationKey: randomUUID(),
        startsAt: offset(startsAt, -20),
        endsAt: startsAt,
      },
    });
    const constraint = { code: "23514", constraint: "TimeEntry_project_timer_overlap" };
    const writes = [
      (connection: Client) =>
        connection.query(
          `INSERT INTO "TimeEntry" (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [randomUUID(), owner.workspaceId, manual.id, randomUUID(), startsAt, endsAt],
        ),
      (connection: Client) =>
        connection.query('UPDATE "TimeEntry" SET "startsAt" = $1, "endsAt" = $2 WHERE id = $3', [
          startsAt,
          endsAt,
          prior.id,
        ]),
    ];
    for (const write of writes) {
      const { connection } = await lockTransaction();
      try {
        await connection.query('SELECT id FROM "Workspace" WHERE id = $1 FOR NO KEY UPDATE', [
          owner.workspaceId,
        ]);
        await connection.query('SELECT id FROM "Project" WHERE id = $1 FOR SHARE', [manual.id]);
        await expect(write(connection)).rejects.toMatchObject(constraint);
      } finally {
        await connection.end();
      }
    }
    expect(await db.timeEntry.findMany()).toEqual([prior]);
  });

  it("allows one simultaneous start and one simultaneous transition", async () => {
    const owner = await personalOwner();
    const [first, second] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const running = await oneWinner(
      await Promise.all([startTimer(owner, first.id), startTimer(owner, second.id)]),
    );
    expect(running).toMatchObject({ state: "running", revision: 1 });
    const next = await oneWinner(
      await Promise.all([changeTimer(owner, "pause", 1), changeTimer(owner, "stop", 1)]),
    );
    expect(next.revision).toBe(2);
    expect(await db.projectTimerRequest.count()).toBe(2);
  });

  it("allows only one of a simultaneous resume and stop from a paused timer", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const running = await expectTimer(await startTimer(owner, project.id));
    await runningSince(owner, offset(running.serverNow, -60));
    const paused = await expectTimer(await changeTimer(owner, "pause", 1));
    expect(paused).toMatchObject({ state: "paused", revision: 2 });

    const winner = await oneWinner(
      await Promise.all([changeTimer(owner, "resume", 2), changeTimer(owner, "stop", 2)]),
    );
    expect(winner.revision).toBe(3);
    expect(await expectTimer(await timerRequest(owner))).toMatchObject({
      state: winner.state,
      revision: 3,
      recordedSeconds: winner.recordedSeconds,
    });
    expect(await db.projectTimerRequest.count()).toBe(3);
    const winnerResumed = winner.state === "running";
    expect(await db.projectTimerSegment.count()).toBe(winnerResumed ? 1 : 0);
    expect(await db.timeEntry.count()).toBe(winnerResumed ? 0 : 1);
  });

  it("rejects a timer start if an old build archives the project first", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const legacy = await lockTransaction();
    let writing: Promise<Response> | undefined;
    try {
      expect((await legacyArchive(legacy.connection, owner, project)).rowCount).toBe(1);
      writing = startTimer(owner, project.id);
      await blockedBy(legacy.pid);
      await legacy.connection.query("COMMIT");
      await expectConflict(await writing, "timer_project_archived");
      expect(await db.projectTimerRequest.count()).toBe(0);
    } finally {
      await legacy.connection.end();
      await writing;
    }
  });

  it("rejects an old build archive that starts before the timer commits", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const gate = await lockTransaction();
    const legacy = await lockTransaction();
    let writing: Promise<Response> | undefined;
    let archiving: Promise<unknown> | undefined;
    try {
      // The timer holds the project row lock while it waits to insert its state.
      await gate.connection.query('LOCK TABLE "ProjectTimer" IN SHARE MODE');
      writing = startTimer(owner, project.id);
      const writer = await blockedBy(gate.pid);
      archiving = legacyArchive(legacy.connection, owner, project).catch((error: unknown) => error);
      expect(await blockedBy(writer)).toBe(legacy.pid);
      await gate.connection.query("COMMIT");
      expect(await expectTimer(await writing)).toMatchObject({ state: "running", revision: 1 });
      expect(await archiving).toMatchObject({
        code: "23514",
        constraint: "Project_unfinished_timer",
      });
      expect(
        (await db.project.findUniqueOrThrow({ where: { id: project.id } })).archivedAt,
      ).toBeNull();
    } finally {
      await gate.connection.end();
      await legacy.connection.end();
      await Promise.allSettled([writing, archiving]);
    }
  });

  it("rolls back cleared timer state, saved entries, and the request when a stop insert fails", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const running = await expectTimer(await startTimer(owner, project.id));
    const firstStart = offset(running.serverNow, -150);
    const secondStart = offset(running.serverNow, -50);
    await runningSince(owner, secondStart);
    const firstWork = {
      workspaceId: owner.workspaceId,
      projectId: project.id,
      startsAt: firstStart,
      endsAt: offset(firstStart, 25),
    };
    await db.projectTimerSegment.create({ data: firstWork });
    const stop = { action: "stop", revision: 1, requestKey: randomUUID() } as const;

    await db.$executeRaw`CREATE FUNCTION timer_test_reject_second_entry() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM "TimeEntry" WHERE "workspaceId" = NEW."workspaceId") THEN
          RAISE EXCEPTION 'synthetic stop failure';
        END IF;
        RETURN NEW;
      END;
    $$`;
    try {
      await db.$executeRaw`CREATE TRIGGER timer_test_reject_second_entry BEFORE INSERT ON "TimeEntry"
        FOR EACH ROW EXECUTE FUNCTION timer_test_reject_second_entry()`;
      await expectError(await updateTimer(owner, stop), 500, "INTERNAL_ERROR");
      expect(await db.timeEntry.count()).toBe(0);
      expect(await db.completedTimerSession.count()).toBe(0);
      expect(await db.projectTimerSegment.findMany()).toEqual([firstWork]);
      expect(await db.projectTimerRequest.count()).toBe(1);
      expect(await expectTimer(await timerRequest(owner))).toMatchObject({
        state: "running",
        revision: 1,
        runningSince: wholeSecond(secondStart),
        recordedSeconds: 25,
      });
    } finally {
      await db.$executeRaw`DROP TRIGGER IF EXISTS timer_test_reject_second_entry ON "TimeEntry"`;
      await db.$executeRaw`DROP FUNCTION timer_test_reject_second_entry()`;
    }

    expect(await expectTimer(await updateTimer(owner, stop))).toMatchObject({
      state: "idle",
      revision: 2,
    });
    expect(await db.timeEntry.count()).toBe(2);
    expect(await db.projectTimerRequest.count()).toBe(2);
  });
});
