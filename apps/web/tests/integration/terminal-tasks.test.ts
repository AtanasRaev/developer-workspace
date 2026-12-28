import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST as issueToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { DELETE as revokeToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/[tokenId]/route";
import {
  GET as listTasks,
  POST as createTask,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import {
  GET as getTask,
  PATCH as updateTask,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { GET as readTimer, PATCH as changeTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getTask as readTask, listTasks as readTasks } from "@/modules/tasks";
import { authenticateTaskReadToken } from "@/modules/terminal-tokens";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { getDb } from "@/lib/db";
import { apiRequest, type ApiRequestOptions } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const origin = { origin: BASE_URL, "content-type": "application/json" };
const taskTokenBody = { purpose: "TASK_READ" };
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function projectFixture(email: string) {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const createProject = (name: string) =>
    db.project.create({ data: { workspaceId: id, name, creationKey: randomUUID() } });
  const project = await createProject("Mapped project");
  const other = await createProject("Unmapped project");
  return { id, userId, cookie, projectId: project.id, otherProjectId: other.id };
}

type ProjectScope = { id: string; projectId: string };
const path = ({ id, projectId }: ProjectScope) => `/workspaces/${id}/projects/${projectId}`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function issue(scope: ProjectScope, cookie: string, body: object = taskTokenBody) {
  return apiRequest(issueToken, `${path(scope)}/terminal-tokens`, {
    params: { id: scope.id, projectId: scope.projectId },
    method: "POST",
    cookie,
    headers: origin,
    body: JSON.stringify(body),
  });
}

async function credential(scope: ProjectScope, cookie: string, body: object = taskTokenBody) {
  const response = await issue(scope, cookie, body);
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data as { id: string; token: string };
}

function list(scope: ProjectScope, token: string, query = "", options: ApiRequestOptions = {}) {
  return apiRequest(listTasks, `${path(scope)}/tasks${query}`, {
    params: { id: scope.id, projectId: scope.projectId },
    headers: bearer(token),
    ...options,
  });
}

function detail(scope: ProjectScope, taskId: string, token: string) {
  return apiRequest(getTask, `${path(scope)}/tasks/${taskId}`, {
    params: { id: scope.id, projectId: scope.projectId, taskId },
    headers: bearer(token),
  });
}

function seedTask({ id, projectId }: ProjectScope, title: string) {
  return db.task.create({
    data: {
      workspaceId: id,
      projectId,
      title,
      type: "FEATURE",
      description: "Synthetic description",
      creationKey: randomUUID(),
    },
  });
}

describe("terminal task reads", () => {
  it("scopes the list, detail and cursor to one project and reads it after archive", async () => {
    const owner = await projectFixture("cli-tasks@example.com");
    const foreign = await projectFixture("cli-tasks-foreign@example.com");
    const other = { id: owner.id, projectId: owner.otherProjectId };
    const { token } = await credential(owner, owner.cookie);
    expect(await (await list(owner, token)).json()).toEqual({
      data: [],
      pagination: { nextCursor: null },
    });

    const tasks = await Promise.all(
      Array.from({ length: 21 }, (_, index) => seedTask(owner, `Task ${index}`)),
    );
    const otherTask = await seedTask(other, "Private task");
    const foreignTask = await seedTask(foreign, "Foreign task");
    const page = await list(owner, token);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("set-cookie")).toBeNull();
    const first = await page.json();
    expect(first.data).toHaveLength(20);
    const second = await (
      await list(owner, token, `?cursor=${first.pagination.nextCursor}`)
    ).json();
    expect(second.data).toHaveLength(1);
    expect(second.pagination.nextCursor).toBeNull();
    expect([...first.data, ...second.data].map((task) => task.id).sort()).toEqual(
      tasks.map(({ id }) => id).sort(),
    );
    expect(await (await detail(owner, tasks[0]!.id, token)).json()).toMatchObject({
      data: { id: tasks[0]!.id, title: tasks[0]!.title, description: "Synthetic description" },
    });
    for (const task of [otherTask, foreignTask]) {
      expect((await detail(owner, task.id, token)).status).toBe(404);
      expect(
        (await list(owner, token, `?cursor=${Buffer.from(task.id).toString("base64url")}`)).status,
      ).toBe(400);
    }
    expect((await list(owner, token, "?cursor=invalid")).status).toBe(400);
    expect((await list(other, token, "?cursor=invalid")).status).toBe(404);
    expect((await list(foreign, token)).status).toBe(404);
    expect((await detail(other, otherTask.id, token)).status).toBe(404);

    await db.project.update({ where: { id: owner.projectId }, data: { archivedAt: new Date() } });
    expect((await list(owner, token)).status).toBe(200);
    expect((await detail(owner, tasks[0]!.id, token)).status).toBe(200);
    expect((await issue(owner, owner.cookie)).status).toBe(409);
  });

  it("refuses task tokens after restore even if authentication finished before restore", async () => {
    const owner = await projectFixture("restore@example.com");
    const { id, projectId, cookie } = owner;
    const task = await seedTask(owner, "Task");
    const { token } = await credential(owner, cookie);
    await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    const principal = await authenticateTaskReadToken(`Bearer ${token}`);
    const restore = await apiRequest(patchProject, path(owner), {
      params: { id, projectId },
      method: "PATCH",
      cookie,
      headers: origin,
      body: JSON.stringify({ revision: 0, archive: false }),
    });
    expect(restore.status).toBe(200);
    expect((await list(owner, token)).status).toBe(401);
    await expect(readTasks(principal, id, projectId, {})).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    await expect(readTask(principal, id, projectId, task.id)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    const fresh = await credential(owner, cookie);
    expect((await list(owner, fresh.token)).status).toBe(200);
  });

  it("shows Personal archive dates to a task token but rejects archive and restore", async () => {
    const owner = await projectFixture("cli-tasks@example.com");
    const { token } = await credential(owner, owner.cookie);
    const task = await seedTask(owner, "Read only");
    for (const archivedAt of [null, new Date()]) {
      await db.task.update({ where: { id: task.id }, data: { archivedAt } });
      const expected = { id: task.id, archivedAt: archivedAt?.toISOString() ?? null };
      expect((await (await list(owner, token)).json()).data).toMatchObject([expected]);
      expect((await (await detail(owner, task.id, token)).json()).data).toMatchObject(expected);
      expect(
        (
          await apiRequest(updateTask, `${path(owner)}/tasks/${task.id}`, {
            method: "PATCH",
            headers: { ...origin, ...bearer(token) },
            params: { id: owner.id, projectId: owner.projectId, taskId: task.id },
            body: JSON.stringify({ revision: task.revision, archive: archivedAt === null }),
          })
        ).status,
      ).toBe(401);
    }
  });

  it("requires a current owner with a task token and keeps timer and browser permissions separate", async () => {
    const owner = await projectFixture("cli-tasks@example.com");
    const otherOwner = await projectFixture("cli-tasks-foreign@example.com");
    const task = await seedTask(owner, "Existing task");
    const { id: tokenId, token } = await credential(owner, owner.cookie);
    const timer = await credential(owner, owner.cookie, {});
    const control = await credential(owner, owner.cookie, { control: true });
    expect(token.startsWith("dwsq_")).toBe(true);
    expect(timer.token.startsWith("dwst_")).toBe(true);
    expect((await issue(owner, otherOwner.cookie)).status).toBe(404);
    expect((await issue(owner, owner.cookie, { ...taskTokenBody, control: true })).status).toBe(
      400,
    );
    const stored = await db.projectTerminalToken.findUniqueOrThrow({ where: { id: tokenId } });
    expect(stored).toMatchObject({
      digest: Uint8Array.from(createHash("sha256").update(token).digest()),
      purpose: "TASK_READ",
      control: false,
    });
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(30 * 86_400_000);
    for (const wrongToken of [
      timer.token,
      control.token,
      token.replace(/^dwsq_/, "dwst_"),
      "invalid",
    ]) {
      expect((await list(owner, wrongToken)).status).toBe(401);
      expect((await detail(owner, task.id, wrongToken)).status).toBe(401);
    }
    expect((await list(owner, token, "", { cookie: owner.cookie })).status).toBe(400);
    expect((await list(owner, "invalid", "", { cookie: owner.cookie })).status).toBe(400);
    expect((await list(owner, token, "", { headers: {}, cookie: owner.cookie })).status).toBe(200);
    const timerPath = `/workspaces/${owner.id}/timer?projectId=${owner.projectId}`;
    const timerOptions = { params: { id: owner.id }, headers: bearer(token) };
    expect((await apiRequest(readTimer, timerPath, timerOptions)).status).toBe(401);
    expect(
      (await apiRequest(changeTimer, timerPath, { ...timerOptions, method: "PATCH" })).status,
    ).toBe(401);
    expect(
      (await apiRequest(readTimer, timerPath, { ...timerOptions, headers: bearer(timer.token) }))
        .status,
    ).toBe(200);
    const taskOptions = {
      params: { id: owner.id, projectId: owner.projectId },
      headers: { ...origin, ...bearer(token) },
    };
    expect(
      (await apiRequest(createTask, `${path(owner)}/tasks`, { ...taskOptions, method: "POST" }))
        .status,
    ).toBe(401);
    expect(
      (
        await apiRequest(updateTask, `${path(owner)}/tasks/${task.id}`, {
          ...taskOptions,
          params: { ...taskOptions.params, taskId: task.id },
          method: "PATCH",
        })
      ).status,
    ).toBe(401);

    const expired = await credential(owner, owner.cookie);
    const expiresAt = new Date(Date.now() - 86_400_000);
    await db.projectTerminalToken.update({
      where: { id: expired.id },
      data: { expiresAt, createdAt: new Date(+expiresAt - 30 * 86_400_000) },
    });
    expect((await list(owner, expired.token)).status).toBe(401);
    expect(
      (
        await apiRequest(revokeToken, `${path(owner)}/terminal-tokens/${tokenId}`, {
          params: { id: owner.id, projectId: owner.projectId, tokenId },
          headers: origin,
          method: "DELETE",
          body: "{}",
          cookie: owner.cookie,
        })
      ).status,
    ).toBe(200);
    expect((await list(owner, token)).status).toBe(401);
    const stillValid = await credential(owner, owner.cookie);
    await db.workspaceMember.deleteMany({ where: { workspaceId: owner.id, userId: owner.userId } });
    const captured = captureLogs();
    try {
      expect((await list(owner, stillValid.token, "?cursor=invalid")).status).toBe(404);
      expect((await detail(owner, task.id, stillValid.token)).status).toBe(404);
      expect(captured.text()).not.toContain(stillValid.token);
    } finally {
      captured.restore();
    }
  });
});
