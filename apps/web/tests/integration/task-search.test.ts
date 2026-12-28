import { randomUUID } from "node:crypto";
import { SearchTasksInput, type TaskSearch } from "@devws/contracts";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET, POST } from "@/app/api/v1/tasks/search/route";
import { DELETE as leave } from "@/app/api/v1/workspaces/[id]/members/self/route";
import { DELETE as remove, PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as detail } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { searchTasks } from "@/modules/tasks/search";
import { cursorFor, readCursor } from "@/lib/search";
import { getDb } from "@/lib/db";
import { API_BASE_URL, apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { teamConnection } from "../setup/github-team-items";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());
const headers = { origin: BASE_URL, "content-type": "application/json" };
const path = "/tasks/search";
function request(cookie: string | undefined, body: unknown, extra = {}) {
  return apiRequest(
    (req, context) => {
      expect(req.url).toBe(API_BASE_URL + path);
      return POST(req, context);
    },
    path,
    { method: "POST", cookie, headers: { ...headers, ...extra }, body: JSON.stringify(body) },
  );
}
async function search(cookie: string, query: object = {}): Promise<TaskSearch> {
  const response = await request(cookie, query);
  const result = await response.json();
  expect(response.status, JSON.stringify(result.error)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return result.data;
}

type Task = TaskSearch["items"][number];
const time = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
async function project(workspaceId: string, archived = false) {
  const { id: projectId } = await db.project.create({
    data: {
      workspaceId,
      name: "Project",
      creationKey: randomUUID(),
      archivedAt: archived ? time(1) : null,
    },
  });
  return { workspaceId, projectId };
}

async function task(
  scope: Awaited<ReturnType<typeof project>>,
  updated: number,
  fields: Partial<Pick<Task, "title" | "priority" | "status" | "type">> & {
    userId?: string;
    archived?: boolean;
    created?: number;
  } = {},
) {
  const { userId, archived, created = 0, ...values } = fields;
  const row = await db.task.create({
    data: {
      ...scope,
      type: "FEATURE",
      title: "Test",
      description: "Hidden note",
      revision: 3,
      createdAt: time(created),
      updatedAt: time(updated),
      archivedAt: archived ? time(2) : null,
      creationKey: randomUUID(),
      ...values,
    },
  });
  if (userId) await db.teamTaskAssignment.create({ data: { ...scope, taskId: row.id, userId } });
  return row.id;
}
async function personal(userId: string) {
  return project(
    (await db.workspace.findFirstOrThrow({ where: { ownerId: userId, type: "PERSONAL" } })).id,
  );
}
async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com", "Owner");
  const member = await createSignedInUser(db, "member@example.com", "Member");
  const team = () =>
    createTeamWorkspace(db, owner.userId, [{ userId: member.userId, role: "MEMBER" }]);
  const a = await project(await team());
  const b = await project(await team());
  return { owner, member, a, b };
}

const ids = (page: TaskSearch) => page.items.map((row) => row.id);
const zeros = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };

it("combines each pair of filters across Personal and two Teams and counts without status", async () => {
  const { owner, member, a, b } = await fixture();
  const mine = await personal(member.userId);
  const closed = await project(a.workspaceId, true);
  await db.project.update({
    where: { id: closed.projectId },
    data: { color: "mint", icon: "orbit" },
  });
  const common = {
    title: "Überprüfung",
    status: "IN_PROGRESS",
    type: "BUG",
    priority: "HIGH",
    userId: member.userId,
  } as const;
  const all = [
    await task(a, 10, common),
    await task(a, 9, { ...common, status: "DONE", userId: owner.userId }),
    await task(a, 8, { ...common, type: "FEATURE", priority: "LOW" }),
    await task(a, 7, { ...common, userId: undefined, title: "Other" }),
    await task(a, 6, { archived: true }),
    await task(closed, 5, common),
    await task(b, 4, { ...common, status: "TODO" }),
    await task(mine, 3, { title: "Überprüfung", type: "BUG" }),
    await task(mine, 2, { archived: true }),
  ];
  await task(await personal(owner.userId), 11);
  const filters: [object, number[]][] = [
    [{ workspaceId: a.workspaceId }, [0, 1, 2, 3, 4, 5]],
    [{ projectId: a.projectId }, [0, 1, 2, 3, 4]],
    [{ assignee: "me" }, [0, 2, 5, 6, 7, 8]],
    [{ assignee: "none" }, [3, 4, 7, 8]],
    [{ status: ["IN_PROGRESS"] }, [0, 2, 3, 5]],
    [{ type: ["BUG"] }, [0, 1, 3, 5, 6, 7]],
    [{ priority: ["HIGH"] }, [0, 1, 3, 5, 6]],
    [{ text: " üBeR " }, [0, 1, 2, 5, 6, 7]],
    [{ archived: "exclude" }, [0, 1, 2, 3, 6, 7]],
    [{ archived: "only" }, [4, 5, 8]],
    [{ archived: "include" }, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
  ];
  const read = (query: object) => search(member.cookie, query);
  const logs = captureLogs();
  try {
    for (const [index, [first, one]] of filters.entries()) {
      for (const [second, two] of [
        [{}, all.map((_, i) => i)] as const,
        ...filters.slice(index + 1),
      ]) {
        if (Object.keys(first)[0] === Object.keys(second)[0]) continue;
        const query = { ...first, ...second };
        const page = await read(query);
        const counts = { ...zeros };
        const expected = all.filter((_, i) => {
          if (!("archived" in query) && [4, 5, 8].includes(i)) return false;
          if (!("status" in first) && !one.includes(i)) return false;
          if (!("status" in second) && !two.includes(i)) return false;
          counts[i === 1 ? "DONE" : [0, 2, 3, 5].includes(i) ? "IN_PROGRESS" : "TODO"]++;
          return one.includes(i) && two.includes(i);
        });
        expect(ids(page), JSON.stringify(query)).toEqual(expected);
        expect(page.countsByStatus, JSON.stringify(query)).toEqual(counts);
      }
    }
    expect(
      ids(
        await read({
          type: ["BUG", "FEATURE"],
          status: ["TODO", "DONE"],
          priority: ["HIGH", "NORMAL"],
        }),
      ),
    ).toEqual([all[1], all[6], all[7]]);
    expect(ids(await read({ workspaceId: a.workspaceId, assignee: owner.userId }))).toEqual([
      all[1],
    ]);
    expect(ids(await read({ workspaceId: b.workspaceId, assignee: member.userId }))).toEqual([
      all[6],
    ]);
    expect((await read({ projectId: closed.projectId, archived: "only" })).items[0]).toMatchObject({
      project: { archived: true, color: "mint", icon: "orbit" },
      archivedAt: null,
    });
    expect((await read({ projectId: mine.projectId, archived: "only" })).items[0]).toMatchObject({
      project: { archived: false, color: null, icon: null },
      archivedAt: time(2).toISOString(),
    });
    expect(
      (await request(member.cookie, { workspaceId: mine.workspaceId, assignee: member.userId }))
        .status,
    ).toBe(400);
  } finally {
    logs.restore();
  }
});

it("uses the same response for absent and foreign IDs and requires Personal ownership", async () => {
  const { member, owner, a, b } = await fixture();
  const foreign = await project(await createTeamWorkspace(db, owner.userId));
  await task(foreign, 5, { userId: owner.userId });
  await task(a, 4, { userId: owner.userId });
  const read = (query: object) => search(member.cookie, query);
  for (const workspaceId of [foreign.workspaceId, randomUUID()]) {
    const response = await request(member.cookie, { workspaceId });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("WORKSPACE_NOT_FOUND");
  }
  for (const query of [
    { projectId: foreign.projectId },
    { projectId: randomUUID() },
    { workspaceId: b.workspaceId, projectId: a.projectId },
    { workspaceId: a.workspaceId, assignee: randomUUID() },
  ])
    expect(await read(query)).toEqual({ items: [], countsByStatus: zeros, nextCursor: null });
  const other = await personal(owner.userId);
  await task(other, 8);
  await db.workspaceMember.create({
    data: { workspaceId: other.workspaceId, userId: member.userId, role: "MEMBER" },
  });
  expect(ids(await read({ projectId: other.projectId }))).toEqual([]);
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: other.workspaceId, userId: member.userId } },
    data: { role: "OWNER" },
  });
  expect(ids(await read({ projectId: other.projectId }))).toEqual([]);
  expect((await request(member.cookie, { workspaceId: other.workspaceId })).status).toBe(404);
});

it("omits a Personal workspace when its owner has only MEMBER membership", async () => {
  const { member, a } = await fixture();
  const mine = await personal(member.userId);
  await task(mine, 2, { status: "DONE" });
  const visible = await task(a, 1);
  const { workspaceId } = mine;
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: member.userId } },
    data: { role: "MEMBER" },
  });
  const page = await search(member.cookie);
  expect(ids(page)).toEqual([visible]);
  expect(page.countsByStatus).toEqual({ ...zeros, TODO: 1 });
  const response = await request(member.cookie, { workspaceId });
  expect(response.status).toBe(404);
  expect((await response.json()).error.code).toBe("WORKSPACE_NOT_FOUND");
});

it("rejects an existing expired session in searchTasks", async () => {
  const { userId } = await createSignedInUser(db, "expired@example.com");
  const { id: sessionId } = await db.session.findFirstOrThrow({
    where: { userId },
    select: { id: true },
  });
  await db.session.update({
    where: { id: sessionId },
    data: { expiresAt: new Date(Date.now() - 60000) },
  });
  await expect(
    searchTasks({ authMethod: "session", userId, sessionId }, SearchTasksInput.parse({})),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it("matches literal title text in Unicode and excludes descriptions", async () => {
  const { userId, cookie } = await createSignedInUser(db, "search@example.com");
  const scope = await personal(userId);
  const target = await task(scope, 2, { title: "Äpfel %_\\ ΟΣΑ 🦊🦊" });
  await task(scope, 1, { title: "Apfel ab\\ ab" });
  for (const text of ["äPFEL", "%_", "_\\", "ΟΣ", "ος", "οσ", " 🦊🦊 "])
    expect(ids(await search(cookie, { text }))).toEqual([target]);
  for (const text of ["Hidden note", "🦊".repeat(100)])
    expect(ids(await search(cookie, { text }))).toEqual([]);
});

it("defaults to 50 rows and counts statuses outside an empty page", async () => {
  const { cookie, userId } = await createSignedInUser(db, "pages@example.com");
  const scope = await personal(userId);
  await db.task.createMany({
    data: Array.from({ length: 51 }, (_, i) => ({
      ...scope,
      creationKey: randomUUID(),
      title: "Personal " + i,
      type: "FEATURE" as const,
      updatedAt: time(i),
    })),
  });
  const first = await search(cookie);
  expect(first.items).toHaveLength(50);
  expect(first.items[0]).toMatchObject({
    title: "Personal 50",
    assignee: null,
    workspace: { type: "PERSONAL" },
  });
  const last = await search(cookie, { cursor: first.nextCursor });
  expect(last.items.map((row) => row.title)).toEqual(["Personal 0"]);
  expect(last.nextCursor).toBeNull();
  expect(await search(cookie, { status: ["DONE"] })).toEqual({
    items: [],
    nextCursor: null,
    countsByStatus: { ...zeros, TODO: 51 },
  });
});

it("pages ties in each order and binds the boundary to the person, filters and sort", async () => {
  const { a, member, owner } = await fixture();
  const high = { priority: "HIGH", status: "DONE", created: 2 } as const;
  const ties = [await task(a, 8, high), await task(a, 8, high), await task(a, 8, high)]
    .sort()
    .reverse();
  const recent = await task(a, 10, { priority: "LOW", status: "IN_PROGRESS", created: 1 });
  const first = await task(a, 7, { created: 5 });
  const late = await task(a, 6, high);
  const orders = {
    updated: [recent, ...ties, first, late],
    created: [first, ...[...ties, late].sort().reverse(), recent],
    priority: [...ties, late, first, recent],
    status: [first, recent, ...ties, late],
  };
  for (const [sort, expected] of Object.entries(orders)) {
    let cursor: string | null = null;
    const seen: string[] = [];
    for (let i = 0; i < expected.length; i++) {
      const page: TaskSearch = await search(member.cookie, {
        sort,
        limit: 1,
        cursor: cursor ?? undefined,
      });
      if (i) expect(page).not.toHaveProperty("countsByStatus");
      else expect(page.countsByStatus).toEqual({ TODO: 1, IN_PROGRESS: 1, DONE: 4 });
      seen.push(...ids(page));
      cursor = page.nextCursor;
      expect(!!cursor).toBe(i < expected.length - 1);
    }
    expect(seen).toEqual(expected);
  }
  const legacy = cursorFor("scope", { instant: time(1), id: first, flag: false });
  expect(() => readCursor("scope", legacy, "rank")).toThrow();
  const ranked = cursorFor("scope", { instant: time(1), id: first, rank: 0 });
  expect(() => readCursor("scope", ranked)).toThrow();
  const filters = { text: "Test", limit: 2 };
  const page = await search(member.cookie, filters);
  const next = { ...filters, cursor: page.nextCursor };
  expect((await request(owner.cookie, next)).status).toBe(400);
  for (const changed of [
    { text: "Te" },
    { limit: 3 },
    { workspaceId: a.workspaceId },
    { projectId: a.projectId },
    { sort: "status" },
    { archived: "include" },
    { priority: ["HIGH"] },
    { type: ["BUG"] },
    { status: ["DONE"] },
    { assignee: "me" },
    { cursor: page.nextCursor + "a" },
  ]) {
    expect((await request(member.cookie, { ...next, ...changed })).status).toBe(400);
  }
  await db.task.update({ where: { id: ties[0] }, data: { updatedAt: time(15), priority: "LOW" } });
  expect(ids(await search(member.cookie, next))).toEqual(ties.slice(1));
});

it("returns only the task detail fields and three newest saved PR links for each Team role", async () => {
  const { a, owner, member } = await fixture();
  const { workspaceId: id, projectId } = a;
  const empty = await task(a, 1);
  const single = await task(a, 2);
  const taskId = await task(a, 3, { userId: member.userId });
  await db.projectGitHubRepository.create({ data: teamConnection(id, projectId, owner.userId) });
  const url = (n: number | string) => "https://github.com/testowner/testrepo/pull/" + n;
  const large = "9007199254740993";
  const link = async (target: string, n: number | string, created: number) =>
    db.taskPullRequestLink.create({
      data: {
        ...a,
        taskId: target,
        creationKey: randomUUID(),
        creationFingerprint: "a".repeat(64),
        url: url(n),
        createdAt: time(created),
      },
    });
  for (const n of [1, 2, 3, 4]) await link(taskId, n, n);
  await link(single, large, 1);
  await db.taskPullRequestLink.create({
    data: {
      ...a,
      taskId,
      creationKey: randomUUID(),
      creationFingerprint: "b".repeat(64),
      removedAt: time(6),
    },
  });
  const pr = (number: number | string) => ({ number, state: null, url: url(number) });
  const rows = async (cookie: string) => {
    const result = await search(cookie, { workspaceId: id });
    expect(ids(result)).toEqual([taskId, single, empty]);
    expect(result.items[2]!.pullRequests).toEqual({ count: 0, items: [] });
    expect(result.items[1]!.pullRequests).toEqual({ count: 1, items: [pr(large)] });
    const response = await apiRequest(
      detail,
      `/workspaces/${id}/projects/${projectId}/tasks/${taskId}`,
      {
        params: { id, projectId, taskId },
        cookie,
      },
    );
    expect(response.status).toBe(200);
    const { description, ...fields } = (await response.json()).data;
    expect(description).toBe("Hidden note");
    expect(fields.assignee).toEqual({ userId: member.userId, name: "Member" });
    expect(result.items[0]).toEqual({
      ...fields,
      project: { id: projectId, name: "Project", color: null, icon: null, archived: false },
      workspace: { id, name: "Team", type: "TEAM" },
      pullRequests: { count: 4, items: [pr(4), pr(3), pr(2)] },
    });
    return result;
  };
  const expected = await rows(owner.cookie);
  expect(await rows(member.cookie)).toEqual(expected);
  await db.projectGitHubRepository.deleteMany({ where: a });
  for (const role of ["MEMBER", "VIEWER", "ADMIN"] as const) {
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: id, userId: member.userId } },
      data: {
        role,
        shareWorkStatus: true,
        shareWorkProject: true,
        shareOnlinePresence: true,
        onlineUntil: new Date(Date.now() + 300000),
        shareLastActive: true,
        lastActiveHour: time(0),
      },
    });
    expect(await rows(member.cookie)).toEqual(expected);
  }
  for (const url of ["https://example.net/pull/42", "https://github.com/Test/Repo/pull/42"]) {
    await db.taskPullRequestLink.updateMany({ where: { taskId: single }, data: { url } });
    const response = await request(member.cookie, { workspaceId: id });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(url);
  }
});

it("checks membership on each page through transfer, removal, rejoin and leave", async () => {
  const { a, b, member, owner } = await fixture();
  const { workspaceId: id } = a;
  const { userId, cookie } = member;
  const key = { workspaceId: id, userId };
  const where = { workspaceId_userId: key };
  const other = await task(b, 1, { userId });
  const done = await task(a, 2, { userId, status: "DONE" });
  const active = await task(a, 3, { userId });
  const membership = () => db.workspaceMember.findUniqueOrThrow({ where });
  const change = async (method: "DELETE" | "PATCH", actor: string, target: string) => {
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: id, userId: target } },
    });
    const response = await apiRequest(
      method === "DELETE" ? remove : transfer,
      `/workspaces/${id}/members`,
      {
        params: { id },
        method,
        headers,
        cookie: actor,
        body: JSON.stringify({ userId: target, membershipVersion }),
      },
    );
    expect(response.status).toBe(200);
  };
  const first = await search(cookie, { limit: 1 });
  expect(ids(first)).toEqual([active]);
  const next = { limit: 1, cursor: first.nextCursor };
  const scoped = { workspaceId: id, limit: 1 };
  const scopedNext = { ...scoped, cursor: (await search(cookie, scoped)).nextCursor };
  await change("PATCH", owner.cookie, userId);
  expect(ids(await search(cookie, next))).toEqual([done]);
  await change("PATCH", cookie, owner.userId);
  expect(ids(await search(cookie, scopedNext))).toEqual([done]);
  await db.workspaceMember.update({
    where,
    data: { shareOnlinePresence: true, shareWorkStatus: true, shareLastActive: true },
  });
  await change("DELETE", owner.cookie, userId);
  expect(ids(await search(cookie, next))).toEqual([other]);
  expect((await request(cookie, scopedNext)).status).toBe(404);
  expect(await search(owner.cookie, { workspaceId: id, assignee: userId })).toEqual({
    items: [],
    nextCursor: null,
    countsByStatus: zeros,
  });
  const history = await search(owner.cookie, { workspaceId: id, assignee: "none" });
  expect(ids(history)).toEqual([active, done]);
  expect(history.items[0]).not.toHaveProperty("completedAssignees");
  expect(history.items[1]).toMatchObject({
    assignee: null,
    completedAssignees: [{ userId, name: "Member" }],
  });
  await db.workspaceMember.create({ data: { ...key, role: "MEMBER" } });
  expect(await membership()).toMatchObject({
    shareOnlinePresence: false,
    shareWorkStatus: false,
    shareWorkProject: false,
    shareLastActive: false,
  });
  expect(await search(cookie, { workspaceId: id })).toEqual(history);
  expect(ids(await search(cookie, { assignee: "me" }))).toEqual([other]);
  const response = await apiRequest(leave, `/workspaces/${id}/members/self`, {
    params: { id },
    method: "DELETE",
    headers,
    cookie,
    body: JSON.stringify({ membershipVersion: (await membership()).membershipVersion }),
  });
  expect(response.status).toBe(200);
  expect(ids(await search(cookie))).toEqual([other]);
  expect((await request(cookie, scopedNext)).status).toBe(404);
});

it("takes counts and rows from one snapshot when membership ends during the read", async () => {
  const { a, member } = await fixture();
  const id = await task(a, 4);
  let pending!: Promise<TaskSearch>;
  await db.$transaction(async (tx) => {
    // Hold the page query after it reads the counts.
    await tx.$executeRaw`LOCK TABLE "TaskPullRequestLink" IN ACCESS EXCLUSIVE MODE`;
    const [holder] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    pending = search(member.cookie);
    await expect
      .poll(
        async () =>
          await db.$queryRaw`
      SELECT pid FROM pg_stat_activity WHERE ${holder!.pid}::int=ANY(pg_blocking_pids(pid))`,
        { interval: 20, timeout: 2000 },
      )
      .toHaveLength(1);
    await tx.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId: a.workspaceId, userId: member.userId } },
    });
  });
  const before = await pending;
  expect(ids(before)).toEqual([id]);
  expect(before.countsByStatus).toEqual({ ...zeros, TODO: 1 });
  expect(await search(member.cookie)).toEqual({
    items: [],
    nextCursor: null,
    countsByStatus: zeros,
  });
});

it("requires a read-only browser session, exact Origin and a strict JSON body and never logs text", async () => {
  const { cookie, userId } = await createSignedInUser(db, "restricted@example.com");
  const { workspaceId: id, projectId } = await personal(userId);
  const input = SearchTasksInput.parse({});
  await expect(
    searchTasks({ authMethod: "session", userId, sessionId: randomUUID() }, input),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(
    searchTasks(
      {
        authMethod: "token",
        userId,
        workspaceId: id,
        projectId,
        purpose: "TASK_READ",
        control: false,
      },
      input,
    ),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  const fallback = await apiRequest(GET, path, { cookie });
  expect(fallback.status).toBe(405);
  expect(fallback.headers.get("allow")).toBe("POST, OPTIONS");
  expect((await request(undefined, {})).status).toBe(401);
  for (const purpose of ["TASK_READ", "TIMER"]) {
    const token = await apiRequest(
      issue,
      `/workspaces/${id}/projects/${projectId}/terminal-tokens`,
      {
        method: "POST",
        params: { id, projectId },
        headers,
        cookie,
        body: JSON.stringify({ purpose }),
      },
    );
    expect(token.status).toBe(201);
    const authorization = "Bearer " + (await token.json()).data.token;
    expect((await request(undefined, {}, { authorization })).status).toBe(401);
    expect((await request(cookie, {}, { authorization })).status).toBe(400);
  }
  const raw = (body: string, requestHeaders: Record<string, string> = headers) =>
    apiRequest(POST, path, { method: "POST", headers: requestHeaders, cookie, body });
  expect((await raw("{}", { "content-type": "application/json" })).status).toBe(403);
  expect((await request(cookie, {}, { origin: "https://example.net" })).status).toBe(403);
  expect((await request(cookie, {}, { "content-type": "text/plain" })).status).toBe(400);
  expect((await raw("{}".padEnd(4096))).status).toBe(200);
  expect((await raw("{}".padEnd(4097))).status).toBe(413);
  for (const body of [
    null,
    [],
    { unknown: true },
    { assignee: randomUUID() },
    { assignee: "all" },
    { workspaceId: "x" },
    { projectId: "x" },
    { status: [] },
    { status: ["OPEN"] },
    { type: "BUG" },
    { type: [] },
    { type: ["FIX"] },
    { priority: [] },
    { priority: ["MID"] },
    { sort: "due" },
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
    expect((await request(cookie, body)).status, JSON.stringify(body)).toBe(400);
  }
  const expiresAt = new Date(Date.now() + 60000);
  await db.session.updateMany({ where: { userId }, data: { expiresAt } });
  const logs = captureLogs();
  try {
    const text = "PrivateSearchValue";
    for (const [query, status] of [
      [{ text }, 200],
      [{ text: text.repeat(8) }, 400],
      [{ [text]: text }, 400],
    ] as const) {
      const response = await request(cookie, query);
      expect(response.status).toBe(status);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(text);
    }
    expect(await db.session.count({ where: { userId, expiresAt } })).toBe(1);
    const requests = logs.lines().filter((line) => line.event === "api.request");
    expect(requests).toHaveLength(3);
    for (const line of requests) expect(line.route).toBe("/api/v1/tasks/search");
    expect(logs.text()).not.toContain(text);
  } finally {
    logs.restore();
  }
});
