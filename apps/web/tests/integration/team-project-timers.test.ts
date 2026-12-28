import { randomUUID } from "node:crypto";
import { TeamTimerSnapshot, type UpdateTimerInput } from "@devws/contracts";
import { Client, type QueryConfig, type QueryResult } from "pg";
import * as logger from "@/lib/logger";
import { GET as getTeam } from "@/app/api/v1/workspaces/[id]/route";
import { GET as roster } from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as online } from "@/app/api/v1/workspaces/[id]/presence/online/route";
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
      data: { shareOnlinePresence: true, onlineUntil: new Date(Date.now() + 30000) },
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
      `serverNow|runningSince|recordedSeconds|${task.id}|${task.title}|${description}`,
    );
    for (const [handler, path] of [
      [getTeam, ""],
      [roster, "/members"],
      [presence, "/presence"],
      [online, "/presence/online"],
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
    }
    expect(logs.join("")).toContain("/timer");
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
    expect(Object.keys(mine).sort()).toEqual([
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
    expect(owned.intervals[0]).toMatchObject({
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
    expect(JSON.stringify(own)).not.toMatch(/billable|amount|rate|invoice/i);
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
    const visible = { ...identity, project: { id: project.id, name: project.name } };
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
  });

  it("closes a departing member's timer, retains completed work, and rejects new and retried requests", async () => {
    const { owner, member, second, team, project } = await fixture();
    const task = await taskIn(team, project.id);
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
    expect(await snapshot(await timer(team, member.cookie))).toMatchObject({ state: "running" });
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
