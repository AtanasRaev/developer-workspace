import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as accountExport } from "@/app/api/v1/account/export.zip/route";
import { GET as workspaceExport } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { getDb } from "@/lib/db";
import {
  createGitHubAttachment as create,
  listGitHubAttachments as list,
  removeGitHubAttachment as remove,
} from "@/modules/github-repositories/attachments";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { apiRequest } from "../setup/api-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => db.$disconnect());

const issue = { kind: "ISSUE", number: 37, nodeId: "private-node-id" } as const;
const branch = { kind: "BRANCH", name: "Fix/日本語/🚀", initialTipSha: "a".repeat(40) } as const;
const commit = { kind: "COMMIT", sha: "b".repeat(40) } as const;

async function fixture() {
  const { userId, cookie } = await createSignedInUser(db, "attachments@example.test");
  const owner = {
    authMethod: "session" as const,
    userId,
    sessionId: (await db.session.findFirstOrThrow({ where: { userId } })).id,
  };
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: "Project", creationKey: randomUUID() },
  });
  const scope = { workspaceId, projectId };
  const { id: taskId } = await db.task.create({
    data: { ...scope, creationKey: randomUUID(), title: "Task", type: "FEATURE" },
  });
  const { requestKey } = await db.projectTimerRequest.create({
    data: { ...scope, requestKey: randomUUID(), inputRevision: 0, action: "start" },
  });
  const { id: sessionId } = await db.completedTimerSession.create({
    data: { ...scope, startRequestKey: requestKey, stoppedAt: new Date() },
  });
  const repositoryId = 123;
  const accountId = 456;
  vi.stubEnv(
    "GITHUB_PILOT_BINDING",
    JSON.stringify({
      workspaceId,
      appId: 1,
      installationId: 2,
      accountType: "User",
      accountId,
      repositoryId,
    }),
  );
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "unused-synthetic-key");
  const { fingerprint: binding } = getGitHubPilot(workspaceId)!;
  const repositoryName = "example/project";
  const connectionRevision = 3;
  await db.projectGitHubRepository.create({
    data: {
      ...scope,
      binding,
      revision: connectionRevision,
      repositoryId: String(repositoryId),
      name: repositoryName,
      url: `https://github.com/${repositoryName}`,
      verifiedAt: new Date(),
    },
  });
  function facts(target: Parameters<typeof create>[2]["target"]) {
    return {
      repositoryName,
      repositoryId,
      accountId,
      binding,
      connectionRevision,
      creationKey: randomUUID(),
      target,
    };
  }
  return {
    owner,
    cookie,
    scope,
    task: { ...scope, taskId },
    session: { ...scope, sessionId },
    facts,
  };
}

it("serializes retries and duplicate targets separately for each parent", async () => {
  const { owner, task, session, facts } = await fixture();
  const request = facts(issue);
  const [a, b] = await Promise.all([create(owner, task, request), create(owner, task, request)]);
  expect(a).toEqual(b);
  expect(a.connectionRevision).toBe(3);
  expect(a.id[14]).toBe("7");
  for (const change of [
    { target: commit },
    { target: { ...issue, number: 38 } },
    { connectionRevision: 4 },
  ]) {
    await expect(create(owner, task, { ...request, ...change })).rejects.toMatchObject({
      code: "CONFLICT",
      details: [{ code: "attachment_creation_key_reused" }],
    });
  }
  await create(owner, session, request);
  for (const parent of [task, session]) {
    const results = await Promise.allSettled([
      create(owner, parent, facts(branch)),
      create(owner, parent, facts({ ...branch, initialTipSha: commit.sha })),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results).toContainEqual(
      expect.objectContaining({
        status: "rejected",
        reason: expect.objectContaining({ code: "CONFLICT" }),
      }),
    );
    const items = await list(owner, parent);
    expect(items.map((row) => row.kind)).toEqual(["BRANCH", "ISSUE"]);
    expect(items[0]).toMatchObject({ name: branch.name });
  }
  await create(owner, task, facts({ ...branch, name: branch.name.toLowerCase() }));
  await create(owner, task, facts({ ...branch, name: "界".repeat(1024) }));
});

it("clears targets, retains receipts, and leaves replacements intact on stale removal", async () => {
  const { owner, task, facts } = await fixture();
  for (const target of [issue, branch, commit]) {
    const request = facts(target);
    const { id } = await create(owner, task, request);
    const where = { id };
    const original = await db.gitHubAttachment.findUniqueOrThrow({ where });
    await remove(owner, task, id);
    const cleared = await db.gitHubAttachment.findUniqueOrThrow({ where });
    expect(cleared).toEqual({
      ...original,
      removedAt: expect.any(Date),
      removedBy: owner.userId,
      repositoryId: null,
      repositoryName: null,
      accountId: null,
      issueNumber: null,
      issueNodeId: null,
      branchName: null,
      initialTipSha: null,
      commitSha: null,
      targetKey: null,
    });
    expect(cleared.createdBy).toBe(owner.userId);
    await expect(create(owner, task, request)).rejects.toMatchObject({
      code: "CONFLICT",
      details: [{ code: "attachment_create_removed" }],
    });
    const replacement = await create(owner, task, facts(target));
    expect(await remove(owner, task, id)).toEqual({ id });
    expect(await db.gitHubAttachment.findUniqueOrThrow({ where })).toEqual(cleared);
    expect(await list(owner, task)).toContainEqual(expect.objectContaining({ id: replacement.id }));
  }
});

it("keeps the PR slot independent and serializes the last of 20 mixed attachments", async () => {
  const { owner, session, task, facts } = await fixture();
  await db.completedTimerSessionPullRequest.create({
    data: {
      ...session,
      number: 1n,
      repositoryId: "123",
      repositoryName: "example/project",
      connectionRevision: 3,
      creationKey: randomUUID(),
    },
  });
  const first = await create(owner, session, facts(issue));
  await create(owner, session, facts(branch));
  const addCommit = (i: number) =>
    create(owner, session, facts({ kind: "COMMIT", sha: i.toString(16).padStart(40, "0") }));
  for (let i = 1; i <= 17; i++) await addCommit(i);
  const final = await Promise.allSettled([addCommit(18), addCommit(19)]);
  expect(final.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  await expect(addCommit(20)).rejects.toMatchObject({
    code: "CONFLICT",
    details: [{ code: "attachment_limit" }],
  });
  expect(await list(owner, session)).toHaveLength(20);
  await create(owner, task, facts(issue));
  await remove(owner, session, first.id);
  await addCommit(20);
  expect(await db.completedTimerSessionPullRequest.count()).toBe(1);
});

it("checks binding, revision and target format, and permits offline reads, retries and removal", async () => {
  const { owner, scope, task, facts } = await fixture();
  await db.task.update({ where: { id: task.taskId }, data: { archivedAt: new Date() } });
  const request = facts(branch);
  for (const change of [
    { binding: "0".repeat(64) },
    { accountId: 7 },
    { repositoryId: 7 },
    { connectionRevision: 2 },
  ]) {
    await expect(create(owner, task, { ...request, ...change })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  }
  for (const target of [
    { ...branch, name: "bad..ref" },
    { ...branch, initialTipSha: "0".repeat(39) },
    { ...commit, sha: "A".repeat(40) },
    { ...issue, number: 0 },
  ]) {
    await expect(create(owner, task, facts(target))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  }
  const link = await create(owner, task, request);
  const retry = {
    ...request,
    target: { ...branch, initialTipSha: commit.sha },
    repositoryName: "example/renamed",
  };
  expect(await create(owner, task, retry)).toEqual(link);
  await db.projectGitHubRepository.update({
    where: { workspaceId_projectId: scope },
    data: { revision: 4, accessLost: true, url: null },
  });
  await expect(
    create(owner, task, { ...facts(commit), connectionRevision: 4 }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await db.projectGitHubRepository.deleteMany({ where: scope });
  vi.stubEnv("GITHUB_PILOT_BINDING", "");
  expect(await list(owner, task)).toMatchObject([
    { name: branch.name, initialTipSha: branch.initialTipSha },
  ]);
  expect(await create(owner, task, request)).toEqual(link);
  await expect(create(owner, task, facts(commit))).rejects.toMatchObject({ code: "CONFLICT" });
  await remove(owner, task, link.id);
  expect(await list(owner, task)).toEqual([]);
});

it("allows only reads and confirmed retries after project archive", async () => {
  const { owner, scope, session, facts } = await fixture();
  const request = facts(commit);
  const link = await create(owner, session, request);
  const removed = await create(owner, session, facts(issue));
  await remove(owner, session, removed.id);
  await db.project.update({ where: { id: scope.projectId }, data: { archivedAt: new Date() } });
  expect(await create(owner, session, request)).toEqual(link);
  expect(await remove(owner, session, removed.id)).toEqual({ id: removed.id });
  for (const attempt of [
    () => create(owner, session, facts(branch)),
    () => remove(owner, session, link.id),
  ]) {
    await expect(attempt()).rejects.toMatchObject({
      code: "CONFLICT",
      details: [{ code: "github_archived" }],
    });
  }
  expect(await list(owner, session)).toMatchObject([{ id: link.id }]);
});

it("scopes every operation to the Personal owner, project and parent", async () => {
  const { owner, task, session, scope, facts } = await fixture();
  const { id } = await create(owner, task, facts(issue));
  const other = await createSignedInUser(db, "other-owner@example.test");
  const team = await createTeamWorkspace(db, owner.userId);
  const foreign = await db.workspace.findFirstOrThrow({ where: { ownerId: other.userId } });
  const project = await db.project.create({
    data: { workspaceId: scope.workspaceId, creationKey: randomUUID(), name: "Other" },
  });
  for (const [parent, code] of [
    [{ ...task, workspaceId: team }, "NOT_FOUND"],
    [{ ...session, workspaceId: foreign.id }, "WORKSPACE_NOT_FOUND"],
    [{ ...task, projectId: project.id }, "NOT_FOUND"],
    [{ ...task, projectId: "invalid" }, "NOT_FOUND"],
    [{ ...session, sessionId: randomUUID() }, "NOT_FOUND"],
  ] as const) {
    await expect(list(owner, parent)).rejects.toMatchObject({ code });
    await expect(create(owner, parent, facts(commit))).rejects.toMatchObject({ code });
    await expect(remove(owner, parent, id)).rejects.toMatchObject({ code });
  }
  await expect(list({ ...owner, userId: other.userId }, task)).rejects.toMatchObject({
    code: "WORKSPACE_NOT_FOUND",
  });
  await expect(remove(owner, session, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(remove(owner, task, "invalid")).rejects.toMatchObject({ code: "NOT_FOUND" });
  const token = {
    ...scope,
    userId: owner.userId,
    authMethod: "token",
    purpose: "TASK_READ",
    control: false,
  } as const;
  await expect(list(token, task)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  expect(await list(owner, task)).toHaveLength(1);
});

it("enforces scoped parents, complete targets, receipt keys and active uniqueness in PostgreSQL", async () => {
  const { owner, task, session, scope, facts } = await fixture();
  const foreign = await createTeamWorkspace(db, owner.userId);
  const { id: foreignProject } = await db.project.create({
    data: { workspaceId: foreign, creationKey: randomUUID(), name: "Other" },
  });
  for (const parent of [task, session]) {
    const { id } = await create(owner, parent, facts(issue));
    const where = { id };
    const row = await db.gitHubAttachment.findUniqueOrThrow({ where });
    expect(row.targetKey).toBe(createHash("sha256").update("37").digest("hex"));
    for (const patch of [
      { taskId: null, sessionId: null },
      { taskId: task.taskId, sessionId: session.sessionId },
      { connectionRevision: -1 },
      { repositoryId: null },
      { accountId: "abc" },
      { issueNumber: null },
      { issueNodeId: null },
      { branchName: "wrong" },
      { targetKey: "0".repeat(64) },
      { removedAt: new Date(), removedBy: owner.userId },
      {
        kind: "BRANCH" as const,
        issueNumber: null,
        issueNodeId: null,
        branchName: "37",
        initialTipSha: "F".repeat(40),
      },
      { kind: "COMMIT" as const, issueNumber: null, issueNodeId: null, commitSha: "37" },
    ]) {
      await expect(db.gitHubAttachment.update({ where, data: patch })).rejects.toMatchObject({
        meta: { driverAdapterError: { cause: { code: "23514" } } },
      });
    }
    await expect(
      db.gitHubAttachment.update({
        where,
        data: { workspaceId: foreign, projectId: foreignProject },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    const duplicate = { ...row, id: randomUUID() };
    await expect(
      db.gitHubAttachment.create({ data: { ...duplicate, creationKey: randomUUID() } }),
    ).rejects.toMatchObject({ code: "P2002" });
    await remove(owner, parent, id);
    await expect(db.gitHubAttachment.create({ data: duplicate })).rejects.toMatchObject({
      code: "P2002",
    });
    await create(owner, parent, facts(commit));
  }
  await db.task.delete({ where: { id: task.taskId } });
  expect(await db.gitHubAttachment.count({ where: scope })).toBe(2);
  await db.completedTimerSession.delete({ where: { id: session.sessionId } });
  expect(await db.gitHubAttachment.count({ where: scope })).toBe(0);
});

it("exports only active targets in the Personal owner's workspace ZIP after disconnect", async () => {
  const { owner, task, session, scope, cookie, facts } = await fixture();
  const removed = await create(owner, task, facts(commit));
  await remove(owner, task, removed.id);
  const a = await create(owner, task, facts(issue));
  const b = await create(owner, session, facts(branch));
  const c = await create(owner, session, facts(commit));
  await db.projectGitHubRepository.deleteMany({ where: scope });
  const download = async (id: string) =>
    exportFiles(
      await apiRequest(workspaceExport, `/workspaces/${id}/export.zip`, { cookie, params: { id } }),
    );
  const files = await download(scope.workspaceId);
  expect(JSON.parse(files["manifest.json"]!)).toMatchObject({
    schemaVersion: 1,
    counts: { githubAttachments: 3 },
  });
  const base = {
    ...scope,
    repositoryId: "123",
    repositoryName: "example/project",
    createdAt: expect.any(String),
    taskId: null,
    sessionId: null,
    issueNumber: null,
    branchName: null,
    initialTipSha: null,
    commitSha: null,
  };
  expect(JSON.parse(files["githubAttachments.json"]!)).toEqual(
    expect.arrayContaining([
      { ...base, id: a.id, kind: "ISSUE", taskId: task.taskId, issueNumber: "37" },
      {
        ...base,
        id: b.id,
        kind: "BRANCH",
        sessionId: session.sessionId,
        branchName: branch.name,
        initialTipSha: branch.initialTipSha,
      },
      { ...base, id: c.id, kind: "COMMIT", sessionId: session.sessionId, commitSha: commit.sha },
    ]),
  );
  expect(Object.values(files).join("")).not.toContain(issue.nodeId);
  const team = await createTeamWorkspace(db, owner.userId);
  for (const excluded of [
    await download(team),
    await exportFiles(await apiRequest(accountExport, "/account/export.zip", { cookie })),
  ]) {
    expect(excluded).not.toHaveProperty("githubAttachments.json");
    expect(JSON.parse(excluded["manifest.json"]!).counts).not.toHaveProperty("githubAttachments");
    expect(Object.values(excluded).join("")).not.toContain(branch.name);
  }
});
