import { listCompletedTimerSessions } from "@/modules/github-repositories/completed-sessions";
import * as limits from "@/lib/api/rate-limit";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { readContext } from "@/modules/github-repositories/read-context";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { encodeCursor } from "@/lib/api/cursor";
import { setTeamTaskAssignee } from "@/modules/tasks";
import { updateProjectTimer } from "@/modules/time-tracking/timer";
import { createTimeEntry } from "@/modules/time-tracking";
import { updateProject } from "@/modules/projects";
import { transferTeamOwnership, leaveTeam, removeTeamMember } from "@/modules/workspaces/members";
import { operationRequest, writeHeaders } from "../setup/authorization-fixtures";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";
import {
  teamConnection,
  teamProvider,
  completed,
  collaborator,
  prefix,
} from "../setup/github-team-items";
import { configureGitHubPilot } from "../setup/github-pilot";

const db = getDb();
const slots = db.projectGitHubRepository;
async function actor() {
  const person = await createSignedInUser(db, randomUUID() + "@example.com");
  const session = await db.session.findFirstOrThrow({ where: { userId: person.userId } });
  return { ...person, sessionId: session.id, authMethod: "session" as const };
}
type Actor = Awaited<ReturnType<typeof actor>>;
let owner: Actor, member: Actor, other: Actor;
let server: ReturnType<typeof teamProvider>;
let id: string, projectId: string, taskId: string, sessionId: string;
const scope = () => ({ workspaceId: id, projectId });
const assignment = () => ({ ...scope(), taskId });
const input = (number = 31) => ({ connectionRevision: 1, number, creationKey: randomUUID() });
const issue = (number = 42) => ({ ...input(number), kind: "ISSUE" });
const list = "listCompletedTimerSessions";
const taskList = "listTaskGitHubAttachments";
const taskCreate = "createTaskGitHubAttachment";
const addPr = "createConnectedPullRequestLink";
const sessionCreate = "createCompletedSessionAssociation";
function call(person: Actor, op: string, body?: object, itemId?: string, query = "") {
  return operationRequest(
    op,
    {
      cookie: person.cookie,
      params: {
        id,
        projectId,
        taskId,
        sessionId,
        ...(itemId && { linkId: itemId, attachmentId: itemId, associationId: itemId }),
      },
      headers: writeHeaders,
      body: JSON.stringify(body),
      query,
    },
    false,
  );
}
async function ok(response: Response, status = 200) {
  const result = await response.json();
  expect(response.status, JSON.stringify(result.error)).toBe(status);
  return result;
}
async function membership(person: Actor) {
  const { userId, membershipVersion } = await db.workspaceMember.findFirstOrThrow({
    where: { workspaceId: id, userId: person.userId },
  });
  return { userId, membershipVersion };
}
async function setup() {
  await db.rateLimit.deleteMany();
  id = await createTeamWorkspace(
    db,
    owner.userId,
    [member, other].map(({ userId }) => ({ userId, role: "MEMBER" })),
  );
  projectId = (
    await db.project.create({
      data: { workspaceId: id, name: "Synthetic", creationKey: randomUUID() },
    })
  ).id;
  taskId = (
    await db.task.create({
      data: { ...scope(), title: "Synthetic", type: "FEATURE", creationKey: randomUUID() },
    })
  ).id;
  await db.teamTaskAssignment.create({ data: { ...assignment(), userId: member.userId } });
  sessionId = await completed(id, projectId, member.userId);
  await slots.create({ data: teamConnection(id, projectId, owner.userId) });
  server = teamProvider();
}
beforeAll(async () => {
  await resetTestDatabase(db);
  [owner, member, other] = await Promise.all([actor(), actor(), actor()]);
});
beforeEach(setup);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("requires both the Owner ID and role to read another starter's session or change another Member's task item", async () => {
  await db.workspace.update({ where: { id }, data: { ownerId: other.userId } });
  for (const person of [owner, other]) {
    await ok(await call(person, "listCompletedSessionGitHubAttachments"), 404);
    await ok(await call(person, taskCreate, issue()), 403);
  }
  expect(server.calls).not.toHaveBeenCalled();
});

it("returns Team rights even for empty lists and checks assignment before replay or removal", async () => {
  for (const person of [owner, member, other]) {
    for (const op of [
      taskList,
      "listPullRequestLinks",
      list,
      "listCompletedSessionGitHubAttachments",
    ]) {
      const task = op === taskList || op === "listPullRequestLinks";
      const response = await call(person, op);
      if (!task && op !== list && person === other) {
        expect(response.status).toBe(404);
        continue;
      }
      const allowed = !task || person !== other;
      expect((await ok(response)).rights).toEqual({ canAdd: allowed, canRemove: allowed });
    }
  }
  const pr = input(),
    attachment = issue();
  const link = (await ok(await call(member, addPr, pr), 201)).data;
  const saved = (await ok(await call(member, taskCreate, attachment), 201)).data;
  server.calls.mockClear();
  for (const person of [owner, member]) {
    expect((await ok(await call(person, addPr, pr), 201)).data).toEqual(link);
    expect((await ok(await call(person, taskCreate, attachment), 201)).data).toEqual(saved);
  }
  expect((await call(owner, addPr, { ...pr, number: 4 })).status).toBe(409);
  expect((await call(other, addPr, pr)).status).toBe(403);
  expect((await call(other, taskCreate, attachment)).status).toBe(403);
  expect((await ok(await call(other, "listPullRequestLinks"))).data).toEqual([link]);
  expect((await ok(await call(other, taskList))).data).toMatchObject([
    { id: saved.id, canOpen: true },
  ]);
  expect(server.calls).not.toHaveBeenCalled();
  expect((await call(other, "openTaskGitHubAttachment", undefined, saved.id)).status).toBe(303);
  await setTeamTaskAssignee(owner, id, projectId, taskId, { userId: other.userId });
  for (const person of [member, other]) {
    const status = person === member ? 403 : 200;
    expect((await call(person, "removePullRequestLink", { revision: 0 }, link.id)).status).toBe(
      status,
    );
    expect((await call(person, "removeTaskGitHubAttachment", undefined, saved.id)).status).toBe(
      status,
    );
  }
});

it("filters the session page, cursor, link, attachment, open, removal and personal ZIP by starter", async () => {
  const first = sessionId;
  const second = await completed(id, projectId, other.userId);
  const legacy = await completed(id, projectId, null);
  const pr = (await ok(await call(owner, sessionCreate, input()), 201)).data;
  const attachment = (
    await ok(await call(member, "createCompletedSessionGitHubAttachment", issue()), 201)
  ).data;
  const rows = Array.from({ length: 20 }, (_, i) => new Date(Date.now() + i + 1000));
  const own = await Promise.all(rows.map((at) => completed(id, projectId, member.userId, at)));
  await completed(id, projectId, other.userId, rows.at(-1));
  const page = await ok(await call(member, list));
  expect(page.data.map((row: { id: string }) => row.id)).toEqual(own.reverse());
  const visible = await listCompletedTimerSessions(member, id, projectId, {}, true);
  expect([...visible.attachments!.keys()]).toEqual(own);
  const older = await listCompletedTimerSessions(
    member,
    id,
    projectId,
    { cursor: page.pagination.nextCursor },
    true,
  );
  expect([...older.attachments!.keys()]).toEqual([first]);
  const direct = await listCompletedTimerSessions(member, id, projectId, { sessionId: first });
  expect(direct.items).toEqual(older.items);
  expect(direct.rights).toEqual(older.rights);
  expect(direct.pagination.nextCursor).toBeNull();
  const hidden = await listCompletedTimerSessions(member, id, projectId, { sessionId: second });
  expect(hidden.items).toEqual([]);
  const single = await ok(await call(member, "listCompletedSessionGitHubAttachments"));
  expect(older.attachments!.get(first)).toEqual({
    data: single.data,
    rights: single.rights,
    writableOwner: true,
  });
  expect(single.data).toMatchObject([{ id: attachment.id, canOpen: true }]);
  const cursor = (key: string) => call(member, list, undefined, undefined, "?cursor=" + key);
  const last = await ok(await cursor(page.pagination.nextCursor));
  expect(last.pagination.nextCursor).toBeNull();
  expect(Object.keys(last.data[0]).sort()).toEqual([
    "description",
    "gitContext",
    "id",
    "pullRequest",
    "revision",
    "stoppedAt",
    "task",
  ]);
  expect(last.data).toMatchObject([
    {
      id: first,
      task: null,
      description: null,
      revision: 0,
      pullRequest: { id: pr.id, canOpen: true },
    },
  ]);
  expect((await ok(await call(other, list))).data).toHaveLength(2);
  for (const hidden of [second, legacy, randomUUID()]) {
    sessionId = hidden;
    const invalid = await cursor(encodeCursor(hidden));
    expect(invalid.status).toBe(404);
    expect((await invalid.json()).error.code).toBe("NOT_FOUND");
  }
  sessionId = first;
  server.calls.mockClear();
  for (const person of [other, member]) {
    for (const [op, body, key, status] of [
      [sessionCreate, input(), undefined, 409],
      ["createCompletedSessionGitHubAttachment", issue(), undefined, 409],
      ["listCompletedSessionGitHubAttachments", undefined, undefined, 200],
      ["openCompletedSessionGitHubAttachment", undefined, attachment.id, 303],
      ["resolveCompletedSessionPullRequest", undefined, pr.id, 303],
      ["removeCompletedSessionGitHubAttachment", undefined, attachment.id, 200],
      ["removeCompletedSessionAssociation", { associationId: pr.id }, undefined, 200],
    ] as const) {
      const res = await call(person, op, body, key);
      expect(res.status, op).toBe(person === other ? 404 : status);
      if (person === other) expect((await res.json()).error.code).toBe("NOT_FOUND");
    }
    if (person === other) expect(server.calls).not.toHaveBeenCalled();
  }
  sessionId = legacy;
  expect((await call(owner, sessionCreate, input())).status).toBe(201);
  expect((await call(member, "listCompletedSessionGitHubAttachments")).status).toBe(404);
  const files = await exportFiles(await call(other, "exportPersonalData"));
  expect(files["completedTimerSessions.json"]).toContain(second);
  for (const value of [first, legacy, pr.id, attachment.id])
    expect(JSON.stringify(files)).not.toContain(value);
});

const disconnect = () =>
  slots.updateMany({
    where: scope(),
    data: {
      binding: null,
      repositoryId: null,
      name: null,
      url: null,
      verifiedAt: null,
      accessLost: false,
      revision: 2,
    },
  });
it("keeps text and removal after transfer and binds opens to the repository and account", async () => {
  const task = (await ok(await call(member, taskCreate, issue()), 201)).data;
  const pr = (await ok(await call(member, sessionCreate, input()), 201)).data;
  await transferTeamOwnership(owner, id, await membership(other));
  async function check(available: boolean) {
    server.calls.mockClear();
    for (const [op, open, key] of [
      [taskList, "openTaskGitHubAttachment", task.id],
      [list, "resolveCompletedSessionPullRequest", pr.id],
    ] as const) {
      const { rights, data } = await ok(await call(member, op));
      expect(rights).toEqual({ canAdd: available, canRemove: true });
      expect(op === list ? data[0].pullRequest : data[0]).toMatchObject({
        id: key,
        repositoryName: "TestOwner/TestRepo",
        canOpen: available,
      });
      expect((await call(member, open, undefined, key)).status).toBe(available ? 303 : 409);
    }
    if (!available) expect(server.calls).not.toHaveBeenCalled();
  }
  await check(false);
  expect((await call(owner, sessionCreate, input())).status).toBe(404);
  expect((await call(owner, taskCreate, issue(4))).status).toBe(403);
  await disconnect();
  await check(false);
  for (const change of [{ repositoryId: "45" }, { accountId: "34" }, {}]) {
    await slots.updateMany({
      where: scope(),
      data: { ...teamConnection(id, projectId, other.userId), ...change },
    });
    if (Object.keys(change).length) {
      expect((await ok(await call(member, taskList))).data[0].canOpen).toBe(false);
      expect((await ok(await call(member, list))).data[0].pullRequest.canOpen).toBe(false);
      expect(
        (await call(member, "resolveCompletedSessionPullRequest", undefined, pr.id)).status,
      ).toBe(409);
      await disconnect();
    } else await check(true);
  }
  await slots.updateMany({
    where: scope(),
    data: { accessLost: true, url: null, lossReason: "role_lost" },
  });
  await check(false);
  expect(
    (await call(member, "removeCompletedSessionAssociation", { associationId: pr.id })).status,
  ).toBe(200);
  await disconnect();
  expect((await call(member, "removeTaskGitHubAttachment", undefined, task.id)).status).toBe(200);
});

it("keeps task items after departure, removal and account deletion", async () => {
  for (const exit of ["leave", "remove", "delete"]) {
    const person = await actor();
    await db.workspaceMember.create({
      data: { workspaceId: id, userId: person.userId, role: "MEMBER" },
    });
    await setTeamTaskAssignee(owner, id, projectId, taskId, { userId: person.userId });
    const number = ["leave", "remove", "delete"].indexOf(exit) + 1;
    await ok(await call(person, taskCreate, issue(number)), 201);
    await ok(await call(person, addPr, input(number)), 201);
    const target = await membership(person);
    if (exit === "leave") await leaveTeam(person, id, target);
    if (exit === "remove") await removeTeamMember(owner, id, target);
    if (exit === "delete")
      await db.workspace.deleteMany({ where: { ownerId: person.userId, type: "PERSONAL" } });
    if (exit === "delete") await db.user.delete({ where: { id: person.userId } });
    expect((await call(person, taskList)).status).toBe(exit === "delete" ? 401 : 404);
    for (const op of [taskList, "listPullRequestLinks"])
      expect((await ok(await call(other, op))).data).toHaveLength(number);
  }
});

it("keeps manual URLs and a matching pilot out of Teams", async () => {
  const url = "https://github.com/TestOwner/TestRepo/pull/31";
  const link = (await ok(await call(member, addPr, input()), 201)).data;
  for (const person of [owner, member]) {
    for (const response of [
      await call(person, "createPullRequestLink", { url, creationKey: randomUUID() }),
      await call(person, "updatePullRequestLink", { url, revision: 0 }, link.id),
      await call(person, "listRepositoryLinks"),
    ])
      expect(response.status).toBe(person === owner ? 404 : 403);
  }
  configureGitHubPilot(id);
  await disconnect();
  server.calls.mockClear();
  for (const [op, body] of [
    [addPr, input(2)],
    [sessionCreate, input()],
    [taskCreate, issue()],
  ] as const)
    expect((await call(member, op, body)).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("keeps limits under parallel writers and permits only reads, opens and retries on archived projects", async () => {
  await db.task.update({ where: { id: taskId }, data: { archivedAt: new Date() } });
  const request = input();
  const attempts = await Promise.all([owner, member].map((p) => call(p, sessionCreate, request)));
  const receipt = (await ok(attempts[0]!, 201)).data;
  expect((await ok(attempts[1]!, 201)).data).toEqual(receipt);
  expect((await call(owner, sessionCreate, input(2))).status).toBe(409);
  for (const op of [taskCreate, addPr]) {
    const body = op === taskCreate ? issue : input;
    for (let i = 1; i <= 19; i++) await ok(await call(i % 2 ? owner : member, op, body(i)), 201);
    const last = await Promise.all([owner, member].map((p, i) => call(p, op, body(20 + i))));
    expect(last.map((r) => r.status).sort()).toEqual([201, 409]);
  }
  await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
  expect((await call(member, sessionCreate, request)).status).toBe(201);
  expect(
    (await call(member, "resolveCompletedSessionPullRequest", undefined, receipt.id)).status,
  ).toBe(303);
  expect(
    (await call(member, "removeCompletedSessionAssociation", { associationId: receipt.id })).status,
  ).toBe(409);
  expect((await call(member, "createCompletedSessionGitHubAttachment", issue())).status).toBe(409);
  expect((await ok(await call(member, taskList))).rights).toEqual({
    canAdd: false,
    canRemove: false,
  });
  await db.task.delete({ where: { id: taskId } });
  expect((await call(owner, taskList)).status).toBe(404);
});

const changes = [
  "unassigned",
  "moved",
  "removed",
  "transfer",
  "disconnect",
  "loss",
  "archive",
  "expired",
] as const;
type Change = (typeof changes)[number];
async function invalidate(change: Change, tx: Prisma.TransactionClient = db) {
  switch (change) {
    case "unassigned":
      return tx.teamTaskAssignment.deleteMany({ where: assignment() });
    case "moved":
      return tx.teamTaskAssignment.updateMany({
        where: assignment(),
        data: { userId: other.userId },
      });
    case "removed":
      return tx.workspaceMember.deleteMany({ where: { workspaceId: id, userId: member.userId } });
    case "transfer":
      await tx.workspaceMember.updateMany({
        where: { workspaceId: id, userId: owner.userId },
        data: { role: "MEMBER", membershipVersion: randomUUID() },
      });
      await tx.workspaceMember.updateMany({
        where: { workspaceId: id, userId: other.userId },
        data: { role: "OWNER", membershipVersion: randomUUID() },
      });
      return tx.workspace.update({ where: { id }, data: { ownerId: other.userId } });
    case "disconnect":
      return tx.projectGitHubRepository.updateMany({
        where: scope(),
        data: {
          binding: null,
          repositoryId: null,
          name: null,
          url: null,
          verifiedAt: null,
          revision: 2,
        },
      });
    case "loss":
      return tx.projectGitHubRepository.updateMany({
        where: scope(),
        data: { accessLost: true, url: null, lossReason: "role_lost" },
      });
    case "archive":
      return tx.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    case "expired":
      return tx.session.update({
        where: { id: member.sessionId },
        data: { expiresAt: new Date(0) },
      });
  }
}
const refused = {
  unassigned: 403,
  moved: 403,
  removed: 404,
  transfer: 409,
  disconnect: 409,
  loss: 409,
  archive: 409,
  expired: 401,
};

it.each(changes.flatMap((change) => [false, true].map((open) => ({ change, open }))))(
  "checks $change before and during each GitHub call (open=$open)",
  async ({ change, open }) => {
    const expiresAt = (await db.session.findUniqueOrThrow({ where: { id: member.sessionId } }))
      .expiresAt;
    // Six calls for the full check, then five for the issue, including both token revocations.
    for (let stage = 0; stage <= 11; stage++) {
      try {
        if (stage) await setup();
        const saved = open
          ? (await ok(await call(member, taskCreate, issue()), 201)).data.id
          : undefined;
        server.calls.mockClear();
        await slots.updateMany({ where: scope(), data: { verifiedAt: new Date(0) } });
        if (!stage) await invalidate(change);
        let count = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          const response = await server.calls(url, init);
          if (++count === stage) await invalidate(change);
          return response;
        });
        const response = open
          ? await call(member, "openTaskGitHubAttachment", undefined, saved)
          : await call(member, taskCreate, issue());
        const allowed = open && ["unassigned", "moved", "archive"].includes(change);
        expect(response.status, change + " " + stage).toBe(allowed ? 303 : refused[change]);
        if (!allowed) expect(response.headers.get("location")).toBeNull();
        expect(count).toBeGreaterThanOrEqual(stage);
        if (!allowed && stage < 10)
          expect(server.calls.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain(
            prefix + "issues/42",
          );
        expect(await db.gitHubAttachment.count({ where: scope() })).toBe(open ? 1 : 0);
      } finally {
        if (change === "expired")
          await db.session.update({ where: { id: member.sessionId }, data: { expiresAt } });
      }
    }
  },
  30000,
);

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForLock(tx: Prisma.TransactionClient) {
  await expect
    .poll(
      async () => {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
        const [wait] = await tx.$queryRaw<
          { blocked: boolean }[]
        >`SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
     AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`;
        return wait?.blocked;
      },
      { interval: 5, timeout: 3000 },
    )
    .toBe(true);
}

it.each(changes)(
  "reads the parent again after the save waits and the caller is %s",
  async (change) => {
    const expiresAt = (await db.session.findUniqueOrThrow({ where: { id: member.sessionId } }))
      .expiresAt;
    const gate = signal();
    const resume = signal();
    const answer = server.handlers[prefix + "pulls/31"]!;
    server.handlers[prefix + "pulls/31"] = async (url, init) => {
      gate.resolve();
      await resume.promise;
      return answer(url, init);
    };
    try {
      const pending = call(member, addPr, input());
      await Promise.race([
        gate.promise,
        pending.then(() => {
          throw new Error("Missing pull request lookup");
        }),
      ]);
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${id}::uuid FOR NO KEY UPDATE`;
        resume.resolve();
        await waitForLock(tx);
        await invalidate(change, tx);
      });
      expect((await pending).status).toBe(refused[change]);
      expect(await db.taskPullRequestLink.count({ where: scope() })).toBe(0);
    } finally {
      if (change === "expired")
        await db.session.update({ where: { id: member.sessionId }, data: { expiresAt } });
      resume.resolve();
    }
  },
);

it("checks session ownership at the data request and after cleanup", async () => {
  const saved = (await ok(await call(member, sessionCreate, input()), 201)).data;
  for (const stage of [3, 5]) {
    let count = 0;
    const start = await db.completedTimerSession.findUniqueOrThrow({ where: { id: sessionId } });
    const setStarter = (timerUserId: string) =>
      db.projectTimerRequest.updateMany({
        where: { ...scope(), requestKey: start.startRequestKey },
        data: { timerUserId },
      });
    await setStarter(member.userId);
    server.calls.mockClear();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const response = await server.calls(url, init);
      if (++count === stage) await setStarter(other.userId);
      return response;
    });
    const result = await call(member, "resolveCompletedSessionPullRequest", undefined, saved.id);
    expect(result.status).toBe(404);
    expect(result.headers.get("location")).toBeNull();
    expect(server.calls.mock.calls.some(([url]) => url.endsWith("/pulls/31"))).toBe(stage === 5);
  }
});

it("uses the shared counter and masks a confirmed loss on a Member open", async () => {
  const saved = (await ok(await call(member, taskCreate, issue()), 201)).data;
  const { connectionId } = await slots.findFirstOrThrow({ where: scope() });
  await slots.updateMany({ where: scope(), data: { verifiedAt: new Date(0) } });
  await db.rateLimit.create({
    data: {
      key: "github|automatic|" + connectionId,
      count: 20,
      lastRequest: BigInt(Date.now() + 600000),
    },
  });
  const open = () => call(other, "openTaskGitHubAttachment", undefined, saved.id);
  expect((await open()).status).toBe(429);
  await db.rateLimit.deleteMany();
  server.handlers[collaborator] = () => new Response(null, { status: 404 });
  const res = await open();
  expect(res.status).toBe(409);
  expect(await res.text()).not.toMatch(/role|connector|installation|githubUser/i);
  expect((await slots.findFirstOrThrow({ where: scope() })).accessLost).toBe(true);
});

it("serializes item saves with timer stop, assignment, membership, archive, time writes and transfer", async () => {
  const leave = await membership(member),
    remove = await membership(other);
  await updateProjectTimer(owner, id, {
    action: "start",
    projectId,
    revision: 0,
    requestKey: randomUUID(),
  });
  const since = new Date(Math.floor(Date.now() / 1000) * 1000 - 20000);
  await db.teamProjectTimer.updateMany({
    where: { workspaceId: id },
    data: { runningSince: since, lastTransitionAt: since },
  });
  let writes!: Promise<PromiseSettledResult<unknown>[]>;
  const answer = server.handlers[prefix + "issues/42"]!;
  const gate = signal();
  const resume = signal();
  server.handlers[prefix + "issues/42"] = async (url, init) => {
    gate.resolve();
    await resume.promise;
    return answer(url, init);
  };
  const item = call(member, taskCreate, issue());
  await gate.promise;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId}::uuid FOR NO KEY UPDATE`;
    resume.resolve();
    await waitForLock(tx);
    writes = Promise.allSettled([
      setTeamTaskAssignee(owner, id, projectId, taskId, { userId: null }),
      updateProjectTimer(owner, id, { action: "stop", revision: 1, requestKey: randomUUID() }),
      leaveTeam(member, id, leave),
      removeTeamMember(owner, id, remove),
      transferTeamOwnership(owner, id, remove),
      updateProject(owner, id, projectId, { archive: true, revision: 0 }),
      createTimeEntry(owner, id, projectId, {
        creationKey: randomUUID(),
        startsAt: "2026-01-01T10:00:00Z",
        endsAt: "2026-01-01T10:05:00Z",
      }),
    ]);
  });
  expect((await item).status).toBe(201);
  for (const result of await writes)
    if (result.status === "rejected")
      expect(["FORBIDDEN", "CONFLICT", "WORKSPACE_NOT_FOUND", "NOT_FOUND"]).toContain(
        result.reason.code,
      );
});

it("refuses a matching Team pilot even with legacy records", async () => {
  const saved = (await ok(await call(member, taskCreate, issue()), 201)).data;
  const pr = (await ok(await call(member, sessionCreate, input()), 201)).data;
  configureGitHubPilot(id);
  await db.completedTimerSessionPullRequest.update({
    where: { id: pr.id },
    data: { connectionId: null, accountId: null },
  });
  expect((await ok(await call(member, list))).data[0].pullRequest.canOpen).toBe(false);
  await disconnect();
  await slots.updateMany({
    where: scope(),
    data: {
      binding: getGitHubPilot(id)!.fingerprint,
      repositoryId: "44",
      name: "TestOwner/TestRepo",
      url: "https://github.com/TestOwner/TestRepo",
      verifiedAt: new Date(),
      revision: 1,
    },
  });
  server.calls.mockClear();
  expect((await ok(await call(member, taskList))).data[0].canOpen).toBe(false);
  expect((await ok(await call(member, list))).data[0].pullRequest.canOpen).toBe(false);
  for (const res of [
    await call(member, "resolveCompletedSessionPullRequest", undefined, pr.id),
    await call(member, "openTaskGitHubAttachment", undefined, saved.id),
    await call(member, taskCreate, issue(1)),
    await call(member, addPr, input()),
  ])
    expect(res.status).toBe(409);
  sessionId = await completed(id, projectId, member.userId);
  expect((await call(member, sessionCreate, input())).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("checks role and local connection state for Team write rights", async () => {
  const rights = async () => (await ok(await call(member, taskList))).rights;
  vi.stubEnv("GITHUB_APP_ID", "12");
  expect(await rights()).toEqual({ canAdd: false, canRemove: true });
  vi.stubEnv("GITHUB_APP_ID", "11");
  await slots.updateMany({ where: scope(), data: { revision: 2147483647 } });
  expect(await rights()).toEqual({ canAdd: false, canRemove: true });
  await db.workspaceMember.updateMany({
    where: { workspaceId: id, userId: member.userId },
    data: { role: "VIEWER" },
  });
  expect(await rights()).toEqual({ canAdd: false, canRemove: false });
  expect((await call(member, addPr, input())).status).toBe(403);
});

it("rejects a sibling project and a shared start key in another Team", async () => {
  const sibling = await db.project.create({
    data: { workspaceId: id, name: "Sibling", creationKey: randomUUID() },
  });
  const foreign = await createTeamWorkspace(db, owner.userId, [
    { userId: other.userId, role: "MEMBER" },
  ]);
  const request = await db.completedTimerSession.findUniqueOrThrow({ where: { id: sessionId } });
  const project = await db.project.create({
    data: { workspaceId: foreign, name: "Foreign", creationKey: randomUUID() },
  });
  await db.projectTimerRequest.create({
    data: {
      workspaceId: foreign,
      projectId: project.id,
      requestKey: request.startRequestKey,
      memberRequestKey: randomUUID(),
      timerUserId: other.userId,
      action: "start",
      inputRevision: 0,
    },
  });
  expect((await call(other, "listCompletedSessionGitHubAttachments")).status).toBe(404);
  const sameKey = await db.completedTimerSession.create({
    data: {
      workspaceId: foreign,
      projectId: project.id,
      startRequestKey: request.startRequestKey,
      stoppedAt: new Date(),
    },
  });
  const result = await readContext(other, foreign, project.id, {
    request: { parent: { sessionId: sameKey.id }, change: true },
  });
  expect(result.canChange).toBe(true);
  projectId = sibling.id;
  for (const response of [
    await call(owner, taskList),
    await call(owner, "listPullRequestLinks"),
    await call(owner, "listCompletedSessionGitHubAttachments"),
    await call(owner, sessionCreate, input()),
    await call(owner, addPr, input()),
  ])
    expect(response.status).toBe(404);
  expect(server.calls).not.toHaveBeenCalled();
});

it("requires a single valid parent before the query", async () => {
  for (const parent of [{ taskId, sessionId }, { taskId: "bad" }, {}]) {
    await expect(
      readContext(owner, id, projectId, {
        request: { parent: parent as { taskId: string }, change: false },
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
});

it("checks membership versions after the project lock even for removal", async () => {
  const link = (await ok(await call(member, addPr, input()), 201)).data;
  let pending!: Promise<Response>;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${id}::uuid FOR NO KEY UPDATE`;
    pending = call(member, "removePullRequestLink", { revision: 0 }, link.id);
    await waitForLock(tx);
    await tx.workspaceMember.updateMany({
      where: { workspaceId: id, userId: member.userId },
      data: { membershipVersion: randomUUID() },
    });
  });
  expect((await pending).status).toBe(409);
  expect((await ok(await call(owner, "listPullRequestLinks"))).data).toEqual([link]);
});

it("checks each assignment separately in the same project", async () => {
  taskId = (
    await db.task.create({
      data: { ...scope(), title: "Unassigned", type: "FEATURE", creationKey: randomUUID() },
    })
  ).id;
  expect((await ok(await call(member, taskList))).rights).toEqual({
    canAdd: false,
    canRemove: false,
  });
  expect((await call(member, addPr, input())).status).toBe(403);
  taskId = randomUUID();
  expect((await call(owner, taskList)).status).toBe(404);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects a new membership between the receipt lookup and the first GitHub request", async () => {
  const limit = limits.limitRequestsPerMinute;
  vi.spyOn(limits, "limitRequestsPerMinute").mockImplementation(async (key, max, tx) => {
    await limit(key, max, tx);
    if (key.startsWith("github|link|"))
      await db.workspaceMember.updateMany({
        where: { workspaceId: id, userId: member.userId },
        data: { membershipVersion: randomUUID() },
      });
  });
  expect((await call(member, addPr, input())).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rolls back a removal if the session expires during the update", async () => {
  const receipt = (await ok(await call(member, taskCreate, issue()), 201)).data;
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  let updated = false;
  vi.spyOn(client, "query").mockImplementation(function (this: Client, config, ...rest: unknown[]) {
    if (config.text?.includes('UPDATE "public"."GitHubAttachment"')) updated = true;
    if (updated && config.text?.includes("clock_timestamp() AS now")) {
      config = {
        ...config,
        text: config.text.replace("clock_timestamp()", "clock_timestamp() + interval '1 year'"),
      };
    }
    return Reflect.apply(run, this, [config, ...rest]);
  });
  expect((await call(member, "removeTaskGitHubAttachment", undefined, receipt.id)).status).toBe(
    401,
  );
  expect((await ok(await call(member, taskList))).data).toMatchObject([{ id: receipt.id }]);
});
