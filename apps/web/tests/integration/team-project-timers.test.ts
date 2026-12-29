import { randomUUID } from "node:crypto";
import { TeamTimerSnapshot, type TeamOverviewItem, type UpdateTimerInput } from "@devws/contracts";
import { Client, type QueryConfig, type QueryResult } from "pg";
import * as logger from "@/lib/logger";
import { GET as getTeam } from "@/app/api/v1/workspaces/[id]/route";
import { GET as roster } from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as online } from "@/app/api/v1/workspaces/[id]/presence/online/route";
import { GET as getOverview } from "@/app/api/v1/workspaces/[id]/team-overview/route";
import { encodeCursor } from "@/lib/api/cursor";
import { GET as presence } from "@/app/api/v1/workspaces/[id]/presence/route";
import { GET as listTasks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import {
  GET as getSession,
  PATCH as editSession,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/route";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as leaveTeam } from "@/app/api/v1/workspaces/[id]/members/self/route";
import {
  DELETE as removeMember,
  PATCH as transferOwnership,
} from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as getSessions } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/route";
import { GET as getRates } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/rates/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as getEntries } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as getSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { GET as getTimer, PATCH as patchTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { PATCH as setSharing } from "@/app/api/v1/workspaces/[id]/work-status/route";
import { GET as getShared } from "@/app/api/v1/workspaces/[id]/work-status/shared/route";
import { getDb } from "@/lib/db";
import * as teamPresence from "@/modules/workspaces/presence";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const headers = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

function projectIn(workspaceId: string, name = "Synthetic project") {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

function taskIn(workspaceId: string, projectId: string) {
  return db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "Synthetic assignment",
      creationKey: randomUUID(),
      type: "FEATURE",
    },
  });
}

async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com", "Team owner");
  const member = await createSignedInUser(db, "member@example.com", "Team member");
  const second = await createSignedInUser(db, "second@example.com", "Second member");
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
    { userId: second.userId, role: "MEMBER" },
  ]);
  const project = await projectIn(team);
  return { owner, member, second, team, project };
}

function timer(id: string, cookie: string, body?: UpdateTimerInput) {
  return apiRequest(body ? patchTimer : getTimer, `/workspaces/${id}/timer`, {
    params: { id },
    cookie,
    ...(body ? { method: "PATCH", headers, body: JSON.stringify(body) } : {}),
  });
}

function start(projectId: string, revision = 0): Extract<UpdateTimerInput, { action: "start" }> {
  return { action: "start", revision, projectId, requestKey: randomUUID() };
}

function change(action: "pause" | "resume" | "stop", revision: number): UpdateTimerInput {
  return { action, revision, requestKey: randomUUID() };
}

async function snapshot(response: Response) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return TeamTimerSnapshot.parse(body.data);
}

async function conflict(response: Response, detail: string) {
  expect(response.status).toBe(409);
  expect((await response.json()).error.details).toEqual([{ path: [], code: detail }]);
}

function archive(id: string, projectId: string, cookie: string, revision = 0) {
  return apiRequest(patchProject, `/workspaces/${id}/projects/${projectId}`, {
    params: { id, projectId },
    cookie,
    method: "PATCH",
    headers,
    body: JSON.stringify({ archive: true, revision }),
  });
}

async function backdateRunning(workspaceId: string, userId: string, instant?: Date) {
  const since = instant ?? new Date(Math.floor(Date.now() / 1000) * 1000 - 20_000);
  await db.teamProjectTimer.update({
    where: { workspaceId_userId: { workspaceId, userId } },
    data: { runningSince: since, lastTransitionAt: since },
  });
  return since;
}

async function preference(
  id: string,
  userId: string,
  cookie: string,
  shareWorkStatus: boolean,
  shareWorkProject?: boolean,
) {
  const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: id, userId } },
  });
  const result = await apiRequest(setSharing, `/workspaces/${id}/work-status`, {
    params: { id },
    cookie,
    method: "PATCH",
    headers,
    body: JSON.stringify({ membershipVersion, shareWorkStatus, shareWorkProject }),
  });
  expect(result.status).toBe(200);
}

function shared(id: string, cookie: string) {
  return apiRequest(getShared, `/workspaces/${id}/work-status/shared`, { params: { id }, cookie });
}

function detail(id: string, projectId: string, sessionId: string, cookie: string) {
  return apiRequest(
    getSession,
    `/workspaces/${id}/projects/${projectId}/completed-timer-sessions/${sessionId}`,
    { params: { id, projectId, sessionId }, cookie },
  );
}

describe("Team project timers", () => {
  it("samples only the caller's work at a fixed clock across pauses, resume and stop", async () => {
    const { team, member, second, project } = await fixture();
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    const run = client.query;
    let now = "2025-01-02T03:00:00Z";
    vi.spyOn(client, "query").mockImplementation(function (
      this: Client,
      config,
      ...rest: unknown[]
    ) {
      if (config.text?.includes('AS "serverNow"') || config.text?.includes('AS "instant"')) {
        config = {
          ...config,
          text: config.text.replace("clock_timestamp()", `timestamptz '${now}'`),
        };
      }
      return Reflect.apply(run, this, [config, ...rest]);
    });
    const check = async (
      state: string,
      runningSince: string | null,
      recordedSeconds: number,
      input?: UpdateTimerInput,
    ) => {
      expect(await snapshot(await timer(team, member.cookie, input))).toMatchObject({
        state,
        serverNow: new Date(now).toISOString(),
        runningSince,
        recordedSeconds,
      });
    };
    await check("idle", null, 0);
    await check("running", now, 0, start(project.id));
    await snapshot(await timer(team, second.cookie, start(project.id)));
    now = "2025-01-02T03:00:07Z";
    await snapshot(await timer(team, second.cookie, change("pause", 1)));
    now = "2025-01-02T03:00:12Z";
    await check("paused", null, 12, change("pause", 1));
    now = "2025-01-02T03:01:00Z";
    await check("paused", null, 12);
    const resumed = now;
    await check("running", resumed, 12, change("resume", 2));
    now = "2025-01-02T03:01:08Z";
    await check("running", resumed, 12);
    await check("idle", null, 0, change("stop", 3));
    const session = await db.completedTimerSession.findFirstOrThrow({
      where: { workspaceId: team },
    });
    const response = await detail(team, project.id, session.id, member.cookie);
    expect((await response.json()).data).toMatchObject({ workedSeconds: 20, pausedSeconds: 48 });
    await check("running", now, 0, { ...start(project.id, 4), description: "Instant" });
    await check("idle", null, 0, change("stop", 5));
    expect(await db.completedTimerSession.count()).toBe(1);
    expect(await db.timeEntry.count()).toBe(2);
  });

  it("keeps timer samples out of Team overview, roster, presence polls, shared status and request logs", async () => {
    const { team, owner, member, project } = await fixture();
    const logs: string[] = [];
    vi.spyOn(logger, "getLogger").mockReturnValue(
      logger.createLogger({
        write(line) {
          logs.push(line);
        },
      }),
    );
    await preference(team, member.userId, member.cookie, true, true);
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
      data: {
        shareOnlinePresence: true,
        onlineUntil: new Date(Date.now() + 30000),
        shareLastActive: true,
        lastActiveHour: new Date("2024-06-07T08:00:00Z"),
      },
    });
    const task = await taskIn(team, project.id);
    const description = "Private work sample";
    const tasks = async () =>
      (
        await (
          await apiRequest(listTasks, `/workspaces/${team}/projects/${project.id}/tasks`, {
            params: { id: team, projectId: project.id },
            cookie: owner.cookie,
          })
        ).json()
      ).data;
    const before = await tasks();
    expect(JSON.stringify(before)).toContain(task.id);
    const invalid = await timer(team, member.cookie, {
      ...start(project.id),
      description: description + "\n",
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain(description);
    await snapshot(
      await timer(team, member.cookie, { ...start(project.id), taskId: task.id, description }),
    );
    expect(await snapshot(await timer(team, member.cookie))).toMatchObject({
      task: { id: task.id, title: task.title },
      description,
    });
    expect(await snapshot(await timer(team, owner.cookie))).toMatchObject({
      task: null,
      description: null,
    });
    expect(await tasks()).toEqual(before);
    expect(await db.outboxEvent.count()).toBe(0);
    const fields = new RegExp(
      `lastActiveHour|2024-06-07|serverNow|runningSince|recordedSeconds|${task.id}|${task.title}|${description}`,
    );
    for (const [handler, path] of [
      [getTeam, ""],
      [roster, "/members"],
      [presence, "/presence"],
      [online, "/presence/online"],
      [getOverview, "/team-overview"],
      [getShared, "/work-status/shared"],
    ] as const) {
      const response = await apiRequest(handler, `/workspaces/${team}${path}`, {
        params: { id: team },
        cookie: owner.cookie,
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      if (handler === online || handler === getShared) expect(body).toContain(member.userId);
      expect(body).not.toMatch(fields);
      expect(JSON.stringify([...response.headers])).not.toMatch(fields);
    }
    expect(logs.join("")).toContain("/timer");
    expect(logs.join("")).not.toContain("/team-overview");
    expect(logs.join("")).not.toMatch(fields);
  });

  it("runs independent timers in the same project and saves overlapping intervals once", async () => {
    const { owner, member, second, team, project } = await fixture();
    const starting = start(project.id);
    const started = await Promise.all(
      [member, second].map(async ({ cookie }) => snapshot(await timer(team, cookie, starting))),
    );
    for (const result of started) {
      expect(result).toEqual({
        task: null,
        description: null,
        revision: 1,
        state: "running",
        projectId: project.id,
        projectName: project.name,
        projectColor: null,
        projectIcon: null,
        recordedSeconds: 0,
        serverNow: expect.any(String),
        runningSince: expect.any(String),
      });
    }
    expect(await snapshot(await timer(team, owner.cookie))).toMatchObject({
      state: "idle",
      revision: 0,
    });
    await conflict(await timer(team, owner.cookie, change("stop", 1)), "timer_stale");
    await conflict(await timer(team, member.cookie, start(project.id, 1)), "timer_state");
    const since = await backdateRunning(team, member.userId);
    await backdateRunning(team, second.userId, since);

    const pause = change("pause", 1);
    expect(await snapshot(await timer(team, member.cookie, pause))).toMatchObject({
      state: "paused",
      revision: 2,
    });
    expect(await snapshot(await timer(team, member.cookie, starting))).toMatchObject({
      state: "paused",
      revision: 2,
    });
    await conflict(
      await timer(team, member.cookie, { ...pause, requestKey: starting.requestKey }),
      "timer_request_key",
    );
    expect(await snapshot(await timer(team, second.cookie))).toMatchObject({
      state: "running",
      revision: 1,
    });
    const resume = change("resume", 2);
    expect(await snapshot(await timer(team, member.cookie, resume))).toMatchObject({
      state: "running",
      revision: 3,
    });
    expect(await snapshot(await timer(team, member.cookie, resume))).toMatchObject({
      state: "running",
      revision: 3,
    });
    await conflict(await timer(team, member.cookie, change("stop", 2)), "timer_stale");
    expect(
      (
        await timer(team, member.cookie, {
          action: "stop",
          revision: 3,
          requestKey: randomUUID(),
          billable: true,
        })
      ).status,
    ).toBe(403);

    const stop = change("stop", 3);
    await Promise.all([
      timer(team, member.cookie, stop),
      timer(team, member.cookie, stop),
      timer(team, second.cookie, change("stop", 1)),
    ]).then(async (responses) => {
      for (const response of responses)
        expect(await snapshot(response)).toMatchObject({ state: "idle" });
    });
    const entries = await db.timeEntry.findMany({ where: { workspaceId: team } });
    expect(
      entries.filter((entry) => entry.timerUserId === member.userId && +entry.startsAt === +since),
    ).toHaveLength(1);
    expect(
      entries.filter((entry) => entry.timerUserId === second.userId && +entry.startsAt === +since),
    ).toHaveLength(1);
    expect(entries.every((entry) => entry.billable === false)).toBe(true);
    expect(await db.completedTimerSession.count({ where: { workspaceId: team } })).toBe(2);

    const sessions = await db.completedTimerSession.findMany({
      where: { workspaceId: team },
      include: { startRequest: true },
    });
    for (const entry of entries) {
      expect(
        sessions.find((s) => s.id === entry.completedSessionId)?.startRequest.timerUserId,
      ).toBe(entry.timerUserId);
    }
    const sessionId = sessions.find((s) => s.startRequest.timerUserId === member.userId)!.id;
    const read = (cookie: string) => detail(team, project.id, sessionId, cookie);
    expect((await read(second.cookie)).status).toBe(404);
    const mine = (await (await read(member.cookie)).json()).data;
    expect(mine.linked).toBe(true);
    expect(mine.canEditDetails).toBe(true);
    expect(Object.keys(mine).sort()).toEqual([
      "canEditDetails",
      "description",
      "id",
      "intervals",
      "linked",
      "pausedSeconds",
      "pauses",
      "project",
      "revision",
      "startedAt",
      "stoppedAt",
      "task",
      "workedSeconds",
    ]);
    for (const interval of mine.intervals)
      expect(Object.keys(interval).sort()).toEqual(["durationSeconds", "endsAt", "startsAt"]);
    const owned = (await (await read(owner.cookie)).json()).data;
    expect(owned.canEditDetails).toBe(false);
    expect(owned.intervals[0]).toMatchObject({
      entryId: entries.find((e) => e.completedSessionId === sessionId && +e.startsAt === +since)!
        .id,
      billable: false,
      amounts: [],
      hasMissingRate: false,
    });
    expect(JSON.stringify([mine, owned])).not.toContain(member.userId);

    const paths = [
      { handler: getEntries, path: `/projects/${project.id}/time-entries` },
      { handler: getSessions, path: `/projects/${project.id}/completed-timer-sessions` },
      { handler: getRates, path: `/projects/${project.id}/rates` },
    ];
    for (const { handler, path } of paths) {
      const read = (cookie: string) =>
        apiRequest(handler, `/workspaces/${team}${path}`, {
          params: { id: team, projectId: project.id },
          cookie,
        });
      expect((await read(member.cookie)).status).toBe(handler === getSessions ? 200 : 403);
      expect((await read(owner.cookie)).status).toBe(200);
    }
    const summary = (cookie: string) =>
      apiRequest(getSummary, `/workspaces/${team}/time-summary?date=2026-12-13`, {
        params: { id: team },
        cookie,
      });
    expect((await summary(member.cookie)).status).toBe(403);
    expect((await summary(owner.cookie)).status).toBe(200);
  });

  it("replays an accepted billable stop after ownership changes and forbids a new billable stop", async () => {
    const { owner, member, team, project } = await fixture();
    await snapshot(
      await timer(team, owner.cookie, { ...start(project.id), description: "Former owner" }),
    );
    await backdateRunning(team, owner.userId);
    const stop = { action: "stop", revision: 1, requestKey: randomUUID(), billable: true } as const;
    expect(await snapshot(await timer(team, owner.cookie, stop))).toMatchObject({
      state: "idle",
      revision: 2,
    });

    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
    });
    await snapshot(
      await timer(team, member.cookie, { ...start(project.id), description: "Private transfer" }),
    );
    await backdateRunning(team, member.userId);
    const transfer = await apiRequest(transferOwnership, `/workspaces/${team}/members`, {
      params: { id: team },
      cookie: owner.cookie,
      method: "PATCH",
      headers,
      body: JSON.stringify({ userId: member.userId, membershipVersion }),
    });
    expect(transfer.status).toBe(200);
    expect(await transfer.text()).not.toContain("Private transfer");
    expect(await snapshot(await timer(team, owner.cookie, stop))).toMatchObject({
      state: "idle",
      revision: 2,
    });
    expect(await db.timeEntry.findMany({ where: { workspaceId: team } })).toMatchObject([
      { timerUserId: owner.userId, billable: true },
    ]);
    const old = await db.completedTimerSession.findFirstOrThrow({ where: { workspaceId: team } });
    const own = (await (await detail(team, project.id, old.id, owner.cookie)).json()).data;
    expect(own.canEditDetails).toBe(true);
    expect(JSON.stringify(own)).not.toMatch(/entryId|billable|amount|rate|invoice/i);
    const newOwner = (await (await detail(team, project.id, old.id, member.cookie)).json()).data;
    expect(newOwner.description).toBe("Former owner");
    expect(newOwner.intervals[0]).toMatchObject({
      billable: true,
      hasMissingRate: true,
      amounts: [],
    });
    expect(await snapshot(await timer(team, member.cookie))).toMatchObject({
      state: "running",
      description: "Private transfer",
      revision: 1,
    });
    await snapshot(
      await timer(team, member.cookie, {
        action: "stop",
        revision: 1,
        requestKey: randomUUID(),
        billable: true,
      }),
    );
    const saved = await db.timeEntry.findFirstOrThrow({
      where: { workspaceId: team, timerUserId: member.userId },
    });
    expect(saved.completedSessionId).toBeTruthy();
    const recorded = await detail(team, project.id, saved.completedSessionId!, member.cookie);
    expect((await recorded.json()).data).toMatchObject({
      canEditDetails: true,
      intervals: [{ entryId: saved.id }],
    });
    expect((await detail(team, project.id, saved.completedSessionId!, owner.cookie)).status).toBe(
      404,
    );
    await snapshot(await timer(team, owner.cookie, start(project.id, 2)));
    expect(
      (await timer(team, owner.cookie, { ...stop, revision: 3, requestKey: randomUUID() })).status,
    ).toBe(403);
  });

  it("includes each concurrent entry and its earnings on each side of a week boundary", async () => {
    const { owner, member, second, team, project } = await fixture();
    await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone: "UTC" } });
    const startsAt = new Date("2025-01-05T23:30:00Z");
    const endsAt = new Date("2025-01-06T00:30:00Z");
    await db.$transaction(async (transaction) => {
      const entries = await transaction.timeEntry.createManyAndReturn({
        data: [member, second].map(({ userId }) => ({
          workspaceId: team,
          projectId: project.id,
          timerUserId: userId,
          creationKey: randomUUID(),
          startsAt,
          endsAt,
          billable: true,
        })),
        select: { id: true },
      });
      await transaction.timeEntryPriceSegment.createMany({
        data: entries.map(({ id }) => ({
          workspaceId: team,
          entryId: id,
          startsAt,
          endsAt,
          rateAmount: 64,
          currency: "EUR",
          rateRevision: 1,
        })),
      });
    });

    for (const date of ["2025-01-05", "2025-01-06"]) {
      const response = await apiRequest(
        getSummary,
        `/workspaces/${team}/time-summary?date=${date}`,
        {
          params: { id: team },
          cookie: owner.cookie,
        },
      );
      expect(response.status).toBe(200);
      const totals = (await response.json()).data;
      const earnings = { billableSeconds: 3600, amounts: [{ currency: "EUR", amount: "64.00" }] };
      expect(totals.week).toMatchObject({ durationSeconds: 3600, earnings });
      expect(totals.selectedDay).toMatchObject({ durationSeconds: 3600, earnings });
      expect(
        totals.selectedDay.entries.items.map(
          (entry: { contributionSeconds: number }) => entry.contributionSeconds,
        ),
      ).toEqual([1800, 1800]);
    }
  });

  it("enforces Team and project scope and keeps Personal timers out of shared status", async () => {
    const { owner, member, second, team, project } = await fixture();
    const foreign = await createTeamWorkspace(db, second.userId);
    const foreignProject = await projectIn(foreign, "Foreign project");
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: member.userId, type: "PERSONAL" },
    });
    const personalProject = await projectIn(personal.id, "Personal project");
    expect((await timer(foreign, member.cookie)).status).toBe(404);
    expect((await timer(team, member.cookie, start(foreignProject.id))).status).toBe(404);
    expect((await timer(team, member.cookie, start(personalProject.id))).status).toBe(404);
    expect((await timer(personal.id, owner.cookie)).status).toBe(404);
    expect((await timer(personal.id, member.cookie, start(personalProject.id))).status).toBe(200);
    await preference(team, member.userId, member.cookie, true, true);
    expect((await shared(personal.id, member.cookie)).status).toBe(404);
    expect((await shared(foreign, member.cookie)).status).toBe(404);
    expect(await (await shared(team, owner.cookie)).json()).toEqual({ data: [] });

    await preference(team, member.userId, member.cookie, false);
    await snapshot(await timer(team, member.cookie, start(project.id)));
    expect(await (await shared(team, second.cookie)).json()).toEqual({ data: [] });
    await preference(team, member.userId, member.cookie, true);
    const report = await shared(team, second.cookie);
    expect(report.headers.get("cache-control")).toBe("no-store");
    const identity = { userId: member.userId, name: "Team member" };
    expect(await report.json()).toEqual({
      data: [{ ...identity, state: "Working", project: null }],
    });
    await preference(team, member.userId, member.cookie, true, true);
    expect(await (await shared(team, second.cookie)).json()).toEqual({
      data: [
        {
          ...identity,
          state: "Working",
          project: { id: project.id, name: project.name, color: null, icon: null },
        },
      ],
    });
    await db.project.update({ where: { id: project.id }, data: { color: "mint", icon: "orbit" } });
    const visible = {
      ...identity,
      project: { id: project.id, color: "mint", icon: "orbit", name: project.name },
    };
    expect(await (await shared(team, second.cookie)).json()).toEqual({
      data: [{ ...visible, state: "Working" }],
    });
    expect(await (await shared(foreign, second.cookie)).json()).toEqual({ data: [] });
    await snapshot(await timer(team, member.cookie, change("pause", 1)));
    expect(await (await shared(team, owner.cookie)).json()).toEqual({
      data: [{ ...visible, state: "Paused" }],
    });
    await preference(team, member.userId, member.cookie, false);
    expect(await (await shared(team, owner.cookie)).json()).toEqual({ data: [] });
    await preference(team, member.userId, member.cookie, true);
    expect(await (await shared(team, second.cookie)).json()).toEqual({
      data: [{ ...identity, state: "Paused", project: null }],
    });
    await snapshot(await timer(team, member.cookie, change("stop", 2)));
    expect(await (await shared(team, owner.cookie)).json()).toEqual({ data: [] });
    expect((await (await timer(personal.id, member.cookie)).json()).data).toMatchObject({
      state: "running",
      projectId: personalProject.id,
    });
  });

  it("omits an unfinished timer if its project is archived", async () => {
    const { owner, member, team, project } = await fixture();
    await preference(team, member.userId, member.cookie, true, true);
    expect((await archive(team, project.id, owner.cookie)).status).toBe(200);
    // The timer API refuses archived projects. Seed a stale row to test the read filter.
    await db.teamProjectTimer.create({
      data: {
        workspaceId: team,
        userId: member.userId,
        projectId: project.id,
        revision: 1,
        lastTransitionAt: new Date("2025-01-01T00:00:00Z"),
      },
    });
    expect(await (await shared(team, owner.cookie)).json()).toEqual({ data: [] });
    expect((await overview(team, owner.cookie)).data).toContainEqual(
      expect.objectContaining({ userId: member.userId, workStatus: null, project: null }),
    );
  });

  it("closes a departing member's timer, retains completed work, and rejects new and retried requests", async () => {
    const { owner, member, second, team, project } = await fixture();
    const task = await taskIn(team, project.id);
    await db.project.update({ where: { id: project.id }, data: { color: "mint", icon: "orbit" } });
    const starting = { ...start(project.id), taskId: task.id, description: "Last changes" };
    await snapshot(await timer(team, member.cookie, starting));
    await backdateRunning(team, member.userId);
    await preference(team, member.userId, member.cookie, true, true);
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
    });
    const remove = (version: string | null) =>
      apiRequest(removeMember, `/workspaces/${team}/members`, {
        params: { id: team },
        cookie: owner.cookie,
        method: "DELETE",
        headers,
        body: JSON.stringify({ userId: member.userId, membershipVersion: version }),
      });

    expect((await remove(randomUUID())).status).toBe(409);
    expect(await snapshot(await timer(team, member.cookie))).toMatchObject({
      state: "running",
      projectColor: "mint",
      projectIcon: "orbit",
    });
    const [removed, pause] = await Promise.all([
      remove(membershipVersion),
      timer(team, member.cookie, change("pause", 1)),
    ]);
    expect(removed.status).toBe(200);
    expect([200, 404]).toContain(pause.status);
    expect((await timer(team, member.cookie)).status).toBe(404);
    expect((await timer(team, member.cookie, starting)).status).toBe(404);
    expect((await timer(team, member.cookie, change("stop", 1))).status).toBe(404);
    expect((await shared(team, member.cookie)).status).toBe(404);
    expect(await (await shared(team, second.cookie)).json()).toEqual({ data: [] });
    expect(await db.timeEntry.findMany({ where: { workspaceId: team } })).toMatchObject([
      { timerUserId: member.userId, billable: false },
    ]);
    expect(await db.completedTimerSession.count({ where: { workspaceId: team } })).toBe(1);

    const saved = await db.completedTimerSession.findFirstOrThrow({
      where: { workspaceId: team },
      include: { entries: true },
    });
    expect(saved).toMatchObject({ taskId: task.id, description: "Last changes" });
    expect(
      (
        await apiRequest(
          editSession,
          `/workspaces/${team}/projects/${project.id}/completed-timer-sessions/${saved.id}`,
          {
            cookie: member.cookie,
            headers,
            params: { id: team, projectId: project.id, sessionId: saved.id },
            method: "PATCH",
            body: JSON.stringify({ revision: 0, description: null }),
          },
        )
      ).status,
    ).toBe(404);
    expect(saved.entries).toMatchObject([{ timerUserId: member.userId }]);
    expect((await detail(team, project.id, saved.id, member.cookie)).status).toBe(404);
    expect((await detail(team, project.id, saved.id, owner.cookie)).status).toBe(200);
    const rejoined = await db.workspaceMember.create({
      data: { workspaceId: team, userId: member.userId, role: "MEMBER" },
    });
    expect(rejoined).toMatchObject({ shareWorkStatus: false, shareWorkProject: false });
    const idle = await snapshot(await timer(team, member.cookie));
    expect(idle).toMatchObject({ state: "idle", projectId: null, task: null, description: null });
    expect(await snapshot(await timer(team, member.cookie, starting))).toMatchObject({
      state: "idle",
      revision: idle.revision,
    });
    await conflict(await timer(team, member.cookie, start(project.id)), "timer_stale");
    await snapshot(await timer(team, member.cookie, start(project.id, idle.revision)));
    expect(await (await shared(team, second.cookie)).json()).toEqual({ data: [] });
    const leave = await apiRequest(leaveTeam, `/workspaces/${team}/members/self`, {
      params: { id: team },
      cookie: member.cookie,
      method: "DELETE",
      headers,
      body: JSON.stringify({ membershipVersion: rejoined.membershipVersion }),
    });
    expect(leave.status).toBe(200);
    expect((await archive(team, project.id, owner.cookie)).status).toBe(200);
    expect(
      await db.completedTimerSession.count({ where: { workspaceId: team, projectId: project.id } }),
    ).toBeGreaterThanOrEqual(1);
  });

  it("serializes starts and archives", async () => {
    const { owner, member, team, project } = await fixture();
    const [started, archived] = await Promise.all([
      timer(team, member.cookie, start(project.id)),
      archive(team, project.id, owner.cookie),
    ]);
    if (archived.status === 200) {
      await conflict(started, "timer_project_archived");
      expect(await snapshot(await timer(team, member.cookie))).toMatchObject({ state: "idle" });
      return;
    }
    await conflict(archived, "timer_unfinished");
    await snapshot(started);
  });

  it("protects a project with an unfinished timer for any member", async () => {
    const { owner, member, second, team, project } = await fixture();
    await snapshot(await timer(team, member.cookie, start(project.id)));
    await snapshot(await timer(team, second.cookie, start(project.id)));
    await snapshot(await timer(team, member.cookie, change("stop", 1)));
    await snapshot(await timer(team, second.cookie, change("pause", 1)));
    await conflict(await archive(team, project.id, owner.cookie), "timer_unfinished");
    await snapshot(await timer(team, second.cookie, change("stop", 2)));
    expect((await archive(team, project.id, owner.cookie)).status).toBe(200);
    await conflict(
      await timer(team, member.cookie, start(project.id, 2)),
      "timer_project_archived",
    );
  });
});

function readOverview(id: string, cookie: string, query = "") {
  return apiRequest(getOverview, `/workspaces/${id}/team-overview${query}`, {
    params: { id },
    cookie,
  });
}

async function overview(id: string, cookie: string, query = "") {
  const response = await readOverview(id, cookie, query);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  return (await response.json()) as {
    data: TeamOverviewItem[];
    pagination: { nextCursor: string | null };
  };
}

const hidden = { online: null, lastActive: null, workStatus: null, project: null };
const shareAll = { shareOnlinePresence: true, shareWorkStatus: true, shareWorkProject: true };

describe("Team member overview", () => {
  it("gives every role the same directory and applies each sharing switch even to the caller", async () => {
    const owner = await createSignedInUser(db, "owner@example.com", "Owner");
    const admin = await createSignedInUser(db, "admin@example.com", "Admin");
    const member = await createSignedInUser(db, "member@example.com", "Member");
    const viewer = await createSignedInUser(db, "viewer@example.com", "Viewer");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: admin.userId, role: "ADMIN" },
      { userId: member.userId, role: "MEMBER" },
      { userId: viewer.userId, role: "VIEWER" },
    ]);
    const project = await projectIn(team);
    await db.project.update({ where: { id: project.id }, data: { color: "mint", icon: "orbit" } });
    const onlineUntil = new Date(Date.now() + 300_000);
    const since = new Date("2025-01-02T03:00:00Z");
    for (const person of [admin, member, owner, viewer]) {
      await db.teamProjectTimer.create({
        data: {
          workspaceId: team,
          projectId: project.id,
          userId: person.userId,
          revision: 1,
          lastTransitionAt: since,
          runningSince: person === viewer ? null : since,
        },
      });
    }
    const where = (userId: string) => ({ workspaceId_userId: { workspaceId: team, userId } });
    await db.workspaceMember.update({
      where: where(admin.userId),
      data: { shareOnlinePresence: true, onlineUntil },
    });
    await db.workspaceMember.update({
      where: where(member.userId),
      data: { shareWorkStatus: true },
    });
    await db.workspaceMember.update({
      where: where(viewer.userId),
      data: { ...shareAll, onlineUntil },
    });
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: where(owner.userId),
    });
    const projectOnly = await apiRequest(setSharing, `/workspaces/${team}/work-status`, {
      method: "PATCH",
      cookie: owner.cookie,
      params: { id: team },
      headers,
      body: JSON.stringify({ membershipVersion, shareWorkStatus: false, shareWorkProject: true }),
    });
    expect(projectOnly.status).toBe(400);
    for (const caller of [admin, member, owner, viewer]) {
      const result = await overview(team, caller.cookie);
      expect(result).toEqual({
        data: [
          {
            ...hidden,
            userId: admin.userId,
            name: "Admin",
            role: "ADMIN",
            isYou: caller === admin,
            online: true,
          },
          {
            ...hidden,
            userId: member.userId,
            name: "Member",
            role: "MEMBER",
            isYou: caller === member,
            workStatus: "Working",
          },
          {
            ...hidden,
            userId: owner.userId,
            name: "Owner",
            role: "OWNER",
            isYou: caller === owner,
          },
          {
            userId: viewer.userId,
            name: "Viewer",
            role: "VIEWER",
            isYou: caller === viewer,
            online: true,
            lastActive: null,
            workStatus: "Paused",
            project: { id: project.id, color: "mint", icon: "orbit", name: project.name },
          },
        ],
        pagination: { nextCursor: null },
      });
      const present = await apiRequest(online, `/workspaces/${team}/presence/online`, {
        params: { id: team },
        cookie: caller.cookie,
      });
      expect((await present.json()).data).toEqual(
        result.data.filter((row) => row.online).map(({ userId, name }) => ({ userId, name })),
      );
      expect((await (await shared(team, caller.cookie)).json()).data).toEqual(
        result.data
          .filter((row) => row.workStatus)
          .map(({ userId, name, workStatus, project }) => ({
            userId,
            name,
            state: workStatus,
            project,
          })),
      );
    }
  });

  it("returns identical bytes for private and expired activity and isolates another Team", async () => {
    const { owner, team, member } = await fixture();
    const other = await createTeamWorkspace(db, member.userId);
    const project = await projectIn(other);
    await snapshot(await timer(other, member.cookie, start(project.id)));
    await db.workspaceMember.updateMany({
      where: { workspaceId: other },
      data: { ...shareAll, onlineUntil: new Date(Date.now() + 300_000) },
    });
    expect((await overview(other, member.cookie)).data[0]).toMatchObject({
      online: true,
      workStatus: "Working",
      project: { id: project.id },
    });
    const expiresAt = new Date(Date.now() + 5 * 86_400_000);
    const where = { userId: member.userId };
    await db.session.updateMany({ where, data: { expiresAt } });
    const bytes = async () =>
      Promise.all(
        [owner, member].map(async (caller) => {
          const response = await readOverview(team, caller.cookie);
          expect(response.status).toBe(200);
          expect(response.headers.has("set-cookie")).toBe(false);
          return response.text();
        }),
      );
    const before = await bytes();
    expect(JSON.parse(before[0]!).data).toContainEqual(
      expect.objectContaining({ userId: member.userId, ...hidden }),
    );
    await db.$executeRaw`
      UPDATE "WorkspaceMember" SET "shareLastActive" = true, "shareOnlinePresence" = true, "shareWorkStatus" = true,
        "shareWorkProject" = true, "onlineUntil" = statement_timestamp() - INTERVAL '1 millisecond'
      WHERE "workspaceId" = ${team}::uuid AND "userId" = ${member.userId}::uuid
    `;
    expect(await bytes()).toEqual(before);
    expect(await db.session.count({ where: { ...where, expiresAt } })).toBeGreaterThan(0);
    const personal = await db.workspace.findFirstOrThrow({
      where: { type: "PERSONAL", ownerId: owner.userId },
    });
    for (const id of [personal.id, other]) {
      const denied = await readOverview(id, owner.cookie);
      expect(denied.status).toBe(404);
      expect((await denied.json()).error.code).toBe("WORKSPACE_NOT_FOUND");
    }
  });

  it("pages by name and user ID with the roster cursor and rejects forged or departed members", async () => {
    const { owner, member, second, team } = await fixture();
    await db.user.updateMany({
      where: { id: { in: [member.userId, second.userId] } },
      data: { name: "Equal" },
    });
    const [first, next] = [member.userId, second.userId].sort() as [string, string];
    const page = await overview(team, owner.cookie, "?limit=1");
    expect(page.data.map((row) => row.userId)).toEqual([first]);
    expect(page.pagination.nextCursor).toBe(encodeCursor(first));
    await db.workspaceMember.updateMany({
      where: { workspaceId: team, userId: next },
      data: { shareOnlinePresence: true, onlineUntil: new Date(Date.now() + 300_000) },
    });
    const rest = await overview(team, owner.cookie, `?cursor=${page.pagination.nextCursor}`);
    expect(rest.data.map((row) => [row.userId, row.online])).toEqual([
      [next, true],
      [owner.userId, null],
    ]);
    expect(rest.pagination.nextCursor).toBeNull();
    expect(
      (await overview(team, owner.cookie, `?cursor=${encodeCursor(owner.userId)}`)).data,
    ).toEqual([]);
    await db.workspaceMember.deleteMany({ where: { workspaceId: team, userId: first } });
    for (const cursor of ["forged", encodeCursor(randomUUID()), page.pagination.nextCursor]) {
      const response = await readOverview(team, owner.cookie, `?cursor=${cursor}`);
      expect(response.status).toBe(400);
      expect((await response.json()).error.details).toEqual([
        { path: ["cursor"], code: "invalid_cursor" },
      ]);
    }
    for (const limit of [0, 101])
      expect((await readOverview(team, owner.cookie, `?limit=${limit}`)).status).toBe(400);
  });

  it("uses one membership and timer snapshot if the Owner removes the caller during the read", async () => {
    const { owner, team, member, project } = await fixture();
    const { membershipVersion } = await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
      data: { ...shareAll, onlineUntil: new Date(Date.now() + 300_000) },
    });
    await snapshot(await timer(team, member.cookie, start(project.id)));
    const check = teamPresence.getTeamPresencePreference;
    vi.spyOn(teamPresence, "getTeamPresencePreference").mockImplementationOnce(async (...args) => {
      const current = await check(...args);
      const removed = await apiRequest(removeMember, `/workspaces/${team}/members`, {
        method: "DELETE",
        headers,
        params: { id: team },
        cookie: owner.cookie,
        body: JSON.stringify({ userId: member.userId, membershipVersion }),
      });
      expect(removed.status).toBe(200);
      return current;
    });
    expect((await overview(team, member.cookie)).data).toContainEqual({
      userId: member.userId,
      name: "Team member",
      role: "MEMBER",
      isYou: true,
      online: true,
      lastActive: null,
      workStatus: "Working",
      project: { id: project.id, color: null, icon: null, name: project.name },
    });
    expect((await readOverview(team, member.cookie)).status).toBe(404);
    expect((await overview(team, owner.cookie)).data.map((row) => row.userId)).not.toContain(
      member.userId,
    );
  });

  it("keeps consent through transfers in both directions and clears it on leave and rejoin", async () => {
    const { team, member, owner, project } = await fixture();
    const where = (userId: string) => ({ workspaceId_userId: { workspaceId: team, userId } });
    await db.workspaceMember.update({
      where: where(member.userId),
      data: {
        ...shareAll,
        shareLastActive: true,
        lastActiveHour: new Date("2024-06-07T08:00:00Z"),
        onlineUntil: new Date(Date.now() + 300_000),
      },
    });
    await snapshot(await timer(team, member.cookie, start(project.id)));
    await snapshot(await timer(team, owner.cookie, start(project.id)));
    for (const [from, to] of [
      [owner, member],
      [member, owner],
    ] as const) {
      const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
        where: where(to.userId),
      });
      const result = await apiRequest(transferOwnership, `/workspaces/${team}/members`, {
        method: "PATCH",
        headers,
        params: { id: team },
        cookie: from.cookie,
        body: JSON.stringify({ userId: to.userId, membershipVersion }),
      });
      expect(result.status).toBe(200);
      for (const caller of [from, to]) {
        const { data } = await overview(team, caller.cookie);
        expect(data.find((row) => row.userId === member.userId)).toMatchObject({
          role: to === member ? "OWNER" : "MEMBER",
          online: true,
          lastActive: "older",
          workStatus: "Working",
          project: { id: project.id },
        });
        expect(data.find((row) => row.userId === owner.userId)).toMatchObject({
          role: to === owner ? "OWNER" : "MEMBER",
          ...hidden,
        });
      }
    }
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: where(member.userId),
    });
    const left = await apiRequest(leaveTeam, `/workspaces/${team}/members/self`, {
      method: "DELETE",
      headers,
      params: { id: team },
      cookie: member.cookie,
      body: JSON.stringify({ membershipVersion }),
    });
    expect(left.status).toBe(200);
    expect((await readOverview(team, member.cookie)).status).toBe(404);
    const joined = await db.workspaceMember.create({
      data: { workspaceId: team, userId: member.userId, role: "MEMBER" },
    });
    expect(joined).toMatchObject({
      shareOnlinePresence: false,
      onlineUntil: null,
      shareLastActive: false,
      lastActiveHour: null,
      shareWorkStatus: false,
      shareWorkProject: false,
    });
    const idle = await snapshot(await timer(team, member.cookie));
    await snapshot(await timer(team, member.cookie, start(project.id, idle.revision)));
    expect((await overview(team, member.cookie)).data.find((row) => row.isYou)).toMatchObject(
      hidden,
    );
  });

  it("reads one page query for 1,000 members with active timers", async () => {
    const owner = await createSignedInUser(db, "owner@example.com", "Owner");
    const users = Array.from({ length: 999 }, (_, i) => ({
      id: randomUUID(),
      name: "Member",
      email: `member-${i}@example.com`,
    }));
    await db.user.createMany({ data: users });
    const team = await createTeamWorkspace(db, owner.userId);
    await db.workspaceMember.createMany({
      data: users.map(({ id }) => ({ workspaceId: team, userId: id, role: "MEMBER" as const })),
    });
    await db.workspaceMember.updateMany({
      where: { workspaceId: team },
      data: { ...shareAll, onlineUntil: new Date(Date.now() + 300_000) },
    });
    const project = await projectIn(team);
    const since = new Date("2025-01-02T03:00:00Z");
    await db.teamProjectTimer.createMany({
      data: [owner.userId, ...users.map((user) => user.id)].map((userId) => ({
        workspaceId: team,
        userId,
        projectId: project.id,
        revision: 1,
        lastTransitionAt: since,
        runningSince: since,
      })),
    });
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    const queries = vi.spyOn(client, "query");
    const page = await overview(team, owner.cookie);
    expect(page.data).toHaveLength(20);
    let cursor = "";
    const ids = new Set<string>();
    for (let i = 0; i < 10; i++) {
      queries.mockClear();
      const { data, pagination } = await overview(team, owner.cookie, `?limit=100${cursor}`);
      expect(
        queries.mock.calls.filter(([config]) => config.text?.includes('"TeamProjectTimer"')),
      ).toHaveLength(1);
      expect(data).toHaveLength(100);
      for (const row of data) {
        expect(row).toMatchObject({
          online: true,
          workStatus: "Working",
          project: { id: project.id },
        });
        ids.add(row.userId);
      }
      cursor = pagination.nextCursor ? `&cursor=${pagination.nextCursor}` : "";
    }
    expect(cursor).toBe("");
    expect(ids.size).toBe(1000);
  });
});
