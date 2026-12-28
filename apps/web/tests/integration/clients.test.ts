import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, expect, it } from "vitest";
import { PATCH as renameClient } from "@/app/api/v1/workspaces/[id]/clients/[clientId]/route";
import {
  GET as listClients,
  POST as createClient,
} from "@/app/api/v1/workspaces/[id]/clients/route";
import {
  GET as getProject,
  PATCH as patchProject,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as listProjects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { getDb, poolConfig } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function workspaceRequests(id: string, cookie?: string) {
  const clients = `/workspaces/${id}/clients`;
  const projects = `/workspaces/${id}/projects`;
  const headers = { origin: BASE_URL, "content-type": "application/json" };
  return {
    list: (query = "") => apiRequest(listClients, clients + query, { cookie, params: { id } }),
    create: (name: string) =>
      apiRequest(createClient, clients, {
        method: "POST",
        cookie,
        params: { id },
        headers,
        body: JSON.stringify({ name }),
      }),
    rename: (clientId: string, name: string) =>
      apiRequest(renameClient, `${clients}/${clientId}`, {
        method: "PATCH",
        cookie,
        params: { id, clientId },
        headers,
        body: JSON.stringify({ name }),
      }),
    detail: (projectId: string) =>
      apiRequest(getProject, `${projects}/${projectId}`, { cookie, params: { id, projectId } }),
    projects: () => apiRequest(listProjects, projects, { cookie, params: { id } }),
    assign: (projectId: string, revision: number, clientId: string | null) =>
      apiRequest(patchProject, `${projects}/${projectId}`, {
        method: "PATCH",
        cookie,
        params: { id, projectId },
        headers,
        body: JSON.stringify({ revision, clientId }),
      }),
  };
}

async function seedProject(workspaceId: string) {
  return db.project.create({
    data: { workspaceId, name: "Release tools", creationKey: randomUUID() },
  });
}

async function read(response: Response, status = 200) {
  expect(response.status).toBe(status);
  return (await response.json()).data;
}

async function rejected(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect((await response.json()).error.code).toBe(code);
}

it.each(["PERSONAL", "TEAM"] as const)(
  "manages clients and assignments as the %s owner",
  async (type) => {
    const owner = await createSignedInUser(db, "owner@example.com");
    const workspaceId =
      type === "TEAM"
        ? await createTeamWorkspace(db, owner.userId)
        : (await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId, type } })).id;
    const api = workspaceRequests(workspaceId, owner.cookie);
    const project = await seedProject(workspaceId);
    expect(await read(await api.list())).toEqual([]);
    expect(await read(await api.detail(project.id))).toMatchObject({ clientId: null, revision: 0 });

    const client = await read(await api.create("  First client  "), 201);
    expect(client).toEqual({ id: expect.any(String), name: "First client" });
    expect(await read(await api.assign(project.id, 0, client.id))).toMatchObject({ revision: 1 });
    expect(await read(await api.assign(project.id, 1, client.id))).toMatchObject({ revision: 1 });
    const mixedCaseId = client.id.replace(/[a-f]/, (letter: string) => letter.toUpperCase());
    expect(await read(await api.assign(project.id, 1, mixedCaseId))).toMatchObject({
      revision: 1,
    });
    await rejected(await api.assign(project.id, 0, null), 409, "CONFLICT");

    expect(await read(await api.rename(client.id, "Renamed client"))).toEqual({
      id: client.id,
      name: "Renamed client",
    });
    expect(await read(await api.list())).toEqual([{ id: client.id, name: "Renamed client" }]);
    expect(await read(await api.detail(project.id))).toMatchObject({
      clientId: client.id,
      revision: 1,
    });
    expect(await read(await api.assign(project.id, 1, null))).toMatchObject({ revision: 2 });
    expect(await read(await api.detail(project.id))).toMatchObject({ clientId: null, revision: 2 });
    await db.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
    await rejected(await api.assign(project.id, 2, client.id), 409, "CONFLICT");
  },
);

it("keeps client records and project assignments private to the actual workspace owner", async () => {
  const owner = await createSignedInUser(db, "owner@example.com");
  const member = await createSignedInUser(db, "member@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const ownerApi = workspaceRequests(workspaceId, owner.cookie);
  const project = await seedProject(workspaceId);
  const client = await read(await ownerApi.create("Private client"), 201);
  await read(await ownerApi.assign(project.id, 0, client.id));

  const anonymous = workspaceRequests(workspaceId);
  await rejected(await anonymous.list(), 401, "UNAUTHENTICATED");
  await rejected(await anonymous.create(""), 401, "UNAUTHENTICATED");
  await rejected(await anonymous.rename(client.id, ""), 401, "UNAUTHENTICATED");
  await rejected(await anonymous.assign(project.id, 1, null), 401, "UNAUTHENTICATED");

  const memberApi = workspaceRequests(workspaceId, member.cookie);
  await rejected(await memberApi.list(), 403, "FORBIDDEN");
  await rejected(await memberApi.create("Other"), 403, "FORBIDDEN");
  await rejected(await memberApi.rename(client.id, "Other"), 403, "FORBIDDEN");
  await rejected(await memberApi.assign(project.id, 1, null), 403, "FORBIDDEN");
  const visibleProject = {
    createdAt: project.createdAt.toISOString(),
    id: project.id,
    name: project.name,
    color: null,
    icon: null,
    revision: 1,
    archivedAt: null,
  };
  expect(await read(await memberApi.detail(project.id))).toEqual(visibleProject);
  expect(await read(await memberApi.projects())).toEqual([
    {
      ...visibleProject,
      repository: null,
      updatedAt: (
        await db.project.findUniqueOrThrow({ where: { id: project.id } })
      ).updatedAt.toISOString(),
      taskStatusCounts: { TODO: 0, IN_PROGRESS: 0, DONE: 0 },
    },
  ]);
});

it("rejects foreign IDs in the API and in a direct database update", async () => {
  const owner = await createSignedInUser(db, "owner@example.com");
  const other = await createSignedInUser(db, "other@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId);
  const otherId = await createTeamWorkspace(db, other.userId);
  const api = workspaceRequests(workspaceId, owner.cookie);
  const foreignApi = workspaceRequests(otherId, other.cookie);
  const foreign = await read(await foreignApi.create("Other client"), 201);
  const local = await read(await api.create("Local client"), 201);
  const project = await seedProject(workspaceId);
  const foreignProject = await seedProject(otherId);

  await rejected(await workspaceRequests(otherId, owner.cookie).list(), 404, "WORKSPACE_NOT_FOUND");
  await rejected(await api.rename(foreign.id, "Wrong workspace"), 404, "NOT_FOUND");
  await rejected(await api.assign(project.id, 0, foreign.id), 404, "NOT_FOUND");
  await rejected(await api.assign(foreignProject.id, 0, local.id), 404, "NOT_FOUND");
  const connection = new pg.Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await connection.connect();
  try {
    await expect(
      connection.query('UPDATE "Project" SET "clientId" = $1 WHERE id = $2', [
        foreign.id,
        project.id,
      ]),
    ).rejects.toMatchObject({ code: "23503", constraint: "Project_workspaceId_clientId_fkey" });
  } finally {
    await connection.end();
  }
  expect(await read(await api.detail(project.id))).toMatchObject({ clientId: null, revision: 0 });
  expect(await read(await foreignApi.list())).toEqual([foreign]);
});

it("rejects invalid client names on create and rename", async () => {
  const owner = await createSignedInUser(db, "owner@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId);
  const api = workspaceRequests(workspaceId, owner.cookie);
  const createName = "😀".repeat(100);
  const renameName = "🙂".repeat(100);
  const client = await read(await api.create(` ${createName} `), 201);
  expect(client.name).toBe(createName);
  expect(await read(await api.rename(client.id, ` ${renameName} `))).toEqual({
    id: client.id,
    name: renameName,
  });
  for (const name of ["", " \t ", "A".repeat(201), `${createName}a`, "A\u0000B", "\ud800"]) {
    await rejected(await api.create(name), 400, "VALIDATION_ERROR");
    await rejected(await api.rename(client.id, name), 400, "VALIDATION_ERROR");
  }
  expect(await read(await api.list())).toEqual([{ id: client.id, name: renameName }]);
});

it("pages clients in name and ID order and rejects a different workspace cursor", async () => {
  const owner = await createSignedInUser(db, "owner@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId);
  const otherId = await createTeamWorkspace(db, owner.userId);
  const api = workspaceRequests(workspaceId, owner.cookie);
  const foreignApi = workspaceRequests(otherId, owner.cookie);
  await read(await api.create("Beta"), 201);
  await read(await api.create("Alpha"), 201);
  await read(await api.create("Alpha"), 201);
  const full = await read(await api.list());
  expect(full.map(({ name }: { name: string }) => name)).toEqual(["Alpha", "Alpha", "Beta"]);
  for (const limit of [1, 2]) {
    const response = await api.list(`?limit=${limit}`);
    expect(response.status).toBe(200);
    const first = await response.json();
    expect(first.data).toEqual(full.slice(0, limit));
    const remaining = `?cursor=${first.pagination.nextCursor}`;
    const second = await api.list(remaining);
    expect(await second.json()).toEqual({
      data: full.slice(limit),
      pagination: { nextCursor: null },
    });
    await rejected(await foreignApi.list(remaining), 400, "VALIDATION_ERROR");
  }
});
