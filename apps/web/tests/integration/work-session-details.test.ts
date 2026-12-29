import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET as personal } from "@/app/api/v1/account/export.zip/route";
import { GET as workspace } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import {
  DELETE as removeMember,
  PATCH as transferOwnership,
} from "@/app/api/v1/workspaces/[id]/members/route";
import { PATCH as timer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { PUT as details } from "@/app/api/v1/workspaces/[id]/timer/details/route";
import { PATCH as archive } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import {
  GET as readSession,
  PATCH as edit,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/route";
import { GET as sessions } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/route";
import {
  POST as create,
  GET as list,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { PATCH as correct } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";
import { exportFiles } from "../setup/export-zip";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());
const interval = { startsAt: "2025-01-01T10:00:00Z", endsAt: "2025-01-01T10:01:00Z" };
async function project(workspaceId: string) {
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: randomUUID(), creationKey: randomUUID() },
  });
  const task = await db.task.create({
    data: {
      workspaceId,
      projectId,
      creationKey: randomUUID(),
      type: "FEATURE",
      title: "Completed task",
      status: "DONE",
    },
  });
  return { projectId, task };
}
async function fixture(team = false) {
  const owner = await createSignedInUser(db, "owner@example.com");
  const user = team ? await createSignedInUser(db, "member@example.com") : owner;
  const id = team
    ? await createTeamWorkspace(db, owner.userId, [{ userId: user.userId, role: "MEMBER" }])
    : (await db.workspace.findFirstOrThrow({ where: { type: "PERSONAL", ownerId: user.userId } }))
        .id;
  const { projectId, task } = await project(id);
  const path = `/projects/${projectId}`;
  function call(
    handler: Parameters<typeof apiRequest>[0],
    endpoint: string,
    body?: object,
    cookie = user.cookie,
    params: Record<string, string> = {},
  ) {
    return apiRequest(handler, `/workspaces/${id}${endpoint}`, {
      params: { id, projectId, ...params },
      cookie,
      ...(body
        ? {
            method: handler === details ? "PUT" : handler === create ? "POST" : "PATCH",
            body: JSON.stringify(body),
            headers: { origin: BASE_URL, "content-type": "application/json" },
          }
        : {}),
    });
  }
  const transition = (action: string, revision: number, input: object = {}) =>
    call(timer, "/timer", {
      action,
      revision,
      requestKey: randomUUID(),
      ...(action === "start" ? { projectId } : {}),
      ...input,
    });
  const put = (revision: number, description: string | null, taskId: string | null = task.id) =>
    call(details, "/timer/details", { revision, taskId, description });
  const archiveTask = () =>
    call(archive, path + "/tasks/" + task.id, { revision: 0, archive: true }, owner.cookie, {
      taskId: task.id,
    });
  const submit = (input: object) =>
    call(
      create,
      path + "/time-entries",
      { ...interval, creationKey: randomUUID(), ...input },
      owner.cookie,
    );
  const patch = (entryId: string, input: object) =>
    call(correct, path + "/time-entries/" + entryId, { ...interval, ...input }, owner.cookie, {
      entryId,
    });
  return { owner, user, id, task, path, call, transition, put, archiveTask, submit, patch };
}
async function data(response: Response, status = 200) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body.data;
}
async function conflict(response: Response, code: string) {
  expect(response.status).toBe(409);
  expect((await response.json()).error.details).toEqual([{ path: [], code }]);
}
async function account(cookie: string) {
  return exportFiles(await apiRequest(personal, "/account/export.zip", { cookie }));
}

it("keeps running and paused edits on the same revision, replays the present state and rejects delayed writes", async () => {
  const { id, user, task, transition, put, archiveTask, call, path } = await fixture();
  const requestKey = randomUUID();
  const selected = { id: task.id, title: task.title };
  await conflict(await put(0, null), "timer_state");
  expect(
    await data(
      await transition("start", 0, { requestKey, taskId: task.id, description: " First " }),
    ),
  ).toMatchObject({
    revision: 1,
    task: selected,
    description: "First",
    projectColor: null,
    projectIcon: null,
  });
  for (let i = 0; i < 2; i++)
    expect(await data(await put(1, " Second "))).toMatchObject({
      revision: 1,
      task: selected,
      description: "Second",
      projectColor: null,
      projectIcon: null,
    });
  await db.project.update({
    where: { id: task.projectId },
    data: { color: "mint", icon: "orbit" },
  });
  expect(
    await data(
      await transition("start", 0, { requestKey, taskId: randomUUID(), description: "Ignored" }),
    ),
  ).toMatchObject({
    revision: 1,
    task: selected,
    description: "Second",
    projectColor: "mint",
    projectIcon: "orbit",
  });
  expect(JSON.stringify(await db.projectTimerRequest.findMany())).not.toMatch(
    /First|Second|taskId|description/,
  );
  const files = await account(user.cookie);
  expect(JSON.parse(files["personalTimers.json"]!)).toMatchObject([
    { taskId: task.id, description: "Second" },
  ]);
  await db.$executeRaw`UPDATE "ProjectTimer" SET "runningSince"="runningSince"-interval '5 seconds',"lastTransitionAt"="lastTransitionAt"-interval '5 seconds'`;
  await data(await transition("pause", 1));
  await conflict(await put(1, "Late"), "timer_stale");
  expect(await data(await put(2, "   ", null))).toMatchObject({
    revision: 2,
    state: "paused",
    projectColor: "mint",
    projectIcon: "orbit",
    task: null,
    description: null,
  });
  await data(await put(2, "Paused"));
  const archived = await data(await archiveTask());
  await data(await put(2, "Retained"));
  expect(await data(await transition("stop", 2))).toMatchObject({ task: null, description: null });
  await expect(
    db.projectTimer.update({ where: { workspaceId: id }, data: { description: "Idle" } }),
  ).rejects.toThrow("ProjectTimer_details_check");
  await conflict(await put(2, "Late"), "timer_stale");
  await conflict(await transition("start", 3, { taskId: task.id }), "task_archived");
  await data(await transition("start", 3));
  await conflict(await put(2, "Late"), "timer_stale");
  await conflict(await put(4, "New"), "task_archived");
  expect(await db.projectTimer.findFirst()).toMatchObject({
    revision: 4,
    description: null,
    taskId: null,
  });
  expect(await db.completedTimerSession.findFirst()).toMatchObject({
    revision: 0,
    description: "Retained",
    taskId: task.id,
  });
  expect(await data(await call(sessions, path + "/completed-timer-sessions"))).toMatchObject([
    { task: { ...selected, archived: true }, description: "Retained" },
  ]);
  const exported = await exportFiles(await call(workspace, "/export.zip"));
  expect(JSON.parse(exported["tasks.json"]!)).toMatchObject([
    { id: task.id, archivedAt: archived.archivedAt },
  ]);
  await data(await transition("stop", 4));
  const next = await project(id);
  expect(
    await data(
      await transition("start", 5, {
        projectId: next.projectId,
        taskId: next.task.id,
        description: "Next project",
      }),
    ),
  ).toMatchObject({
    projectId: next.projectId,
    task: { id: next.task.id, title: next.task.title },
    description: "Next project",
  });
});

it("hides unknown and foreign tasks and scopes manual details to the project in the API and database", async () => {
  const { id, user, task, submit, patch, call, path, transition } = await fixture();
  const other = await project(id);
  const foreign = await fixtureForeign();
  for (const taskId of [randomUUID(), other.task.id, foreign.task.id]) {
    for (const response of [await submit({ taskId }), await transition("start", 0, { taskId })]) {
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe("NOT_FOUND");
    }
  }
  const entry = await data(await submit({ taskId: task.id, description: " Manual " }), 201);
  expect(entry).toMatchObject({ taskId: task.id, description: "Manual" });
  for (const taskId of [other.task.id, foreign.task.id]) {
    await expect(
      db.timeEntry.update({ where: { id: entry.id }, data: { taskId } }),
    ).rejects.toThrow("TimeEntry_task_fkey");
  }
  await db.task.update({ where: { id: task.id }, data: { archivedAt: new Date() } });
  const kept = await data(await patch(entry.id, { revision: 0, billable: true }));
  expect(kept).toMatchObject({ taskId: task.id, description: "Manual", revision: 1 });
  expect(await data(await patch(entry.id, { revision: 1, description: "Edited" }))).toMatchObject({
    taskId: task.id,
    description: "Edited",
    revision: 2,
  });
  expect(await data(await call(list, path + "/time-entries"))).toMatchObject([
    { taskId: task.id, description: "Edited" },
  ]);
  const files = await account(user.cookie);
  expect(files["timeEntries.csv"]).toContain(",60,true\r\n");
  expect(JSON.parse(files["timeEntries.json"]!)).toMatchObject([
    { taskId: task.id, description: "Edited", billable: true },
  ]);
  expect(
    await data(await patch(entry.id, { revision: 2, taskId: null, description: null })),
  ).toMatchObject({ taskId: null, description: null, revision: 3 });
  await conflict(await patch(entry.id, { revision: 3, taskId: task.id }), "task_archived");
  expect(
    await data(await submit({ startsAt: interval.endsAt, endsAt: "2025-01-01T10:02:00Z" }), 201),
  ).toMatchObject({ taskId: null, description: null });
});

async function fixtureForeign() {
  const outsider = await createSignedInUser(db, "outside@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { type: "PERSONAL", ownerId: outsider.userId },
  });
  return project(id);
}

it("serializes a Team task archive with a concurrent timer start", async () => {
  const { task, archiveTask, transition } = await fixture(true);
  const [archived, started] = await Promise.all([
    archiveTask(),
    transition("start", 0, { taskId: task.id }),
  ]);
  await data(archived);
  if (started.status === 200)
    expect(await db.teamProjectTimer.findFirst()).toMatchObject({ taskId: task.id });
  else {
    await conflict(started, "task_archived");
    expect(await db.teamProjectTimer.count()).toBe(0);
  }
});

it("restricts Team edits to the recorder, serializes two tabs and filters saved and running exports", async () => {
  const { id, user, owner, task, transition, call, path, submit, archiveTask, put, patch } =
    await fixture(true);
  const second = await createSignedInUser(db, "second@example.com");
  await db.workspaceMember.create({
    data: { workspaceId: id, userId: second.userId, role: "MEMBER" },
  });
  const selected = { taskId: task.id, description: "Recorded work" };
  const manual = { taskId: task.id, description: "Manual work" };
  await data(await submit(manual), 201);
  await data(await transition("start", 0, selected));
  await db.$executeRaw`UPDATE "TeamProjectTimer" SET "runningSince"="runningSince"-interval '5 seconds',"lastTransitionAt"="lastTransitionAt"-interval '5 seconds'`;
  await data(await transition("stop", 1));
  const session = await db.completedTimerSession.findFirstOrThrow();
  const endpoint = path + "/completed-timer-sessions";
  const change = (cookie: string, body: object) =>
    call(edit, endpoint + "/" + session.id, body, cookie, { sessionId: session.id });
  expect((await change(second.cookie, { revision: 0, description: "Other" })).status).toBe(404);
  expect((await change(owner.cookie, { revision: 0, description: "Other" })).status).toBe(403);
  expect(await data(await call(sessions, endpoint, undefined, second.cookie))).toEqual([]);
  const tabs = await Promise.all(
    ["Tab one", "Tab two"].map((description) => change(user.cookie, { revision: 0, description })),
  );
  expect(tabs.map((r) => r.status).sort()).toEqual([200, 409]);
  const saved = await data(tabs.find((r) => r.ok)!);
  expect(saved).toMatchObject({ revision: 1, task: { id: task.id, archived: false } });
  expect(saved.canEditDetails).toBe(true);
  expect(JSON.stringify(saved)).not.toMatch(/entryId|billable|amounts|rateAmount/);
  await db.project.update({ where: { id: session.projectId }, data: { archivedAt: new Date() } });
  const archived = await call(readSession, endpoint + "/" + session.id, undefined, user.cookie, {
    sessionId: session.id,
  });
  expect((await data(archived)).canEditDetails).toBe(false);
  expect((await change(user.cookie, { revision: 1, description: "Archived" })).status).toBe(409);
  await db.project.update({ where: { id: session.projectId }, data: { archivedAt: null } });
  expect(await data(await transition("start", 2, selected))).toMatchObject({
    task: { id: task.id, title: task.title },
    description: selected.description,
  });
  await data(await put(3, "Unfinished"));
  await data(await archiveTask());
  const kept = await data(await change(user.cookie, { revision: 1, ...selected }));
  expect(kept).toMatchObject({ revision: 2, task: { id: task.id, archived: true } });
  for (const { cookie } of [owner, user]) {
    expect(await data(await call(sessions, endpoint, undefined, cookie))).toMatchObject([
      {
        revision: 2,
        task: { id: task.id, title: task.title, archived: true },
        description: selected.description,
      },
    ]);
  }
  const entry = await db.timeEntry.findFirstOrThrow({ where: { timerUserId: user.userId } });
  const iso = (value: Date) => value.toISOString().replace(".000Z", "Z");
  await data(
    await patch(entry.id, {
      revision: 0,
      startsAt: iso(entry.startsAt),
      endsAt: iso(entry.endsAt),
      billable: true,
    }),
  );
  const mine = await account(user.cookie);
  expect(JSON.parse(mine["teamTimers.json"]!)).toMatchObject([
    { taskId: task.id, description: "Unfinished" },
  ]);
  expect(JSON.parse(mine["completedTimerSessions.json"]!)).toMatchObject([selected]);
  const linked = JSON.parse(mine["timeEntries.json"]!)[0];
  expect(linked.id).toBe(entry.id);
  for (const field of ["billable", "taskId", "description"]) {
    expect(linked).not.toHaveProperty(field);
  }
  expect(mine["timeEntries.csv"]).toMatch(/,\d+,\r\n$/);
  const theirs = await account(owner.cookie);
  expect(JSON.stringify(theirs)).not.toMatch(/Unfinished|Recorded work/);
  const download = (cookie: string) =>
    call(workspace, "/export.zip", undefined, cookie).then(exportFiles);
  const all = await download(owner.cookie);
  expect(JSON.stringify(all)).not.toContain("Unfinished");
  expect(all).not.toHaveProperty("teamTimers.json");
  expect(JSON.parse(all["completedTimerSessions.json"]!)).toMatchObject([selected]);
  expect(JSON.parse(all["timeEntries.json"]!)).toEqual(
    expect.arrayContaining([
      expect.objectContaining(manual),
      expect.objectContaining({ billable: true, taskId: null, description: null }),
    ]),
  );
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: id, userId: second.userId } },
    data: { role: "ADMIN" },
  });
  const admin = await download(second.cookie);
  expect(JSON.stringify(admin)).not.toMatch(/Unfinished|Recorded work|Manual work/);
  for (const name of ["timeEntries.json", "completedTimerSessions.json"])
    expect(admin[name]).not.toContain("taskId");
  expect(await data(await change(user.cookie, { revision: 2, taskId: null }))).toMatchObject({
    revision: 3,
    description: selected.description,
    task: null,
  });
  await conflict(await change(user.cookie, { revision: 3, taskId: task.id }), "task_archived");
  expect(await data(await change(user.cookie, { revision: 3, description: null }))).toMatchObject({
    revision: 4,
    description: null,
    task: null,
  });
  expect(await data(await change(user.cookie, { revision: 4, description: "  " }))).toMatchObject({
    revision: 4,
    description: null,
  });
  await db.completedTimerSession.update({
    where: { id: session.id },
    data: { revision: 2147483647 },
  });
  expect(
    (await change(user.cookie, { revision: 2147483647, description: "Overflow" })).status,
  ).toBe(409);
});

it("exports only the recorder's own session details after removal, a rename and a transfer", async () => {
  const { id, user, owner, task, transition, call, path } = await fixture(true);
  const project = await db.project.findUniqueOrThrow({ where: { id: task.projectId } });
  const selected = { taskId: task.id, description: "My session note" };
  await data(await transition("start", 0, selected));
  await db.$executeRaw`UPDATE "TeamProjectTimer" SET "runningSince"="runningSince"-interval '5 seconds',
    "lastTransitionAt"="lastTransitionAt"-interval '5 seconds' WHERE "workspaceId"=${id}::uuid`;
  await data(await transition("stop", 1));
  const session = await db.completedTimerSession.findFirstOrThrow({ where: { workspaceId: id } });
  const changeMember = async (method: "PATCH" | "DELETE", userId: string) => {
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    const handler = method === "DELETE" ? removeMember : transferOwnership;
    await data(
      await apiRequest(handler, `/workspaces/${id}/members`, {
        method,
        params: { id },
        cookie: owner.cookie,
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({ userId, membershipVersion }),
      }),
    );
  };
  await changeMember("DELETE", user.userId);
  const renamed = "Renamed after departure";
  const checkExport = async () => {
    expect((await call(sessions, path + "/completed-timer-sessions")).status).toBe(404);
    const files = await account(user.cookie);
    expect(JSON.parse(files["completedTimerSessions.json"]!)).toEqual([
      {
        ...selected,
        id: session.id,
        workspaceId: id,
        projectId: project.id,
        stoppedAt: session.stoppedAt.toISOString(),
      },
    ]);
    const contents = Object.values(files).join("");
    for (const hidden of [task.title, renamed, project.name])
      expect(contents).not.toContain(hidden);
    expect(files["timeEntries.csv"]).toContain(project.id);
  };
  await checkExport();
  await db.task.update({ where: { id: task.id }, data: { title: renamed } });
  const successor = await createSignedInUser(db, "successor@example.com");
  await db.workspaceMember.create({
    data: { workspaceId: id, userId: successor.userId, role: "MEMBER" },
  });
  await changeMember("PATCH", successor.userId);
  await checkExport();
});
