import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import {
  createWorkspaceFixture,
  operationRequest,
  writeHeaders,
} from "../setup/authorization-fixtures";
import { connectRepository } from "../setup/authorization-github";
import {
  attachmentProvider,
  branchTokenPermissions,
  issueTokenPermissions,
  repository,
} from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => db.$disconnect());

const sha = "a".repeat(40);
const commit = { kind: "COMMIT", sha };
const issue = { kind: "ISSUE", number: 7 };
const branch = { kind: "BRANCH", name: "Fix/δ/🚀" };
const input = (target: object) => ({ creationKey: randomUUID(), connectionRevision: 1, ...target });
const issueBody = {
  number: 7,
  state: "open",
  node_id: "original",
  repository_url: "https://api.github.com/repos/TestOwner/TestRepo",
};
const ref = (tip: string) =>
  Response.json({ ref: `refs/heads/${branch.name}`, object: { type: "commit", sha: tip } });

async function fixture() {
  const owner = await createSignedInUser(db, "attachments-api@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  const project = await createWorkspaceFixture(id, owner, "Test");
  await connectRepository(project, owner);
  const { projectId, taskId } = project;
  const scope = { workspaceId: id, projectId };
  const { requestKey } = await db.projectTimerRequest.create({
    data: { ...scope, requestKey: randomUUID(), action: "start", inputRevision: 0 },
  });
  const { id: sessionId } = await db.completedTimerSession.create({
    data: { ...scope, startRequestKey: requestKey, stoppedAt: new Date() },
  });
  function collection(parent: "Task" | "CompletedSession") {
    const params = { id, projectId, taskId, sessionId };
    function request(action: string, attachmentId?: string, body?: string) {
      return operationRequest(
        `${action}${parent}GitHubAttachment${action === "list" ? "s" : ""}`,
        {
          headers: writeHeaders,
          cookie: owner.cookie,
          params: { ...params, ...(attachmentId && { attachmentId }) },
          body,
        },
        false,
      );
    }
    return {
      post: (body: object | string) =>
        request("create", undefined, typeof body === "string" ? body : JSON.stringify(body)),
      open: (id: string) => request("open", id),
      list: () => request("list"),
      remove: (id: string, body?: string) => request("remove", id, body),
    };
  }
  return {
    task: collection("Task"),
    session: collection("CompletedSession"),
    scope,
    taskId,
    userId: owner.userId,
  };
}

async function data(response: Response, status = 200) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data;
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.has("location")).toBe(false);
  expect((await response.json()).error.code).toBe(code);
}

it("saves the initial branch tip, follows the ref after repository rename and permits archived opens and retries", async () => {
  const { session, scope } = await fixture();
  expect(await (await session.list()).json()).not.toHaveProperty("rights");
  const body = input(branch);
  const fetch = attachmentProvider(() => ref(sha), branchTokenPermissions);
  const receipt = await data(await session.post(body), 201);
  expect(receipt).toEqual({ id: expect.any(String), connectionRevision: 1 });
  await db.project.update({ where: { id: scope.projectId }, data: { archivedAt: new Date() } });
  expect(await data(await session.post(body), 201)).toEqual(receipt);
  await error(await session.post(input(commit)), 409, "CONFLICT");
  await error(await session.remove(receipt.id), 409, "CONFLICT");
  expect(fetch).toHaveBeenCalledTimes(5);
  const next = "b".repeat(40);
  const renamed = attachmentProvider(() => ref(next), branchTokenPermissions, {
    repositories: () =>
      Response.json({ total_count: 1, repositories: [repository("TestOwner/Renamed")] }),
  });
  const opened = await session.open(receipt.id);
  expect(opened.status).toBe(303);
  expect(opened.headers.get("location")).toBe(
    `https://github.com/TestOwner/Renamed/commit/${next}`,
  );
  expect(opened.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await data(await session.list())).toEqual([
    {
      id: receipt.id,
      ...branch,
      repositoryName: "TestOwner/TestRepo",
      createdAt: expect.any(String),
      canOpen: true,
      initialTipSha: sha,
    },
  ]);
  expect(renamed).toHaveBeenCalledTimes(5);
});

it("keeps a verified commit and pauses new lookups when token revocation is throttled", async () => {
  const { task } = await fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const fetch = attachmentProvider(() => Response.json({ sha }), branchTokenPermissions, {
    cleanup: () => new Response(null, { status: 429, headers: { "Retry-After": "90" } }),
  });
  const { id } = await data(await task.post(input(commit)), 201);
  expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");

  const next = attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
  clock.mockReturnValue(now + 89_999);
  await error(await task.open(id), 503, "SERVICE_UNAVAILABLE");
  expect(next).not.toHaveBeenCalled();
  clock.mockReturnValue(now + 90_000);
  expect((await task.open(id)).status).toBe(303);
  expect(next).toHaveBeenCalledTimes(5);
});

it("checks issue node identity and keeps the connection after revocation, transfers and throttling", async () => {
  const { task, scope, taskId } = await fixture();
  await db.task.update({ where: { id: taskId }, data: { archivedAt: new Date() } });
  const where = { workspaceId_projectId: scope };
  const original = await db.projectGitHubRepository.findUniqueOrThrow({ where });
  attachmentProvider(() => Response.json(issueBody), issueTokenPermissions);
  const body = input(issue);
  const { id } = await data(await task.post(body), 201);
  expect((await db.gitHubAttachment.findUniqueOrThrow({ where: { id } })).issueNodeId).toBe(
    "original",
  );
  attachmentProvider(
    () => Response.json({ ...issueBody, node_id: "different" }),
    issueTokenPermissions,
  );
  await error(await task.open(id), 409, "CONFLICT");
  attachmentProvider(() => Response.json(issueBody), issueTokenPermissions, {
    repositories: () =>
      Response.json({
        total_count: 1,
        repositories: [repository("NewOwner/TestRepo", { owner: { id: 55, type: "User" } })],
      }),
  });
  await error(await task.open(id), 409, "CONFLICT");
  for (const status of [404, 403, 429]) {
    const fetch = attachmentProvider(() => new Response(null, { status }), issueTokenPermissions);
    if (status === 404) await error(await task.open(id), 409, "CONFLICT");
    else await error(await task.open(id), 503, "SERVICE_UNAVAILABLE");
    expect(fetch).toHaveBeenCalledTimes(5);
  }
  expect(await db.projectGitHubRepository.findUnique({ where })).toEqual(original);
  await db.projectGitHubRepository.delete({ where });
  const offline = vi.fn();
  vi.stubGlobal("fetch", offline);
  expect(await data(await task.list())).toEqual([
    {
      id,
      ...issue,
      repositoryName: "TestOwner/TestRepo",
      canOpen: false,
      createdAt: expect.any(String),
    },
  ]);
  expect(await data(await task.post(body), 201)).toEqual({ id, connectionRevision: 1 });
  await error(await task.open(id), 409, "CONFLICT");
  expect(await data(await task.remove(id))).toEqual({ id });
  expect(await data(await task.remove(id))).toEqual({ id });
  await error(await task.post(body), 409, "CONFLICT");
  expect(offline).not.toHaveBeenCalled();
});

it("rejects malformed or oversized input before verification and accepts escaped names up to 8192 bytes", async () => {
  const { task } = await fixture();
  const fetch = attachmentProvider(
    () =>
      Response.json({ ref: "refs/heads/" + "界".repeat(1024), object: { type: "commit", sha } }),
    branchTokenPermissions,
  );
  for (const target of [
    { ...commit, sha: sha.slice(1) },
    { ...commit, sha: sha.toUpperCase() },
    { ...branch, name: "a@{b" },
    { ...issue, number: Number.MAX_SAFE_INTEGER + 1 },
    { ...issue, number: 0 },
    { ...issue, name: "main" },
    { ...commit, url: "https://example.com" },
    { ...issue, nodeId: "untrusted" },
    { ...branch, initialTipSha: sha },
  ])
    await error(await task.post(input(target)), 400, "VALIDATION_ERROR");
  const json = JSON.stringify(input({ ...branch, name: "界".repeat(1024) })).replaceAll(
    "界",
    "\\u754c",
  );
  await error(await task.post(json.padEnd(8193)), 413, "PAYLOAD_TOO_LARGE");
  expect(fetch).not.toHaveBeenCalled();
  const { id } = await data(await task.post(json.padEnd(8192)), 201);
  await error(await task.remove(id, "{}"), 413, "PAYLOAD_TOO_LARGE");
});

it("shares the quota across parents, create and open, including failed attempts", async () => {
  const { userId, session, task } = await fixture();
  const body = input(commit);
  const fetch = attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
  const receipt = await data(await task.post(body), 201);
  const where = { key: `github-attachment|${userId}` };
  expect((await db.rateLimit.findUniqueOrThrow({ where })).count).toBe(1);
  // Keep the synthetic counter in the same window even across a minute boundary.
  await db.rateLimit.update({
    where,
    data: { count: 18, lastRequest: BigInt(Date.now() + 60_000) },
  });
  await error(await task.post(input(commit)), 409, "CONFLICT");
  await error(await task.post({ ...body, sha: "c".repeat(40) }), 409, "CONFLICT");
  await error(await task.open(randomUUID()), 404, "NOT_FOUND");
  expect((await task.open(receipt.id)).headers.get("location")).toBe(
    `https://github.com/TestOwner/TestRepo/commit/${sha}`,
  );
  expect(fetch).toHaveBeenCalledTimes(10);
  const failed = attachmentProvider(
    () => new Response(null, { status: 500 }),
    issueTokenPermissions,
  );
  await error(await session.post(input(issue)), 503, "SERVICE_UNAVAILABLE");
  expect((await db.rateLimit.findUniqueOrThrow({ where })).count).toBe(20);
  await error(await task.open(receipt.id), 429, "RATE_LIMITED");
  await error(await session.post(input(commit)), 429, "RATE_LIMITED");
  expect(await data(await task.post(body), 201)).toEqual(receipt);
  expect(await data(await task.list())).toHaveLength(1);
  expect(await data(await task.remove(receipt.id))).toEqual({ id: receipt.id });
  expect(failed).toHaveBeenCalledTimes(5);
  await db.rateLimit.update({ where, data: { lastRequest: 0n } });
  attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
  await data(await session.post(input(commit)), 201);
  expect((await db.rateLimit.findUniqueOrThrow({ where })).count).toBe(1);
});

it.each(["archive", "disconnect", "departure"])(
  "rechecks create after %s during lookup",
  async (change) => {
    const { session, scope, userId } = await fixture();
    attachmentProvider(async () => {
      if (change === "archive")
        await db.project.update({
          where: { id: scope.projectId },
          data: { archivedAt: new Date() },
        });
      if (change === "disconnect")
        await db.projectGitHubRepository.delete({ where: { workspaceId_projectId: scope } });
      if (change === "departure")
        await db.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: scope.workspaceId, userId } },
        });
      return Response.json({ sha });
    }, branchTokenPermissions);
    const response = await session.post(input(commit));
    if (change === "departure") {
      await error(response, 404, "WORKSPACE_NOT_FOUND");
      await error(await session.list(), 404, "WORKSPACE_NOT_FOUND");
    } else await error(response, 409, "CONFLICT");
    expect(await db.gitHubAttachment.count()).toBe(0);
  },
);

it.each(["revision", "removal", "departure"])(
  "rechecks open after %s during lookup",
  async (change) => {
    const { task, scope, userId } = await fixture();
    attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
    const { id } = await data(await task.post(input(commit)), 201);
    attachmentProvider(async () => {
      if (change === "revision")
        await db.projectGitHubRepository.update({
          where: { workspaceId_projectId: scope },
          data: { revision: 2 },
        });
      if (change === "removal") await data(await task.remove(id));
      if (change === "departure")
        await db.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: scope.workspaceId, userId } },
        });
      return Response.json({ sha });
    }, branchTokenPermissions);
    const response = await task.open(id);
    if (change === "departure") await error(response, 404, "WORKSPACE_NOT_FOUND");
    else if (change === "revision") await error(response, 409, "CONFLICT");
    else await error(response, 404, "NOT_FOUND");
  },
);

it("returns the winning receipt when a concurrent retry completes during verification", async () => {
  const { task } = await fixture();
  const body = input(commit);
  let winner;
  attachmentProvider(async () => {
    attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
    winner = await data(await task.post(body), 201);
    return new Response(null, { status: 500 });
  }, branchTokenPermissions);
  expect(await data(await task.post(body), 201)).toEqual(winner);
  expect(await db.gitHubAttachment.count()).toBe(1);
});

it("rejects managed owners on task and session writes and preserves the original name after rename", async () => {
  const { task, session } = await fixture();
  for (const parent of [task, session]) {
    let name = "TestOwner/Original_Name";
    attachmentProvider(() => ref(sha), branchTokenPermissions, {
      repositories: () => Response.json({ total_count: 1, repositories: [repository(name)] }),
    });
    const { id } = await data(await parent.post(input(branch)), 201);
    name = "test_managed/NewName";
    const opened = await parent.open(id);
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe(`https://github.com/${name}/commit/${sha}`);
    attachmentProvider(() => Response.json({ sha }), branchTokenPermissions, {
      repositories: () => Response.json({ total_count: 1, repositories: [repository(name)] }),
    });
    const refused = await parent.post(input(commit));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.details[0].code).toBe("github_owner_unsupported");
    expect(await data(await parent.list())).toMatchObject([
      { repositoryName: "TestOwner/Original_Name" },
    ]);
  }
});
