import { randomUUID } from "node:crypto";
import { ErrorResponse, type TaskItem } from "@devws/contracts";
import { TASK_WRITE_MAX_BODY_BYTES } from "@devws/contracts/task-values";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as getRates } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/rates/route";
import { GET as listTimerSessions } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/route";
import { PATCH as patchAssignee } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/assignee/route";
import {
  GET as getTask,
  PATCH as patchTask,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { PATCH as patchTaskStatus } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/status/route";
import {
  GET as listTasks,
  POST as createTask,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { GET as listTimeEntries } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { POST as createProject } from "@/app/api/v1/workspaces/[id]/projects/route";
import { DELETE as leaveTeam } from "@/app/api/v1/workspaces/[id]/members/self/route";
import {
  DELETE as deleteMember,
  PATCH as transferOwnership,
} from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as getTimeSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { GET as getTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { readOnboardingSteps } from "@/modules/onboarding";
import { listTeamTaskAssignees } from "@/modules/tasks";
import { encodeCursor } from "@/lib/api/cursor";
import { getDb, poolConfig } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function personalOwner(email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  return { userId, cookie, workspaceId };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;
type Handler = Parameters<typeof apiRequest>[0];
type Task = TaskItem;

function projectPath(workspaceId: string, projectId?: string) {
  return `/workspaces/${workspaceId}/projects${projectId ? `/${projectId}` : ""}`;
}

function taskRequest(
  handler: Handler,
  owner: { workspaceId: string; cookie?: string },
  projectId: string,
  options: Parameters<typeof apiRequest>[2] & { taskId?: string; query?: string } = {},
) {
  const {
    taskId,
    query = "",
    method,
    body,
    headers = { origin: BASE_URL, "content-type": "application/json" },
  } = options;
  return apiRequest(
    handler,
    `${projectPath(owner.workspaceId, projectId)}/tasks${taskId ? `/${taskId}` : ""}${query}`,
    {
      method,
      cookie: owner.cookie,
      params: { id: owner.workspaceId, projectId, ...(taskId ? { taskId } : {}) },
      headers,
      body,
    },
  );
}

function create(owner: Owner, projectId: string, patch: Record<string, unknown> = {}) {
  return taskRequest(createTask, owner, projectId, {
    method: "POST",
    body: JSON.stringify({ title: "Test task", type: "BUG", creationKey: randomUUID(), ...patch }),
  });
}

function update(
  owner: Owner,
  projectId: string,
  taskId: string,
  revision: number,
  patch: Record<string, unknown>,
) {
  return taskRequest(patchTask, owner, projectId, {
    method: "PATCH",
    taskId,
    body: JSON.stringify({ revision, ...patch }),
  });
}

async function makeProject(owner: Owner, rated = false) {
  const project = await db.project.create({
    data: {
      workspaceId: owner.workspaceId,
      creationKey: randomUUID(),
      name: "Synthetic project",
      revision: rated ? 2 : 0,
    },
  });
  if (rated) {
    await db.projectRate.createMany({
      data: [
        {
          workspaceId: owner.workspaceId,
          projectId: project.id,
          revision: 1,
          amount: 15,
          currency: "EUR",
          effectiveAt: new Date("2026-01-01T00:00:00Z"),
        },
        {
          workspaceId: owner.workspaceId,
          projectId: project.id,
          revision: 2,
          amount: 20,
          currency: "EUR",
          effectiveAt: new Date("2026-01-02T00:00:00Z"),
        },
      ],
    });
  }
  return project;
}

function readRates(projectId: string) {
  return db.projectRate.findMany({ where: { projectId }, orderBy: { revision: "asc" } });
}

function archive(owner: Owner, project: { id: string; revision: number }) {
  return apiRequest(patchProject, projectPath(owner.workspaceId, project.id), {
    method: "PATCH",
    cookie: owner.cookie,
    params: { id: owner.workspaceId, projectId: project.id },
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify({ revision: project.revision, archive: true }),
  });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(response.headers.get("x-request-id"));
  return error;
}

async function expectTask(response: Response, status: number): Promise<Task> {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const { data } = await response.json();
  expect(data).not.toHaveProperty("creationKey");
  return data;
}

describe("project tasks", () => {
  it("creates and edits a task without changing the project's revision or rate history", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner, true);
    const rates = await readRates(project.id);
    const task = await expectTask(
      await create(owner, project.id, {
        title: " Café ",
        type: "FEATURE",
        description: " First line\n<em>Second line</em> ",
      }),
      201,
    );
    expect(task).toMatchObject({
      title: "Café",
      type: "FEATURE",
      description: "First line\n<em>Second line</em>",
      priority: "NORMAL",
      status: "TODO",
      revision: 0,
    });
    expect(task.id).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    const done = await expectTask(
      await update(owner, project.id, task.id, 0, { status: "DONE", priority: "HIGH" }),
      200,
    );
    expect(done).toMatchObject({
      description: task.description,
      status: "DONE",
      priority: "HIGH",
      revision: 1,
    });
    const reopened = await expectTask(
      await update(owner, project.id, task.id, 1, {
        status: "IN_PROGRESS",
        type: "BUG",
        description: " \n ",
      }),
      200,
    );
    expect(reopened).toMatchObject({
      description: null,
      status: "IN_PROGRESS",
      type: "BUG",
      revision: 2,
    });
    expect(
      await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
    ).toEqual(reopened);
    expect(await db.project.findUniqueOrThrow({ where: { id: project.id } })).toEqual(project);
    expect(await readRates(project.id)).toEqual(rates);
  });

  it("scopes creation keys, rejects simultaneous duplicates, and keeps the first result", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const other = await makeProject(owner);
    const creationKey = randomUUID();
    const first = { creationKey, title: "First" };
    const responses = await Promise.all([
      create(owner, project.id, first),
      create(owner, project.id, first),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    await expectError(
      responses.find(({ status }) => status === 409)!,
      409,
      "CONFLICT",
    );
    await expectError(
      await create(owner, project.id, { creationKey, title: "Changed retry" }),
      409,
      "CONFLICT",
    );
    await expectTask(await create(owner, other.id, { creationKey, title: "Other project" }), 201);
    expect(
      await db.task.findMany({ where: { projectId: project.id }, select: { title: true } }),
    ).toEqual([{ title: "First" }]);
  });

  it("archives and restores a Personal task only at the current revision in an active project", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const task = await expectTask(await create(owner, project.id), 201);
    const principal = {
      authMethod: "session",
      userId: owner.userId,
      sessionId: randomUUID(),
    } as const;
    const taskStep = async () =>
      (await readOnboardingSteps(principal, owner.workspaceId)).find((step) => step.id === "task")
        ?.done;
    const change = (revision: number, archive: boolean) =>
      update(owner, project.id, task.id, revision, { archive });
    expect(task.archivedAt).toBeNull();
    expect(await taskStep()).toBe(true);
    await expectError(await change(0, false), 409, "CONFLICT");
    await expectError(
      await update(owner, project.id, task.id, 0, { archive: true, title: "Mixed" }),
      400,
      "VALIDATION_ERROR",
    );
    const edited = await expectTask(
      await update(owner, project.id, task.id, 0, { title: "Saved" }),
      200,
    );
    expect(edited.archivedAt).toBeNull();
    await expectError(await change(0, true), 409, "CONFLICT");
    const archived = await expectTask(await change(1, true), 200);
    const saved = await db.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(archived).toEqual({
      ...edited,
      revision: 2,
      archivedAt: saved.archivedAt!.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    });
    expect(await taskStep()).toBe(false);
    expect(
      await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
    ).toEqual(archived);
    expect((await (await taskRequest(listTasks, owner, project.id)).json()).data).toEqual([
      {
        id: task.id,
        title: edited.title,
        type: task.type,
        priority: task.priority,
        status: task.status,
        archivedAt: archived.archivedAt,
      },
    ]);
    await expectError(await change(2, true), 409, "CONFLICT");
    await expectError(await change(1, false), 409, "CONFLICT");
    await expectError(
      await update(owner, project.id, task.id, 2, { status: "DONE" }),
      409,
      "CONFLICT",
    );
    await expectError(
      await update(owner, project.id, task.id, 2, { archive: false, description: null }),
      400,
      "VALIDATION_ERROR",
    );
    const restored = await expectTask(await change(2, false), 200);
    expect(restored).toEqual({ ...edited, revision: 3, updatedAt: expect.any(String) });
    expect(await taskStep()).toBe(true);
    await expectError(await change(3, false), 409, "CONFLICT");
    const active = await expectTask(await create(owner, project.id), 201);
    await expectTask(await change(3, true), 200);
    expect((await archive(owner, project)).status).toBe(200);
    await expectError(await change(4, false), 409, "CONFLICT");
    await expectError(
      await update(owner, project.id, active.id, 0, { archive: true }),
      409,
      "CONFLICT",
    );
  });

  it("uses task revisions for no-op, stale, and competing edits", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const task = await expectTask(await create(owner, project.id), 201);
    expect(
      await expectTask(await update(owner, project.id, task.id, 0, { title: task.title }), 200),
    ).toEqual(task);
    const responses = await Promise.all([
      update(owner, project.id, task.id, 0, { title: "One edit" }),
      update(owner, project.id, task.id, 0, { title: "Other edit" }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = await expectTask(
      responses.find(({ status }) => status === 200)!,
      200,
    );
    expect(winner.revision).toBe(1);
    await expectError(
      responses.find(({ status }) => status === 409)!,
      409,
      "CONFLICT",
    );
    await expectError(
      await update(owner, project.id, task.id, 0, { title: winner.title }),
      409,
      "CONFLICT",
    );
    expect(
      await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
    ).toEqual(winner);
  });

  it("orders every status newest first and rejects a cursor outside the project or workspace", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const project = await makeProject(owner);
    const sameWorkspace = await makeProject(owner);
    const otherWorkspace = await makeProject(another);
    const seedTask = (timestamp: number, status: "DONE" | "TODO") =>
      db.task.create({
        data: {
          id: uuidv7(timestamp),
          createdAt: new Date(timestamp),
          workspaceId: owner.workspaceId,
          projectId: project.id,
          creationKey: randomUUID(),
          title: "Test task",
          type: "BUG",
          status,
        },
      });
    const past = await seedTask(1, "DONE");
    const newest = await seedTask(2, "TODO");
    const list = await taskRequest(listTasks, owner, project.id, { query: "?limit=1" });
    expect(list.status).toBe(200);
    const { data, pagination } = await list.json();
    expect(data).toEqual([
      {
        id: newest.id,
        title: newest.title,
        type: "BUG",
        priority: "NORMAL",
        status: "TODO",
        archivedAt: null,
      },
    ]);
    expect(pagination.nextCursor).toEqual(expect.any(String));
    const query = `?cursor=${encodeURIComponent(pagination.nextCursor)}`;
    const next = await taskRequest(listTasks, owner, project.id, { query });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({
      data: [{ id: past.id, status: "DONE" }],
      pagination: { nextCursor: null },
    });
    await expectError(
      await taskRequest(listTasks, owner, sameWorkspace.id, { query }),
      400,
      "VALIDATION_ERROR",
    );
    await expectError(
      await taskRequest(listTasks, another, otherWorkspace.id, { query }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("requires the actual Personal owner and confines project, task, and writes to the authorized scope", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const project = await makeProject(owner);
    const sibling = await makeProject(owner);
    const task = await expectTask(await create(owner, project.id), 201);
    const wrongWorkspace = { ...another, workspaceId: owner.workspaceId };
    await expectError(
      await taskRequest(listTasks, wrongWorkspace, project.id),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await update(wrongWorkspace, project.id, task.id, 0, { title: "Denied" }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await update(wrongWorkspace, project.id, task.id, 0, { archive: true }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await update(another, project.id, task.id, 0, { archive: true }),
      404,
      "NOT_FOUND",
    );
    await expectError(await create(another, project.id), 404, "NOT_FOUND");
    await expectError(
      await taskRequest(getTask, owner, sibling.id, { taskId: task.id }),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await update(owner, sibling.id, task.id, 0, { title: "Denied" }),
      404,
      "NOT_FOUND",
    );

    const teamId = await createTeamWorkspace(db, owner.userId);
    const team = { ...owner, workspaceId: teamId };
    await expectError(await create(team, project.id), 404, "NOT_FOUND");

    const member = await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: another.userId, role: "VIEWER" },
    });
    await expectError(
      await taskRequest(getTask, wrongWorkspace, project.id, { taskId: task.id }),
      403,
      "FORBIDDEN",
    );
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: member.workspaceId, userId: member.userId } },
      data: { role: "MEMBER" },
    });
    await expectError(await create(wrongWorkspace, project.id), 403, "FORBIDDEN");
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: member.workspaceId, userId: member.userId } },
      data: { role: "OWNER" },
    });
    await expectError(await create(wrongWorkspace, project.id), 404, "WORKSPACE_NOT_FOUND");
    expect(await db.task.count()).toBe(1);
    expect(
      await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
    ).toEqual(task);
  });

  it("allows only current Team members to list and read tasks in active and archived projects", async () => {
    const owner = await personalOwner();
    const guest = await personalOwner("second@example.com");
    const workspaceId = await createTeamWorkspace(db, owner.userId);
    const teamOwner = { ...owner, workspaceId };
    const teamGuest = { ...guest, workspaceId };
    const project = await makeProject(teamOwner);
    const task = await db.task.create({
      data: {
        workspaceId,
        projectId: project.id,
        creationKey: randomUUID(),
        title: "Shared task",
        description: "Shared description",
        type: "BUG",
      },
    });
    const list = (caller: Owner) => taskRequest(listTasks, caller, project.id);
    const detail = (caller: Owner) => taskRequest(getTask, caller, project.id, { taskId: task.id });
    const membership = { workspaceId, userId: guest.userId };

    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await detail(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await db.workspaceMember.create({ data: { ...membership, role: "MEMBER" } });

    for (const archivedAt of [null, new Date()]) {
      await db.project.update({ where: { id: project.id }, data: { archivedAt } });
      for (const [caller, writeStatus, writeCode] of [
        [teamOwner, 409, "CONFLICT"],
        [teamGuest, 403, "FORBIDDEN"],
      ] as const) {
        const response = await list(caller);
        expect(response.status).toBe(200);
        expect((await response.json()).data).toEqual([
          {
            id: task.id,
            title: task.title,
            type: "BUG",
            priority: "NORMAL",
            status: "TODO",
            assignee: null,
            archivedAt: null,
          },
        ]);
        expect(await expectTask(await detail(caller), 200)).toMatchObject({
          id: task.id,
          description: task.description,
        });
        if (archivedAt) await expectError(await create(caller, project.id), 409, "CONFLICT");
        if (archivedAt || caller === teamGuest) {
          await expectError(
            await update(caller, project.id, task.id, 0, { status: "DONE" }),
            writeStatus,
            writeCode,
          );
        }
      }
    }

    await db.workspaceMember.delete({ where: { workspaceId_userId: membership } });
    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await detail(teamGuest), 404, "WORKSPACE_NOT_FOUND");
  });

  it("keeps other projects, Personal tasks, and private work data out of Team routes", async () => {
    const owner = await personalOwner();
    const team = { ...owner, workspaceId: await createTeamWorkspace(db, owner.userId) };
    const otherTeam = { ...owner, workspaceId: await createTeamWorkspace(db, owner.userId) };
    const project = await makeProject(team);
    const sibling = await makeProject(team);
    const otherProject = await makeProject(otherTeam);
    const personalProject = await makeProject(owner, true);
    const personalTask = await expectTask(await create(owner, personalProject.id), 201);

    for (const foreignProject of [sibling, otherProject, personalProject]) {
      const task =
        foreignProject.id === personalProject.id
          ? personalTask
          : await db.task.create({
              data: {
                workspaceId: foreignProject.workspaceId,
                projectId: foreignProject.id,
                creationKey: randomUUID(),
                title: "Task outside this project",
                type: "BUG",
              },
            });
      const query = `?cursor=${encodeCursor(task.id)}`;
      await expectError(
        await taskRequest(listTasks, team, project.id, { query }),
        400,
        "VALIDATION_ERROR",
      );
      await expectError(
        await taskRequest(getTask, team, project.id, { taskId: task.id }),
        404,
        "NOT_FOUND",
      );
      if (foreignProject.workspaceId === team.workspaceId) continue;
      await expectError(await taskRequest(listTasks, team, foreignProject.id), 404, "NOT_FOUND");
      await expectError(
        await taskRequest(getTask, team, foreignProject.id, { taskId: task.id }),
        404,
        "NOT_FOUND",
      );
    }

    for (const [handler, route] of [
      [getRates, "rates"],
      [listTimeEntries, "time-entries"],
      [listTimerSessions, "completed-timer-sessions"],
    ] as const) {
      for (const { id: projectId } of [project, personalProject]) {
        const response = await apiRequest(
          handler,
          `${projectPath(team.workspaceId, projectId)}/${route}`,
          {
            cookie: team.cookie,
            params: { id: team.workspaceId, projectId },
          },
        );
        if (projectId === project.id) {
          expect(response.status).toBe(200);
        } else {
          await expectError(response, 404, "NOT_FOUND");
        }
      }
    }
    for (const [handler, route] of [
      [getTimeSummary, "time-summary"],
      [getTimer, "timer"],
    ] as const) {
      const response = await apiRequest(handler, `/workspaces/${team.workspaceId}/${route}`, {
        cookie: team.cookie,
        params: { id: team.workspaceId },
      });
      expect(response.status).toBe(200);
    }
  });

  it("checks the session first and refuses invalid Origin, media type, or bytes without writing", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const body = JSON.stringify({ title: "Title", type: "FEATURE", creationKey: randomUUID() });
    await expectError(
      await taskRequest(createTask, { workspaceId: "invalid" }, "invalid", {
        method: "POST",
        body: "{",
      }),
      401,
      "UNAUTHENTICATED",
    );
    for (const origin of [undefined, "https://foreign.example.com"]) {
      await expectError(
        await taskRequest(createTask, owner, project.id, {
          method: "POST",
          headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
          body,
        }),
        403,
        "FORBIDDEN",
      );
    }
    await expectError(
      await taskRequest(createTask, owner, project.id, {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "text/plain" },
        body,
      }),
      400,
      "VALIDATION_ERROR",
    );
    for (const invalidBody of [
      "{",
      new Uint8Array([0xff]),
      body.replace("Title", "\\u0000"),
      body.replace("Title", "\\ud800"),
    ]) {
      await expectError(
        await taskRequest(createTask, owner, project.id, { method: "POST", body: invalidBody }),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect(await db.task.count()).toBe(0);
  });

  it("fits fully escaped Unicode field values in a task write and keeps other route limits", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const description = "🦊".repeat(4_000);
    const payload = JSON.stringify({
      title: "界".repeat(200),
      type: "FEATURE",
      description,
      priority: "HIGH",
      status: "IN_PROGRESS",
      creationKey: randomUUID(),
    });
    const escaped = payload.replace(
      /[^\x00-\x7f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    expect(Buffer.byteLength(escaped)).toBeGreaterThan(48_000);
    const atLimit = escaped.padStart(TASK_WRITE_MAX_BODY_BYTES);
    // Keep distinct creation keys so a duplicate conflict cannot hide a body limit failure.
    const overflow =
      " " + atLimit.replace(/"creationKey":"[^"]+"/, `"creationKey":"${randomUUID()}"`);
    await expectError(
      await taskRequest(createTask, owner, project.id, { method: "POST", body: overflow }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
    const task = await expectTask(
      await taskRequest(createTask, owner, project.id, { method: "POST", body: atLimit }),
      201,
    );
    expect(task.description).toBe(description);
    const edit = JSON.stringify({ revision: 0, priority: "LOW", description });
    const editResponse = await expectTask(
      await taskRequest(patchTask, owner, project.id, {
        method: "PATCH",
        taskId: task.id,
        body: edit.padStart(TASK_WRITE_MAX_BODY_BYTES - Buffer.byteLength(edit) + edit.length),
      }),
      200,
    );
    expect(editResponse).toMatchObject({ description, priority: "LOW", revision: 1 });
    await expectError(
      await update(owner, project.id, task.id, 1, { description: description + "a" }),
      400,
      "VALIDATION_ERROR",
    );
    const projectPayload = JSON.stringify({ name: "Should not save", creationKey: randomUUID() });
    await expectError(
      await apiRequest(createProject, projectPath(owner.workspaceId), {
        method: "POST",
        cookie: owner.cookie,
        params: { id: owner.workspaceId },
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: " ".repeat(4096 - Buffer.byteLength(projectPayload) + 1) + projectPayload,
      }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
    expect(await db.project.count()).toBe(1);
    expect(
      await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
    ).toEqual(editResponse);
  });

  it("enforces the project and workspace pairing in the database", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const project = await makeProject(owner);
    await expect(
      db.task.create({
        data: {
          workspaceId: another.workspaceId,
          projectId: project.id,
          creationKey: randomUUID(),
          title: "Invalid parent",
          type: "BUG",
        },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    expect(await db.task.count()).toBe(0);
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

/** Observe the wait on a separate connection so the test cannot pass if there is no lock. */
async function blockedBy(blocker: number) {
  return expect
    .poll(
      async () => {
        const [row] = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))`;
        return row?.pid;
      },
      { interval: 25, timeout: 2_500 },
    )
    .toEqual(expect.any(Number));
}

async function teamAssignmentFixture() {
  const personal = await personalOwner();
  const member = await personalOwner("assignee@example.com");
  const workspaceId = await createTeamWorkspace(db, personal.userId);
  const owner = { ...personal, workspaceId };
  const project = await makeProject(owner);
  const scope = { workspaceId, projectId: project.id };
  const task = await db.task.create({
    data: { ...scope, creationKey: randomUUID(), title: "Team assignment", type: "BUG" },
  });
  const membership = await db.workspaceMember.create({
    data: { workspaceId, userId: member.userId, role: "MEMBER" },
    include: { user: { select: { name: true } } },
  });
  const assignee = { userId: member.userId, name: membership.user.name };
  function assign(userId: string | null, caller: Owner = owner, taskId = task.id) {
    return apiRequest(
      patchAssignee,
      `${projectPath(caller.workspaceId, project.id)}/tasks/${taskId}/assignee`,
      {
        method: "PATCH",
        cookie: caller.cookie,
        params: { id: caller.workspaceId, projectId: project.id, taskId },
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({ userId }),
      },
    );
  }
  function changeMembership(method: "PATCH" | "DELETE") {
    return apiRequest(
      method === "PATCH" ? transferOwnership : deleteMember,
      `/workspaces/${workspaceId}/members`,
      {
        method,
        cookie: owner.cookie,
        params: { id: workspaceId },
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({
          userId: member.userId,
          membershipVersion: membership.membershipVersion,
        }),
      },
    );
  }
  function read(caller = owner) {
    return taskRequest(getTask, caller, project.id, { taskId: task.id });
  }
  return {
    owner,
    personal,
    member,
    membership,
    assignee,
    scope,
    project,
    task,
    assign,
    remove: () => changeMembership("DELETE"),
    transfer: () => changeMembership("PATCH"),
    read,
  };
}

// Hold a row that the first writer needs after it locks the Team. Verify both waits
// before releasing the row so the two requests cannot run sequentially by accident.
async function orderedTeamWrites(
  { scope, member }: Awaited<ReturnType<typeof teamAssignmentFixture>>,
  first: () => Promise<Response>,
  second: () => Promise<Response>,
  block: "project" | "membership" = "project",
) {
  const { connection, pid } = await lockTransaction();
  let firstWrite: Promise<Response> | undefined;
  let secondWrite: Promise<Response> | undefined;
  try {
    if (block === "membership") {
      await connection.query(
        'SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId" = $1 AND "userId" = $2 FOR UPDATE',
        [scope.workspaceId, member.userId],
      );
    } else {
      await connection.query('SELECT id FROM "Project" WHERE id = $1 FOR UPDATE', [
        scope.projectId,
      ]);
    }
    firstWrite = first();
    await blockedBy(pid);
    const [writer] = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))`;
    secondWrite = second();
    await blockedBy(writer!.pid);
    await connection.query("COMMIT");
    return await Promise.all([firstWrite, secondWrite]);
  } finally {
    await connection.end();
    await Promise.allSettled([firstWrite, secondWrite]);
  }
}

describe("Member task write ordering", () => {
  it("allows exactly one of two Members to claim the same unassigned task", async () => {
    const fixture = await teamAssignmentFixture();
    const { scope, member, assign, assignee, task } = fixture;
    const { workspaceId } = scope;
    const other = await personalOwner("second@example.com");
    await db.workspaceMember.create({
      data: { workspaceId, userId: other.userId, role: "MEMBER" },
    });
    const [winner, loser] = await orderedTeamWrites(
      fixture,
      () => assign(member.userId, { ...member, workspaceId }),
      () => assign(other.userId, { ...other, workspaceId }),
    );
    expect(winner.status).toBe(200);
    expect((await winner.json()).data).toEqual({ assignee });
    await expectError(loser, 409, "CONFLICT");
    expect(await db.teamTaskAssignment.findMany()).toEqual([
      { ...scope, taskId: task.id, userId: member.userId },
    ]);
  });

  it.each(["claim", "assignment"] as const)(
    "keeps the Owner's assignment when %s runs first",
    async (first) => {
      const fixture = await teamAssignmentFixture();
      const { owner, member, assign, read } = fixture;
      const claim = () => assign(member.userId, { ...member, workspaceId: owner.workspaceId });
      const assignment = () => assign(owner.userId);
      if (first === "claim") {
        const [claimed, assigned] = await orderedTeamWrites(fixture, claim, assignment);
        expect(claimed.status).toBe(200);
        expect(assigned.status).toBe(200);
      } else {
        const [assigned, claimed] = await orderedTeamWrites(fixture, assignment, claim);
        expect(assigned.status).toBe(200);
        await expectError(claimed, 409, "CONFLICT");
      }
      expect((await expectTask(await read(), 200)).assignee?.userId).toBe(owner.userId);
    },
  );

  describe.each(["claim", "create"] as const)("%s and membership removal", (action) => {
    it.each(["write", "removal"] as const)(
      "checks membership when %s runs first",
      async (first) => {
        const fixture = await teamAssignmentFixture();
        const { scope, member, assign, remove, project } = fixture;
        const caller = { ...member, workspaceId: scope.workspaceId };
        const write =
          action === "claim"
            ? () => assign(member.userId, caller)
            : () => create(caller, project.id);
        if (first === "write") {
          const [saved, removed] = await orderedTeamWrites(fixture, write, remove);
          expect(saved.status).toBe(action === "claim" ? 200 : 201);
          expect(removed.status).toBe(200);
        } else {
          const [removed, denied] = await orderedTeamWrites(fixture, remove, write, "membership");
          expect(removed.status).toBe(200);
          await expectError(denied, 404, "WORKSPACE_NOT_FOUND");
        }
        expect(await db.task.count({ where: scope })).toBe(
          action === "create" && first === "write" ? 2 : 1,
        );
        expect(await db.teamTaskAssignment.count()).toBe(0);
      },
    );
  });

  it.each(["claim", "transfer"] as const)(
    "uses the current role when %s runs first",
    async (first) => {
      const fixture = await teamAssignmentFixture();
      const { owner, member, assign, transfer, read } = fixture;
      expect((await assign(owner.userId)).status).toBe(200);
      const claim = () => assign(member.userId, { ...member, workspaceId: owner.workspaceId });
      if (first === "claim") {
        const [claimed, transferred] = await orderedTeamWrites(fixture, claim, transfer);
        await expectError(claimed, 409, "CONFLICT");
        expect(transferred.status).toBe(200);
      } else {
        const [transferred, claimed] = await orderedTeamWrites(
          fixture,
          transfer,
          claim,
          "membership",
        );
        expect(transferred.status).toBe(200);
        expect(claimed.status).toBe(200);
      }
      await expectError(await assign(member.userId, owner), 403, "FORBIDDEN");
      expect((await expectTask(await read(), 200)).assignee?.userId).toBe(
        first === "claim" ? owner.userId : member.userId,
      );
    },
  );

  it("denies a former Owner's pending assignment after transfer", async () => {
    const fixture = await teamAssignmentFixture();
    const { owner, member, assign, transfer, read } = fixture;
    const [transferred, denied] = await orderedTeamWrites(
      fixture,
      transfer,
      () => assign(member.userId, owner),
      "membership",
    );
    expect(transferred.status).toBe(200);
    await expectError(denied, 403, "FORBIDDEN");
    expect((await expectTask(await read(), 200)).assignee).toBeNull();
  });

  it("keeps the Owner's new assignment when the previous assignee tries to release", async () => {
    const fixture = await teamAssignmentFixture();
    const { owner, member, assign, read } = fixture;
    const caller = { ...member, workspaceId: owner.workspaceId };
    expect((await assign(member.userId, caller)).status).toBe(200);
    const [assigned, denied] = await orderedTeamWrites(
      fixture,
      () => assign(owner.userId),
      () => assign(null, caller),
    );
    expect(assigned.status).toBe(200);
    await expectError(denied, 403, "FORBIDDEN");
    expect((await expectTask(await read(), 200)).assignee?.userId).toBe(owner.userId);
  });

  describe.each(["task", "project"] as const)("claim and %s archive", (target) => {
    it.each(["claim", "archive"] as const)(
      "checks the archive state when %s runs first",
      async (first) => {
        const fixture = await teamAssignmentFixture();
        const { owner, member, project, task, assign, read } = fixture;
        const claim = () => assign(member.userId, { ...member, workspaceId: owner.workspaceId });
        const archiveTarget = () =>
          target === "task"
            ? update(owner, project.id, task.id, 0, { archive: true })
            : archive(owner, project);
        if (first === "claim") {
          const [claimed, archived] = await orderedTeamWrites(fixture, claim, archiveTarget);
          expect(claimed.status).toBe(200);
          expect(archived.status).toBe(200);
          expect((await expectTask(await read(), 200)).assignee?.userId).toBe(member.userId);
        } else {
          const [archived, claimed] = await orderedTeamWrites(fixture, archiveTarget, claim);
          expect(archived.status).toBe(200);
          await expectError(claimed, 409, "CONFLICT");
          expect((await expectTask(await read(), 200)).assignee).toBeNull();
        }
      },
    );
  });
});

describe("Team task management", () => {
  it("allows Members to create unassigned tasks and reserves edits, archive and restore for the Owner", async () => {
    const { owner, personal, member, scope, project, task, assign, read } =
      await teamAssignmentFixture();
    const teammate = { ...member, workspaceId: scope.workspaceId };
    const otherTeam = { ...owner, workspaceId: await createTeamWorkspace(db, owner.userId) };
    const sibling = await makeProject(otherTeam);
    for (const caller of [owner, teammate]) {
      const creationKey = randomUUID();
      const created = await expectTask(await create(caller, project.id, { creationKey }), 201);
      expect(created).toMatchObject({ archivedAt: null, assignee: null, revision: 0 });
      await expectError(await create(caller, project.id, { creationKey }), 409, "CONFLICT");
    }
    await expectError(await create(teammate, sibling.id), 404, "NOT_FOUND");
    await expectError(
      await create(teammate, project.id, { userId: member.userId }),
      400,
      "VALIDATION_ERROR",
    );
    expect(await db.teamTaskAssignment.count()).toBe(0);
    expect((await assign(member.userId)).status).toBe(200);

    for (const patch of [
      { title: "Denied" },
      { description: "Denied" },
      { type: "FEATURE" },
      { priority: "HIGH" },
      { status: "DONE" },
      { archive: true },
      { archive: false },
    ]) {
      await expectError(await update(teammate, project.id, task.id, 0, patch), 403, "FORBIDDEN");
    }
    await expectError(
      await update(otherTeam, sibling.id, task.id, 0, { archive: true }),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await update(teammate, project.id, task.id, 0, { status: "DONE", assignee: null }),
      400,
      "VALIDATION_ERROR",
    );
    const edited = await expectTask(
      await update(owner, project.id, task.id, 0, { title: "Edited", priority: "HIGH" }),
      200,
    );
    expect(edited).toMatchObject({ title: "Edited", priority: "HIGH", revision: 1 });
    const archived = await expectTask(
      await update(owner, project.id, task.id, 1, { archive: true }),
      200,
    );
    expect(archived.archivedAt).toEqual(expect.any(String));
    expect(await expectTask(await read(teammate), 200)).toEqual(archived);
    await expectError(await assign(null), 409, "CONFLICT");
    await expectError(await assign(null, teammate), 409, "CONFLICT");
    await expectError(await assign(member.userId, teammate), 409, "CONFLICT");
    await expectError(
      await saveStatus(teammate, project.id, task.id, { revision: 2, status: "DONE" }),
      409,
      "CONFLICT",
    );
    await expectError(
      await update(owner, project.id, task.id, 2, { title: "Denied" }),
      409,
      "CONFLICT",
    );
    await expectError(
      await update(teammate, project.id, task.id, 2, { archive: false }),
      403,
      "FORBIDDEN",
    );
    const restored = await expectTask(
      await update(owner, project.id, task.id, 2, { archive: false }),
      200,
    );
    expect(restored).toMatchObject({
      archivedAt: null,
      revision: 3,
      assignee: { userId: member.userId },
    });
    expect(
      (await saveStatus(teammate, project.id, task.id, { revision: 3, status: "DONE" })).status,
    ).toBe(200);

    const personalProject = await makeProject(personal);
    const personalTask = await expectTask(await create(personal, personalProject.id), 201);
    const personalArchive = await expectTask(
      await update(personal, personalProject.id, personalTask.id, 0, { archive: true }),
      200,
    );
    expect(personalArchive).toEqual({
      ...personalTask,
      archivedAt: expect.any(String),
      revision: 1,
      updatedAt: expect.any(String),
    });
  });
});

describe("Team task assignment", () => {
  it("allows only the Team Owner to select another assignee and keeps Personal writes separate", async () => {
    const { owner, personal, member, assignee, scope, project, task, assign, read } =
      await teamAssignmentFixture();
    const teammate = { ...member, workspaceId: owner.workspaceId };
    const outsider = await personalOwner("outsider@example.com");
    await createTeamWorkspace(db, outsider.userId);
    for (const id of [owner.userId, outsider.userId, randomUUID()]) {
      await expectError(await assign(id, teammate), 403, "FORBIDDEN");
    }
    expect(await db.teamTaskAssignment.count()).toBe(0);
    await expect(
      listTeamTaskAssignees(
        { authMethod: "session", userId: member.userId, sessionId: randomUUID() },
        scope.workspaceId,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expectError(
      await assign(member.userId, { ...outsider, workspaceId: owner.workspaceId }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(await assign(member.userId, personal), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await assign(member.userId, owner, randomUUID()), 404, "NOT_FOUND");
    await expectError(await assign(outsider.userId), 409, "CONFLICT");
    await expect(
      db.teamTaskAssignment.create({
        data: { ...scope, taskId: task.id, userId: outsider.userId },
      }),
    ).rejects.toMatchObject({ code: "P2003" });

    const saved = await assign(assignee.userId);
    expect(saved.status).toBe(200);
    expect((await saved.json()).data).toEqual({ assignee });
    const detail = await read(teammate);
    expect(detail.status).toBe(200);
    expect((await detail.json()).data).toMatchObject({ assignee, revision: task.revision });
    const list = await taskRequest(listTasks, teammate, project.id);
    expect(list.status).toBe(200);
    expect((await list.json()).data).toMatchObject([{ id: task.id, assignee }]);

    expect((await assign(owner.userId)).status).toBe(200);
    expect(await db.teamTaskAssignment.findMany()).toEqual([
      { ...scope, taskId: task.id, userId: owner.userId },
    ]);
    expect((await assign(null)).status).toBe(200);
    expect((await assign(null)).status).toBe(200);
    expect((await (await read()).json()).data.assignee).toBeNull();

    expect((await assign(member.userId)).status).toBe(200);
    await db.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
    await expectError(await assign(null), 409, "CONFLICT");
    await expectError(await assign(null, teammate), 409, "CONFLICT");
    await expectError(await assign(member.userId, teammate), 409, "CONFLICT");
    expect((await (await read(teammate)).json()).data.assignee).toEqual(assignee);
  });

  it("lets a Member claim and release once, with safe retries and no change to task fields", async () => {
    const { owner, scope, project, task, member, assignee, assign, read } =
      await teamAssignmentFixture();
    const caller = { ...member, workspaceId: scope.workspaceId };
    const sibling = await makeProject(owner);
    const other = await expectTask(await create(owner, sibling.id), 201);
    for (const userId of [member.userId, null]) {
      await expectError(await assign(userId, caller, other.id), 404, "NOT_FOUND");
    }
    for (const userId of [member.userId, member.userId.toUpperCase(), null, null]) {
      const response = await assign(userId, caller);
      expect(response.status).toBe(200);
      const expected = userId ? assignee : null;
      expect((await response.json()).data).toEqual({ assignee: expected });
      expect((await expectTask(await read(), 200)).assignee).toEqual(expected);
    }
    await expectError(
      await saveStatus(caller, project.id, task.id, { revision: 0, status: "DONE" }),
      403,
      "FORBIDDEN",
    );
    expect((await assign(owner.userId)).status).toBe(200);
    await expectError(await assign(member.userId, caller), 409, "CONFLICT");
    await expectError(await assign(null, caller), 403, "FORBIDDEN");
    await expectError(await assign(owner.userId, caller), 403, "FORBIDDEN");
    expect((await expectTask(await read(), 200)).assignee?.userId).toBe(owner.userId);
    expect(await db.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual(task);
  });

  it("clears an assignment on removal and does not restore it when the user rejoins", async () => {
    const { scope, member, assign, remove, read } = await teamAssignmentFixture();
    expect((await assign(member.userId)).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect((await (await read()).json()).data.assignee).toBeNull();
    await expectError(await assign(member.userId), 409, "CONFLICT");
    await db.workspaceMember.create({
      data: { workspaceId: scope.workspaceId, userId: member.userId, role: "MEMBER" },
    });
    expect((await (await read()).json()).data.assignee).toBeNull();
  });

  it.each(["leave", "removal"] as const)(
    "clears open assignments and keeps completed attribution after %s",
    async (action) => {
      const { member, membership, assignee, scope, project, task, assign, remove, read, owner } =
        await teamAssignmentFixture();
      const completed = await db.task.create({
        data: {
          ...scope,
          creationKey: randomUUID(),
          title: "Completed task",
          type: "BUG",
          status: "DONE",
        },
      });
      expect((await assign(member.userId)).status).toBe(200);
      expect((await assign(member.userId, owner, completed.id)).status).toBe(200);

      const response =
        action === "removal"
          ? await remove()
          : await apiRequest(leaveTeam, `/workspaces/${scope.workspaceId}/members/self`, {
              method: "DELETE",
              cookie: member.cookie,
              params: { id: scope.workspaceId },
              headers: { origin: BASE_URL, "content-type": "application/json" },
              body: JSON.stringify({ membershipVersion: membership.membershipVersion }),
            });
      expect(response.status).toBe(200);
      expect((await (await read()).json()).data).toMatchObject({
        id: task.id,
        status: "TODO",
        assignee: null,
      });
      expect((await (await read()).json()).data).not.toHaveProperty("completedAssignees");
      const history = await taskRequest(getTask, owner, project.id, { taskId: completed.id });
      expect((await history.json()).data).toMatchObject({
        id: completed.id,
        title: completed.title,
        status: "DONE",
        revision: completed.revision,
        updatedAt: completed.updatedAt.toISOString(),
        assignee: null,
        completedAssignees: [assignee],
      });
      const list = await taskRequest(listTasks, owner, project.id);
      expect((await list.json()).data).toContainEqual(
        expect.objectContaining({
          id: completed.id,
          assignee: null,
          completedAssignees: [assignee],
        }),
      );
      expect(await db.teamTaskAssignment.count({ where: scope })).toBe(0);
      await db.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: member.userId, role: "MEMBER" },
      });
      await expectError(
        await saveStatus({ ...member, workspaceId: scope.workspaceId }, project.id, completed.id, {
          revision: completed.revision,
          status: "TODO",
        }),
        403,
        "FORBIDDEN",
      );
    },
  );

  it("keeps each completed assignee when successive Members leave the same task", async () => {
    const { owner, scope, task, member, assignee, assign, remove, read } =
      await teamAssignmentFixture();
    await db.task.update({ where: { id: task.id }, data: { status: "DONE" } });
    expect((await assign(member.userId)).status).toBe(200);
    expect((await remove()).status).toBe(200);

    const next = await personalOwner("next-assignee@example.com");
    const membership = await db.workspaceMember.create({
      data: { workspaceId: scope.workspaceId, userId: next.userId, role: "MEMBER" },
      include: { user: { select: { name: true } } },
    });
    expect((await assign(next.userId)).status).toBe(200);
    const leave = await apiRequest(leaveTeam, `/workspaces/${scope.workspaceId}/members/self`, {
      method: "DELETE",
      cookie: next.cookie,
      params: { id: scope.workspaceId },
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify({ membershipVersion: membership.membershipVersion }),
    });
    expect(leave.status).toBe(200);
    const result = await read(owner);
    expect((await result.json()).data).toMatchObject({
      assignee: null,
      completedAssignees: [assignee, { userId: next.userId, name: membership.user.name }],
    });
  });

  it.each(["assignment", "removal"] as const)(
    "keeps the task unassigned when %s gets the Team lock first",
    async (first) => {
      const fixture = await teamAssignmentFixture();
      const { member, assign, remove, read } = fixture;
      const assignment = () => assign(member.userId);
      if (first === "assignment") {
        const [saved, removed] = await orderedTeamWrites(fixture, assignment, remove);
        expect(saved.status).toBe(200);
        expect(removed.status).toBe(200);
      } else {
        const [removed, denied] = await orderedTeamWrites(
          fixture,
          remove,
          assignment,
          "membership",
        );
        expect(removed.status).toBe(200);
        await expectError(denied, 409, "CONFLICT");
      }
      expect((await expectTask(await read(), 200)).assignee).toBeNull();
      expect(await db.teamTaskAssignment.count()).toBe(0);
    },
  );
});

function saveStatus(caller: Owner, projectId: string, taskId: string, body: object) {
  return apiRequest(
    patchTaskStatus,
    `${projectPath(caller.workspaceId, projectId)}/tasks/${taskId}/status`,
    {
      method: "PATCH",
      cookie: caller.cookie,
      params: { id: caller.workspaceId, projectId, taskId },
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

describe("Team task status", () => {
  it("allows the owner and current assignee to change only the status", async () => {
    const { owner, member, assignee, scope, project, task, assign, remove } =
      await teamAssignmentFixture();
    const teammate = { ...member, workspaceId: scope.workspaceId };
    const save = (caller: Owner, revision: number, status: string) =>
      saveStatus(caller, project.id, task.id, { revision, status });

    await expectError(await save(teammate, 0, "DONE"), 403, "FORBIDDEN");
    expect(await expectTask(await save(owner, 0, "IN_PROGRESS"), 200)).toMatchObject({
      status: "IN_PROGRESS",
      revision: 1,
      assignee: null,
    });
    expect((await assign(member.userId, teammate)).status).toBe(200);
    await expectError(await save(teammate, 0, "DONE"), 409, "CONFLICT");
    const saved = await expectTask(await save(teammate, 1, "DONE"), 200);
    expect(saved).toMatchObject({ status: "DONE", revision: 2, assignee });
    expect(await expectTask(await save(teammate, 2, "DONE"), 200)).toEqual(saved);
    expect(await db.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual({
      ...task,
      status: "DONE",
      revision: 2,
      updatedAt: new Date(saved.updatedAt),
    });

    expect((await assign(null)).status).toBe(200);
    await expectError(await save(teammate, 2, "TODO"), 403, "FORBIDDEN");
    expect((await assign(member.userId)).status).toBe(200);
    expect((await remove()).status).toBe(200);
    await expectError(await save(teammate, 2, "TODO"), 404, "WORKSPACE_NOT_FOUND");
  });

  it("rejects archived projects, invalid statuses, and extra fields", async () => {
    const { owner, member, scope, project, task, assign } = await teamAssignmentFixture();
    const teammate = { ...member, workspaceId: scope.workspaceId };
    for (const body of [
      { revision: 0, status: "BLOCKED" },
      { revision: 0 },
      { revision: 0, status: "DONE", title: "New title" },
    ]) {
      await expectError(
        await saveStatus(owner, project.id, task.id, body),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect((await assign(member.userId)).status).toBe(200);
    await db.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
    for (const caller of [owner, teammate]) {
      await expectError(
        await saveStatus(caller, project.id, task.id, { revision: 0, status: "DONE" }),
        409,
        "CONFLICT",
      );
    }
    expect(await db.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual(task);
  });

  it("keeps the existing Personal task edit route", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const task = await expectTask(await create(owner, project.id), 201);
    await expectError(
      await saveStatus(owner, project.id, task.id, { revision: 0, status: "DONE" }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    expect(
      await expectTask(
        await update(owner, project.id, task.id, 0, { status: "DONE", title: "Personal task" }),
        200,
      ),
    ).toMatchObject({ status: "DONE", title: "Personal task", revision: 1 });
  });

  it("checks the assignment again when an assignment change holds the Team lock", async () => {
    const { owner, member, scope, project, task, assign } = await teamAssignmentFixture();
    const teammate = { ...member, workspaceId: owner.workspaceId };
    expect((await assign(member.userId)).status).toBe(200);
    const { connection, pid } = await lockTransaction();
    let clearing: Promise<Response> | undefined;
    let saving: Promise<Response> | undefined;
    try {
      await connection.query('SELECT id FROM "Project" WHERE id = $1 FOR UPDATE', [
        scope.projectId,
      ]);
      clearing = assign(null);
      await blockedBy(pid);
      const [writer] = await db.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))`;
      expect(writer).toBeDefined();
      saving = saveStatus(teammate, project.id, task.id, { revision: 0, status: "DONE" });
      await blockedBy(writer!.pid);
      await connection.query("COMMIT");
      expect((await clearing).status).toBe(200);
      await expectError(await saving, 403, "FORBIDDEN");
      expect(await db.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual(task);
    } finally {
      await connection.end();
      await Promise.all([clearing, saving]);
    }
  });
});

describe("project archive and task write ordering", () => {
  it("rejects a task creation after the archive commits", { timeout: 20_000 }, async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const { connection, pid } = await lockTransaction();
    let writing: Promise<Response> | undefined;
    try {
      await connection.query(
        'UPDATE "Project" SET "archivedAt" = now(), "revision" = "revision" + 1 WHERE id = $1 AND "workspaceId" = $2',
        [project.id, owner.workspaceId],
      );
      writing = create(owner, project.id);
      await blockedBy(pid);
      await connection.query("COMMIT");
      await expectError(await writing, 409, "CONFLICT");
      expect(await db.task.count()).toBe(0);
    } finally {
      await connection.end();
      await writing;
    }
  });

  it(
    "allows a task edit to commit first and retains the saved values after archive",
    { timeout: 20_000 },
    async () => {
      const owner = await personalOwner();
      const project = await makeProject(owner, true);
      const rates = await readRates(project.id);
      const task = await expectTask(await create(owner, project.id), 201);
      const { connection, pid } = await lockTransaction();
      let writing: Promise<Response> | undefined;
      let archiving: Promise<Response> | undefined;
      try {
        await connection.query('SELECT id FROM "Task" WHERE id = $1 FOR UPDATE', [task.id]);
        writing = update(owner, project.id, task.id, 0, {
          title: "Just before archive",
          status: "DONE",
        });
        await blockedBy(pid);
        const [writer] = await db.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_stat_activity
        WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))`;
        expect(writer).toBeDefined();
        archiving = archive(owner, project);
        await blockedBy(writer!.pid);
        await connection.query("COMMIT");
        const saved = await expectTask(await writing, 200);
        expect(saved).toMatchObject({ title: "Just before archive", status: "DONE", revision: 1 });
        expect((await archiving).status).toBe(200);
        expect(
          await expectTask(await taskRequest(getTask, owner, project.id, { taskId: task.id }), 200),
        ).toEqual(saved);
        await expectError(
          await update(owner, project.id, task.id, saved.revision, { status: "TODO" }),
          409,
          "CONFLICT",
        );
        await expectError(await create(owner, project.id), 409, "CONFLICT");
        expect(await db.project.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({
          revision: project.revision + 1,
          archivedAt: expect.any(Date),
        });
        expect(await readRates(project.id)).toEqual(rates);
      } finally {
        await connection.end();
        await Promise.allSettled([writing, archiving]);
      }
    },
  );
});
