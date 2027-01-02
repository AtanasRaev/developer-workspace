import { randomUUID } from "node:crypto";
import { SearchProjectsInput, type ProjectSearch } from "@devws/contracts";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as connection } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { GET as list } from "@/app/api/v1/workspaces/[id]/projects/route";
import { GET, POST } from "@/app/api/v1/workspaces/[id]/projects/search/route";
import { PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { getDb } from "@/lib/db";
import { searchProjects } from "@/modules/projects";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { API_BASE_URL, apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { fakeApp } from "../setup/github-app";
import { configureGitHubPilot } from "../setup/github-pilot";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
const headers = { origin: BASE_URL, "content-type": "application/json" };
const path = (id: string) => `/workspaces/${id}/projects`;
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(() => db.$disconnect());

async function personal() {
  const owner = await createSignedInUser(db, "owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  return { ...owner, id };
}
function project(workspaceId: string, name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}
function request(
  id: string,
  cookie: string | undefined,
  body: unknown = {},
  requestHeaders: Record<string, string> = headers,
) {
  return apiRequest(
    (req, ctx) => {
      expect(req.url).toBe(API_BASE_URL + path(id) + "/search");
      return POST(req, ctx);
    },
    path(id) + "/search",
    { cookie, params: { id }, method: "POST", headers: requestHeaders, body: JSON.stringify(body) },
  );
}
async function data(res: Response) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return body.data;
}
async function search(id: string, cookie: string, body: object = {}): Promise<ProjectSearch> {
  return data(await request(id, cookie, body));
}
async function compare(
  id: string,
  projectId: string,
  cookie: string,
  status: string,
  archived = false,
) {
  const page = await data(
    await apiRequest(connection, path(id) + "/" + projectId + "/github-repository", {
      cookie,
      params: { id, projectId },
    }),
  );
  expect(page.status).toBe(status);
  const expected =
    status === "disconnected"
      ? null
      : { name: page.name, status: status === "verified" ? "connected" : "needs_attention" };
  const rows = await data(
    await apiRequest(list, path(id) + "?archived=" + archived, { cookie, params: { id } }),
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].repository).toStrictEqual(expected);
  const result = await search(id, cookie, {
    archived: archived ? "only" : "exclude",
    text: page.name?.toUpperCase(),
  });
  expect(result).toStrictEqual({ items: rows, nextCursor: null, total: 1 });
  return page;
}

it("matches the project page for Team roles, loss, config changes, archive, transfer and removal", async () => {
  const owner = await personal();
  const member = await createSignedInUser(db, "member@example.com");
  const viewer = await createSignedInUser(db, "viewer@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
    { userId: viewer.userId, role: "VIEWER" },
  ]);
  const { id: projectId } = await project(id, "Release");
  const server = fakeApp();
  const slot = savedConnection(id, projectId, owner.userId);
  await db.projectGitHubRepository.create({
    data: { ...slot, ...sharingConfirmation(owner.userId) },
  });
  const check = async (status: string, archived = false) => {
    for (const { cookie } of [owner, member, viewer]) {
      const page = await compare(id, projectId, cookie, status, archived);
      expect(page.name).toBe(slot.name);
    }
  };
  await check("verified");
  vi.stubEnv("GITHUB_APP_ID", "12");
  await check("binding_changed");
  vi.stubEnv("GITHUB_APP_ID", slot.appId);
  await db.projectGitHubRepository.updateMany({
    data: { accessLost: true, url: null, lossReason: "role_lost" },
  });
  await check("access_lost");
  await db.projectGitHubRepository.updateMany({
    data: { accessLost: false, url: slot.url, lossReason: null },
  });
  await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
  await check("verified", true);
  expect(await search(id, member.cookie)).toEqual({ items: [], total: 0, nextCursor: null });
  const { membershipVersion } = await db.workspaceMember.findFirstOrThrow({
    where: { workspaceId: id, userId: member.userId },
  });
  await data(
    await apiRequest(transfer, `/workspaces/${id}/members`, {
      method: "PATCH",
      cookie: owner.cookie,
      headers,
      params: { id },
      body: JSON.stringify({ userId: member.userId, membershipVersion }),
    }),
  );
  await check("access_lost", true);
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: id, userId: owner.userId } },
  });
  expect((await request(id, owner.cookie, { text: slot.name, archived: "include" })).status).toBe(
    404,
  );
  await compare(id, projectId, member.cookie, "disconnected", true);
  expect((await search(id, member.cookie, { text: slot.name, archived: "include" })).total).toBe(0);
  expect((await request(owner.id, member.cookie)).status).toBe(404);
  expect(await search(owner.id, owner.cookie, { text: slot.name, archived: "include" })).toEqual({
    items: [],
    total: 0,
    nextCursor: null,
  });
  expect(server.calls).not.toHaveBeenCalled();
});

it("uses the Personal pilot state and excludes manual links and names the project page hides", async () => {
  const { id, cookie } = await personal();
  const { id: projectId } = await project(id, "Release");
  const scope = { workspaceId: id, projectId };
  await db.projectRepositoryLink.create({
    data: {
      ...scope,
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
      url: "https://github.com/example/manual",
    },
  });
  await compare(id, projectId, cookie, "disconnected");
  expect((await search(id, cookie, { text: "manual" })).total).toBe(0);
  configureGitHubPilot(id);
  const name = "Synthetic/Repo_Name";
  await db.projectGitHubRepository.create({
    data: {
      ...scope,
      revision: 1,
      binding: getGitHubPilot(id)!.fingerprint,
      repositoryId: "44",
      name,
      url: "https://github.com/" + name,
      verifiedAt: new Date(),
    },
  });
  await compare(id, projectId, cookie, "verified");
  expect((await search(id, cookie, { text: "o_n" })).total).toBe(1);
  configureGitHubPilot(id, { installationId: 55 });
  await compare(id, projectId, cookie, "binding_changed");
  await db.projectGitHubRepository.updateMany({ data: { name: "Hidden/.." } });
  expect((await compare(id, projectId, cookie, "binding_changed")).name).toBeNull();
  expect(await search(id, cookie, { text: "Hidden" })).toEqual({
    items: [],
    total: 0,
    nextCursor: null,
  });
});

it("matches literal project text with shared case folding and never searches client names", async () => {
  const owner = await personal();
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const { id: clientId } = await db.client.create({
    data: { workspaceId: id, name: "Confidential" },
  });
  const target = await project(id, "Übung ΣΟΣΑ x% y_");
  await project(id, "Decoy xx yy");
  await db.project.update({
    where: { id: target.id },
    data: { clientId, color: "purple", icon: "layers" },
  });
  for (const { cookie } of [owner, member]) {
    for (const text of [" üB ", "σος", "σοσ", "x%", "y_"]) {
      const hits = await search(id, cookie, { text });
      expect(hits.total).toBe(1);
      expect(hits.items).toMatchObject([{ id: target.id, color: "purple", icon: "layers" }]);
      expect(hits.items[0]).not.toHaveProperty("clientId");
      expect(hits.items[0]).not.toHaveProperty("budget");
    }
    expect(await search(id, cookie, { text: "confidential" })).toEqual({
      items: [],
      total: 0,
      nextCursor: null,
    });
  }
});

it("orders ties by ID with limit one for every sort and binds all cursor inputs", async () => {
  const owner = await personal();
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()].sort();
  const time = (n: number) => new Date(1700000000000 + n);
  await db.project.createMany({
    data: ["beta", "BETA", "Alpha", "Zebra"].map((name, i) => ({
      id: ids[i]!,
      workspaceId: id,
      creationKey: randomUUID(),
      name,
      createdAt: time(i === 2 ? 3 : 1),
      updatedAt: time(i === 3 ? 5 : 3),
    })),
  });
  for (const [sort, indices] of Object.entries({
    newest: [2, 3, 1, 0],
    oldest: [0, 1, 3, 2],
    updated: [3, 2, 1, 0],
    name: [2, 0, 1, 3],
    "-name": [3, 1, 0, 2],
  })) {
    let cursor: string | undefined;
    for (const [i, index] of indices.entries()) {
      const page: ProjectSearch = await search(id, owner.cookie, { sort, limit: 1, cursor });
      expect(
        page.items.map((row) => row.id),
        sort,
      ).toEqual([ids[index]]);
      if (i === 0) expect(page.total).toBe(4);
      else expect(page).not.toHaveProperty("total");
      expect(page.nextCursor === null).toBe(i === 3);
      cursor = page.nextCursor ?? undefined;
    }
  }
  expect((await search(id, owner.cookie)).items[0]?.id).toBe(ids[2]);
  const body = { limit: 1, sort: "name", text: "et" };
  const { nextCursor: cursor } = await search(id, owner.cookie, body);
  expect(cursor).toBeTruthy();
  for (const changes of [
    { limit: 2 },
    { archived: "include" },
    { sort: "-name" },
    { filter: "no-repository" },
    { text: "be" },
    { cursor: cursor + "x" },
  ]) {
    expect((await request(id, owner.cookie, { ...body, cursor, ...changes })).status).toBe(400);
  }
  expect((await request(id, member.cookie, { ...body, cursor })).status).toBe(400);
  expect((await request(owner.id, owner.cookie, { ...body, cursor })).status).toBe(400);
});

it("uses the fixed name collation and accepts a full length folded position", async () => {
  const { id, cookie } = await personal();
  const names = [
    "Äpfel",
    "Boden",
    ...Array.from({ length: 47 }, (_, i) => "Item " + i),
    "界".repeat(200),
    "語",
  ];
  await db.project.createMany({
    data: names.map((name) => ({ workspaceId: id, name, creationKey: randomUUID() })),
  });
  const first = await search(id, cookie, { sort: "name" });
  expect(first.total).toBe(51);
  expect(first.items).toHaveLength(50);
  expect(first.items.slice(0, 2).map((item) => item.name)).toEqual(["Äpfel", "Boden"]);
  expect(first.items.at(-1)?.name).toBe(names[49]);
  const last = await search(id, cookie, { sort: "name", cursor: first.nextCursor, limit: 50 });
  expect(last.items.map((item) => item.name)).toEqual(["語"]);
  expect(last.nextCursor).toBeNull();
});

it("keeps the original name boundary through rename, archive and deletion between pages", async () => {
  const { id, cookie } = await personal();
  const first = await project(id, "A");
  const middle = await project(id, "B");
  const last = await project(id, "C");
  const next = async (cursor?: string) => search(id, cookie, { sort: "name", limit: 1, cursor });
  const a = await next();
  await db.project.update({ where: { id: first.id }, data: { name: "Z" } });
  const b = await next(a.nextCursor!);
  expect(b.items[0]?.id).toBe(middle.id);
  await db.project.update({ where: { id: middle.id }, data: { archivedAt: new Date() } });
  const c = await next(b.nextCursor!);
  expect(c.items[0]?.id).toBe(last.id);
  await db.project.delete({ where: { id: last.id } });
  expect((await next(c.nextCursor!)).items[0]).toMatchObject({ id: first.id, name: "Z" });
  expect((await search(id, cookie, { archived: "include" })).total).toBe(2);
  expect((await search(id, cookie, { archived: "only" })).items.map((item) => item.id)).toEqual([
    middle.id,
  ]);
});

it("reads one page of slots and one task group in the same membership snapshot", async () => {
  const owner = await personal();
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const server = fakeApp();
  for (let i = 1; i <= 4; i++) {
    const { id: projectId } = await project(id, "Release " + i);
    const name = "Synthetic/Project" + i;
    await db.projectGitHubRepository.create({
      data: {
        ...savedConnection(id, projectId, owner.userId),
        ...sharingConfirmation(owner.userId),
        name,
        url: "https://github.com/" + name,
        repositoryId: String(i),
      },
    });
    await db.task.createMany({
      data: [null, new Date()].map((archivedAt) => ({
        workspaceId: id,
        projectId,
        creationKey: randomUUID(),
        title: "Work",
        type: "FEATURE" as const,
        archivedAt,
      })),
    });
  }
  const run = client.query;
  let edit = false;
  const queries = vi.spyOn(client, "query").mockImplementation(async function (
    this: Client,
    config,
    ...rest: unknown[]
  ) {
    if (edit && config.text?.includes('"Task"') && config.text.includes("GROUP BY")) {
      edit = false;
      await db.task.updateMany({ where: { workspaceId: id }, data: { status: "DONE" } });
    }
    return Reflect.apply(run, this, [config, ...rest]);
  });
  const check = () => {
    const statements = queries.mock.calls.map(([config]) => config.text ?? "");
    const slots = statements.filter((s) => s.includes('"ProjectGitHubRepository"'));
    expect(slots).toHaveLength(1);
    expect(slots[0]).toContain('"WorkspaceMember"');
    expect(statements.filter((s) => s.includes('"Task"') && s.includes("GROUP BY"))).toHaveLength(
      1,
    );
    expect(statements.some((s) => s.includes("TRANSACTION READ ONLY"))).toBe(true);
    queries.mockClear();
  };
  const rows = await data(
    await apiRequest(list, path(id), { cookie: member.cookie, params: { id } }),
  );
  check();
  const filters = { text: "synthetic/", limit: 2 };
  const first = await search(id, member.cookie, filters);
  check();
  expect(first.total).toBe(4);
  expect(first.items).toEqual(rows.slice(0, 2));
  edit = true;
  const last = await search(id, member.cookie, { ...filters, cursor: first.nextCursor });
  check();
  expect(last.items).toEqual(rows.slice(2));
  expect(last.items[0]?.taskStatusCounts).toEqual({ TODO: 1, IN_PROGRESS: 0, DONE: 0 });
  expect(last.nextCursor).toBeNull();
  expect((await search(id, member.cookie)).items[0]?.taskStatusCounts.DONE).toBe(1);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects an existing session that expired before the project search", async () => {
  const owner = await personal();
  const { userId } = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [{ userId, role: "MEMBER" }]);
  const { id: sessionId } = await db.session.findFirstOrThrow({ where: { userId } });
  await db.session.update({ where: { id: sessionId }, data: { expiresAt: new Date(0) } });
  await expect(
    searchProjects({ authMethod: "session", userId, sessionId }, id, SearchProjectsInput.parse({})),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it("requires a live web session, exact Origin and strict body and keeps text out of logs and errors", async () => {
  const { id, userId, cookie } = await personal();
  const { id: projectId } = await project(id, "Release");
  const input = SearchProjectsInput.parse({});
  await expect(
    searchProjects({ authMethod: "session", userId, sessionId: randomUUID() }, id, input),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(
    searchProjects(
      {
        authMethod: "token",
        userId,
        projectId,
        workspaceId: id,
        control: false,
        purpose: "TASK_READ",
      },
      id,
      input,
    ),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  const token = await apiRequest(issue, path(id) + "/" + projectId + "/terminal-tokens", {
    method: "POST",
    headers,
    cookie,
    params: { id, projectId },
    body: JSON.stringify({ purpose: "TASK_READ" }),
  });
  expect(token.status).toBe(201);
  const authorization = "Bearer " + (await token.json()).data.token;
  expect((await request(id, undefined, {}, { ...headers, authorization })).status).toBe(401);
  expect((await request(id, cookie, {}, { ...headers, authorization })).status).toBe(400);
  expect((await request(id, undefined)).status).toBe(401);
  expect((await request(id, cookie, {}, { "content-type": "application/json" })).status).toBe(403);
  expect(
    (await request(id, cookie, {}, { ...headers, origin: "https://example.net" })).status,
  ).toBe(403);
  expect((await request(id, cookie, {}, { ...headers, "content-type": "text/plain" })).status).toBe(
    400,
  );
  expect((await apiRequest(GET, path(id) + "/search", { cookie, params: { id } })).status).toBe(
    405,
  );
  for (const body of [
    null,
    [],
    { unknown: true },
    { sort: "client" },
    { filter: "unknown" },
    { archived: true },
    { limit: 0 },
    { limit: 51 },
    { limit: "1" },
    { cursor: "bad" },
    { text: " 🦊 " },
    { text: "🦊".repeat(101) },
    { text: "a\0b" },
    { text: "a\ud800" },
  ]) {
    expect((await request(id, cookie, body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await request(id, cookie, { text: "🦊".repeat(100) })).status).toBe(200);
  const expiresAt = new Date(Date.now() + 60000);
  await db.session.updateMany({ where: { userId }, data: { expiresAt } });
  const logs = captureLogs();
  try {
    const text = "PrivateProjectSearchValue";
    for (const [body, status] of [
      [{ text }, 200],
      [{ text: text.repeat(8) }, 400],
      [{ [text]: text }, 400],
    ] as const) {
      const result = await request(id, cookie, body);
      expect(result.status).toBe(status);
      expect(result.headers.has("set-cookie")).toBe(false);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(await result.text()).not.toContain(text);
    }
    expect(await db.session.count({ where: { userId, expiresAt } })).toBe(1);
    expect(logs.lines().filter((line) => line.event === "api.request")).toHaveLength(3);
    expect(logs.text()).not.toContain(text);
  } finally {
    logs.restore();
  }
});

it("pages filtered projects by saved repository and completed share without disclosing budgets", async () => {
  const owner = await personal();
  const member = await createSignedInUser(db, "member@example.com");
  const viewer = await createSignedInUser(db, "viewer@example.com");
  const stranger = await createSignedInUser(db, "outside@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
    { userId: viewer.userId, role: "VIEWER" },
  ]);
  const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
  for (const [i, projectId] of ids.entries()) {
    await db.project.create({
      data: {
        id: projectId,
        workspaceId: id,
        creationKey: randomUUID(),
        name: "Release " + i,
        ...(i < 2 && { budgetAmount: "100", budgetCurrency: "EUR" as const }),
      },
    });
    if (i < 3) {
      const name = ["Studio/Zeta", "Studio/alpha", "Studio/Beta"][i]!;
      await db.projectGitHubRepository.create({
        data: {
          ...savedConnection(id, projectId, owner.userId),
          ...sharingConfirmation(owner.userId),
          name,
          url: "https://github.com/" + name,
          repositoryId: String(i + 1),
        },
      });
    }
    const statuses = ([["DONE", "IN_PROGRESS"], ["DONE"], ["TODO"], [], []] as const)[i]!;
    for (const status of [...statuses, null]) {
      await db.task.create({
        data: {
          workspaceId: id,
          projectId,
          creationKey: randomUUID(),
          type: "FEATURE",
          title: "Work",
          status: status ?? "TODO",
          archivedAt: status ? null : new Date(),
        },
      });
    }
  }
  async function pages(body: object, indices: number[], cookie = owner.cookie) {
    let cursor: string | undefined;
    for (const [i, index] of indices.entries()) {
      const page: ProjectSearch = await search(id, cookie, { ...body, limit: 1, cursor });
      expect(
        page.items.map((row) => row.id),
        JSON.stringify(body),
      ).toEqual([ids[index]]);
      expect(page.total).toBe(i === 0 ? indices.length : undefined);
      expect(page.nextCursor === null).toBe(i === indices.length - 1);
      cursor = page.nextCursor ?? undefined;
    }
  }
  await pages({ sort: "repository" }, [1, 2, 0, 3, 4], member.cookie);
  await pages({ sort: "-repository" }, [0, 2, 1, 4, 3], viewer.cookie);
  await pages({ sort: "completion" }, [2, 0, 1, 3, 4]);
  await pages({ sort: "-completion" }, [1, 0, 2, 4, 3]);
  await pages({ sort: "name", filter: "repository" }, [0, 1, 2], viewer.cookie);
  await pages({ sort: "name", filter: "no-repository" }, [3, 4], member.cookie);
  await pages({ sort: "name", filter: "open-tasks" }, [0, 2], member.cookie);
  await pages({ sort: "name", filter: "budget" }, [0, 1]);
  for (const { cookie } of [member, viewer]) {
    const response = await request(id, cookie, { filter: "budget" });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect((await search(id, cookie)).total).toBe(5);
  }
  expect((await request(id, stranger.cookie, { filter: "budget" })).status).toBe(404);
  await db.project.updateMany({
    where: { id: { in: ids.slice(0, 2) } },
    data: { archivedAt: new Date() },
  });
  await pages({ archived: "only", text: "release", filter: "open-tasks" }, [0]);
  await pages({ archived: "only", text: "alpha", filter: "repository" }, [1]);
});
