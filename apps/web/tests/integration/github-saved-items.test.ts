import { readFile } from "node:fs/promises";
import { signedAccessEvent } from "../setup/github-access-event";
import { loopbackTestUrl } from "../setup/integration";
import { randomUUID } from "node:crypto";
import { Client, Pool, type QueryConfig, type QueryResult } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import * as logger from "@/lib/logger";
import { canOpenSaved } from "@/modules/github-repositories/items";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { savedConnection } from "../fixtures/github-connection";
import { operationRequest, writeHeaders } from "../setup/authorization-fixtures";
import { fakeApp, githubUser, installation, issued, lookup, role } from "../setup/github-app";
import {
  configureGitHubPilot,
  installation as pilotInstallation,
  mockGitHub,
  issueInstallationPermissions as permissions,
  repository,
} from "../setup/github-pilot";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { exportFiles } from "../setup/export-zip";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const slots = db.projectGitHubRepository;
const links = db.completedTimerSessionPullRequest;
const sha = "a".repeat(40);
const issue = { kind: "ISSUE", number: 7 };
const branch = { kind: "BRANCH", name: "fix/topic" };
const commit = { kind: "COMMIT", sha };
const pr = { number: 31 };
const input = (target: object = pr) => ({
  ...target,
  connectionRevision: 1,
  creationKey: randomUUID(),
});
const path = "/repos/TestOwner/TestRepo/";
const pull = path + "pulls/31";
const ticket = path + "issues/7";
const ref = path + "git/ref/heads/fix/topic";
const gitCommit = path + "git/commits/" + sha;
const url = "https://github.com/TestOwner/TestRepo";
function pullBody(name = "TestOwner/TestRepo") {
  return {
    ...pr,
    state: "open",
    base: { repo: { id: 44 } },
    html_url: "https://github.com/" + name + "/pull/31",
  };
}
const issueBody = {
  ...issue,
  state: "closed",
  node_id: "node",
  repository_url: "https://api.github.com" + path.slice(0, -1),
};
let server: ReturnType<typeof fakeApp>;
const paths = () => server.calls.mock.calls.map(([url]) => new URL(url).pathname);
function install(grants: object = permissions) {
  server.handlers[lookup[0]!] = () =>
    Response.json({ ...installation, permissions: grants, repository_selection: "all" });
}
function repo(name: string) {
  server.handlers[lookup[2]!] = () =>
    Response.json({ total_count: 1, repositories: [repository(name)] });
  server.handlers["/repos/" + name + "/collaborators/" + githubUser.login + "/permission"] = () =>
    Response.json(role);
  server.handlers["/repos/" + name + "/pulls/31"] = () => Response.json(pullBody(name));
}
async function fixture() {
  const { userId, cookie } = await createSignedInUser(db, randomUUID() + "@example.com");
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Synthetic", creationKey: randomUUID() },
  });
  const scope = { workspaceId: id, projectId };
  const { id: taskId } = await db.task.create({
    data: { ...scope, creationKey: randomUUID(), title: "Synthetic", type: "FEATURE" },
  });
  const startRequestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: { ...scope, requestKey: startRequestKey, action: "start", inputRevision: 0 },
  });
  const { id: sessionId } = await db.completedTimerSession.create({
    data: { ...scope, startRequestKey, stoppedAt: new Date() },
  });
  const data = {
    ...savedConnection(id, projectId, userId),
    name: "TestOwner/TestRepo",
    url,
    listPermissions: 7,
    permissionsRevision: 1,
    verifiedAt: new Date(),
  };
  const slot = await slots.create({ data });
  return { params: { id, projectId, taskId, sessionId }, scope, userId, cookie, data, slot };
}
let a: Awaited<ReturnType<typeof fixture>>;
function call(operation: string, body?: object, id?: string) {
  return operationRequest(
    operation,
    {
      headers: writeHeaders,
      cookie: a.cookie,
      params: { ...a.params, ...(id && { attachmentId: id, associationId: id, linkId: id }) },
      body: JSON.stringify(body),
    },
    false,
  );
}
function attachments(parent: "Task" | "CompletedSession") {
  const name = parent + "GitHubAttachment";
  return {
    create: (body: object) => call("create" + name, body),
    list: () => call("list" + name + "s"),
    open: (id: string) => call("open" + name, undefined, id),
    remove: (id: string) => call("remove" + name, undefined, id),
  };
}
const task = attachments("Task");
const session = attachments("CompletedSession");
const taskPr = (body: object) => call("createConnectedPullRequestLink", body);
const sessionPr = (body: object) => call("createCompletedSessionAssociation", body);
const openPr = (id: string) => call("resolveCompletedSessionPullRequest", undefined, id);
const sessions = () => call("listCompletedTimerSessions");
const removePr = (associationId: string) =>
  call("removeCompletedSessionAssociation", { associationId });
const current = () => slots.findFirstOrThrow({ where: a.scope });
async function data(res: Response, status = 200) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(status);
  return body.data;
}
async function failure(res: Response, code: string, status = 409) {
  expect(res.status).toBe(status);
  expect((await res.json()).error.details[0].code).toBe(code);
}
function redirect(res: Response, destination: string) {
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(destination);
}
async function disconnect(target = slots) {
  await target.updateMany({
    where: a.scope,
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
}
async function reconnect() {
  await disconnect();
  await slots.updateMany({ where: a.scope, data: a.data });
}
async function lose() {
  await slots.updateMany({
    where: a.scope,
    data: { accessLost: true, url: null, lossReason: "role_lost" },
  });
}
const archive = () =>
  db.project.update({ where: { id: a.params.projectId }, data: { archivedAt: new Date() } });
beforeEach(async () => {
  await resetTestDatabase(db);
  a = await fixture();
  server = fakeApp();
  install();
  repo(a.data.name);
  server.handlers[lookup[1]!] = (_, init) =>
    Response.json(
      { ...issued, permissions: JSON.parse(String(init.body)).permissions },
      { status: 201 },
    );
  server.handlers[ticket] = () => Response.json(issueBody);
  server.handlers[ref] = () =>
    Response.json({ ref: "refs/heads/fix/topic", object: { type: "commit", sha } });
  server.handlers[gitCommit] = () => Response.json({ sha });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("creates both links, replays receipts and opens a closed PR at its verified current name", async () => {
  const body = input();
  const first = await data(await taskPr(body), 201);
  expect(first.url).toBe(url.toLowerCase() + "/pull/31");
  const second = await data(await sessionPr(body), 201);
  expect(second.revision).toBe(1);
  expect(await links.findFirstOrThrow()).toMatchObject({
    connectionId: a.slot.connectionId,
    accountId: "33",
  });
  expect(paths().filter((p) => p === pull)).toHaveLength(2);
  expect(await data(await sessions())).toMatchObject([
    { pullRequest: { canOpen: true, mergeStatus: null, mergedAt: null } },
  ]);
  server.calls.mockClear();
  for (const [create, expected, duplicate] of [
    [taskPr, first, "link_duplicate"],
    [sessionPr, second, "session_pr_exists"],
  ] as const) {
    expect(await data(await create(body), 201)).toEqual(expected);
    await failure(await create({ ...body, number: 8 }), "link_creation_key_reused");
    await failure(await create(input()), duplicate);
  }
  expect(server.calls).not.toHaveBeenCalled();
  repo("NewOwner/NewName");
  server.handlers["/repos/NewOwner/NewName/pulls/31"] = () =>
    Response.json({ ...pullBody("NewOwner/NewName"), state: "closed" });
  redirect(await openPr(second.id), "https://github.com/NewOwner/NewName/pull/31");
  await disconnect();
  expect((await openPr(second.id)).status).toBe(409);
  expect(await data(await sessions())).toMatchObject([{ pullRequest: { canOpen: false } }]);
  expect(await data(await taskPr(body), 201)).toEqual(first);
  expect(await data(await sessionPr(body), 201)).toEqual(second);
  await data(await call("removePullRequestLink", { revision: 0 }, first.id));
  await data(await removePr(second.id));
  for (const create of [taskPr, sessionPr])
    await failure(await create(body), "link_create_removed");
  expect((await openPr(second.id)).status).toBe(404);
});

it.each(["Task", "CompletedSession"] as const)(
  "handles all %s attachment receipts, opens and removals",
  async (parent) => {
    const api = attachments(parent);
    for (const [target, location, permission] of [
      [issue, "/issues/7", "issues"],
      [branch, "/commit/" + sha, "contents"],
      [commit, "/commit/" + sha, "contents"],
    ] as const) {
      server.calls.mockClear();
      const body = input(target);
      const saved = await data(await api.create(body), 201);
      expect(saved).toEqual({ id: expect.any(String), connectionRevision: 1 });
      expect(await data(await api.create(body), 201)).toEqual(saved);
      await failure(
        await api.create({
          ...input(target === issue ? commit : issue),
          creationKey: body.creationKey,
        }),
        "attachment_creation_key_reused",
      );
      await failure(await api.create(input(target)), "attachment_exists");
      expect(await data(await api.list())).toMatchObject([{ ...target, canOpen: true }]);
      expect(paths()).toHaveLength(5);
      redirect(await api.open(saved.id), url + location);
      expect(paths()).toHaveLength(10);
      for (const [, init] of server.calls.mock.calls.filter(([url]) =>
        url.endsWith("access_tokens"),
      ))
        expect(JSON.parse(String(init.body))).toEqual({
          repository_ids: [44],
          permissions: { metadata: "read", [permission]: "read" },
        });
      await lose();
      expect(await data(await api.list())).toMatchObject([{ canOpen: false }]);
      expect((await api.open(saved.id)).status).toBe(409);
      expect(await data(await api.create(body), 201)).toEqual(saved);
      await reconnect();
      redirect(await api.open(saved.id), url + location);
      await disconnect();
      expect((await api.open(saved.id)).status).toBe(409);
      await data(await api.remove(saved.id));
      await data(await api.remove(saved.id));
      await failure(await api.create(body), "attachment_create_removed");
      expect((await api.open(saved.id)).status).toBe(404);
      await slots.updateMany({ data: a.data });
    }
  },
);

it("checks each permission separately and uses the installation pause", async () => {
  for (const [permission, create, target, code] of [
    ["pull_requests", taskPr, pr, "pr"],
    ["issues", session.create, issue, "issue"],
    ["contents", task.create, branch, "branch"],
    ["contents", session.create, commit, "commit"],
  ] as const) {
    install({ ...permissions, [permission]: undefined });
    await failure(await create(input(target)), "github_" + code + "_permission");
    install({ metadata: "read", [permission]: "read" });
    await data(await create(input(target)), 201);
  }
  install();
  server.handlers[pull] = () =>
    new Response(null, { status: 403, headers: { "retry-after": "120" } });
  expect((await sessionPr(input())).status).toBe(503);
  expect(paths().at(-1)).toBe("/installation/token");
  server.calls.mockClear();
  expect((await task.create(input(issue))).status).toBe(503);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects closed or foreign PRs and issues that are PRs", async () => {
  server.handlers[pull] = () => Response.json({ ...pullBody(), state: "closed" });
  await failure(await taskPr(input()), "github_pr_unavailable");
  server.handlers[pull] = () => Response.json({ ...pullBody(), base: { repo: { id: 45 } } });
  expect((await sessionPr(input())).status).toBe(503);
  server.handlers[ticket] = () => Response.json({ ...issueBody, pull_request: {} });
  await failure(await task.create(input(issue)), "github_attachment_unavailable");
});

it.each(["owner_org", "owner__org"])(
  "rejects verified owner %s before item lookup",
  async (owner) => {
    repo(owner + "/Example");
    for (const create of [taskPr, sessionPr])
      await failure(await create(input()), "github_owner_unsupported");
    await failure(await task.create(input(commit)), "github_owner_unsupported");
    expect(paths().filter((p) => p.startsWith("/repos/"))).toEqual([]);
    expect(paths().filter((p) => p === "/installation/token")).toHaveLength(3);
  },
);

it("checks local ownership, project, Team, connector, App, loss and revision before provider access", async () => {
  const other = await fixture();
  const team = await createTeamWorkspace(db, a.userId);
  const own = a;
  const creates = [taskPr, sessionPr, task.create, session.create];
  for (const params of [
    { id: team },
    { id: other.params.id },
    { projectId: other.params.projectId },
    { cookie: other.cookie },
  ]) {
    a = { ...own, params: { ...own.params, ...params }, cookie: params.cookie ?? own.cookie };
    for (const create of creates)
      expect(
        (await create(input(create === taskPr || create === sessionPr ? pr : issue))).status,
      ).toBe(404);
    for (const api of [task, session]) {
      expect((await api.list()).status).toBe(404);
      expect((await api.open(randomUUID())).status).toBe(404);
      expect((await api.remove(randomUUID())).status).toBe(404);
    }
    expect((await openPr(randomUUID())).status).toBe(404);
    expect((await removePr(randomUUID())).status).toBe(404);
  }
  a = own;
  for (const state of ["stale", "wrong", "off", "lost", "disconnected", "archive"]) {
    vi.stubEnv("GITHUB_APP_ID", state === "wrong" ? "12" : state === "off" ? "" : "11");
    if (state === "lost") await lose();
    if (state === "disconnected") await disconnect();
    if (state === "archive") {
      await slots.updateMany({ where: a.scope, data: a.data });
      await archive();
    }
    for (const create of creates) {
      const body = input(create === taskPr || create === sessionPr ? pr : issue);
      if (state === "stale") body.connectionRevision = 0;
      expect((await create(body)).status).toBe(409);
    }
  }
  expect(server.calls).not.toHaveBeenCalled();
  expect(await slots.findFirstOrThrow({ where: other.scope })).toEqual(other.slot);
});

it("uses local facts for canOpen and keeps lists read-only", async () => {
  const link = await data(await sessionPr(input()), 201);
  const attachment = await data(await session.create(input(issue)), 201);
  const login = await db.session.findFirstOrThrow({ where: { userId: a.userId } });
  const principal = { userId: a.userId, authMethod: "session" as const, sessionId: login.id };
  expect(canOpenSaved({ ...a.slot, accessLost: true }, principal, "PR", a.slot, "list")).toBe(
    false,
  );
  server.calls.mockClear();
  async function check(pr: boolean, issue: boolean, blocked = false) {
    const before = await current();
    expect(await data(await sessions())).toMatchObject([{ pullRequest: { canOpen: pr } }]);
    expect(await data(await session.list())).toMatchObject([{ canOpen: issue }]);
    if (blocked) expect((await openPr(link.id)).status).toBe(409);
    if (blocked) expect((await session.open(attachment.id)).status).toBe(409);
    expect(await current()).toEqual(before);
    expect(server.calls).not.toHaveBeenCalled();
  }
  for (const [mask, pr, issue] of [
    [1, true, false],
    [4, false, true],
    [null, true, true],
    [0, false, false],
  ] as const) {
    await slots.updateMany({ data: { verifiedAt: new Date(0), listPermissions: mask } });
    await check(pr, issue);
  }
  await slots.updateMany({ data: { permissionsRevision: 2 } });
  await check(true, true);
  for (const app of ["", "12"]) {
    vi.stubEnv("GITHUB_APP_ID", app);
    await check(false, false, true);
  }
  vi.stubEnv("GITHUB_APP_ID", "11");
  await slots.updateMany({ data: { revision: 2147483647 } });
  await check(false, false, true);
  await reconnect();
  for (const mismatch of [{ accountId: "99" }, { repositoryId: "99" }]) {
    await disconnect();
    await slots.updateMany({ data: { ...a.data, ...mismatch } });
    await check(false, false, true);
  }
  await reconnect();
  await lose();
  await check(false, false, true);
  await reconnect();
  const other = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
  await db.workspaceMember.create({
    data: { workspaceId: a.params.id, userId: other.id, role: "MEMBER" },
  });
  await disconnect();
  await slots.updateMany({ data: { ...a.data, connectedBy: other.id } });
  await check(false, false, true);
});

it("uses separate limits after local checks and preserves archived reads and retries", async () => {
  const body = input();
  const saved = await data(await sessionPr(body), 201);
  const attachment = await data(await task.create(input(issue)), 201);
  for (const key of ["github|link|" + a.userId, "github-attachment|" + a.userId]) {
    await db.$executeRaw`UPDATE "RateLimit" SET count=20,"lastRequest"=(extract(epoch FROM clock_timestamp())*1000)::bigint+60000 WHERE key=${key}`;
  }
  server.calls.mockClear();
  expect((await taskPr(input())).status).toBe(429);
  expect((await task.create(input(branch))).status).toBe(429);
  await failure(await sessionPr(input()), "session_pr_exists");
  await failure(await task.create(input(issue)), "attachment_exists");
  await archive();
  await failure(await taskPr(input()), "github_archived");
  await failure(await task.create(input(commit)), "github_archived");
  expect(await data(await sessionPr(body), 201)).toEqual(saved);
  expect((await removePr(saved.id)).status).toBe(409);
  expect((await task.remove(attachment.id)).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
  await slots.updateMany({ data: { verifiedAt: new Date(0) } });
  redirect(await openPr(saved.id), url + "/pull/31");
  await db.rateLimit.deleteMany();
  redirect(await task.open(attachment.id), url + "/issues/7");
});

it("enforces capacity before charging or contacting GitHub", async () => {
  for (let n = 1; n <= 20; n++) {
    await data(
      await call("createPullRequestLink", { creationKey: randomUUID(), url: url + "/pull/" + n }),
      201,
    );
    server.handlers[path + "issues/" + n] = () => Response.json({ ...issueBody, number: n });
    await data(await session.create(input({ ...issue, number: n })), 201);
  }
  server.calls.mockClear();
  await failure(await session.create(input(commit)), "attachment_limit");
  await failure(await taskPr(input()), "link_limit");
  expect(server.calls).not.toHaveBeenCalled();
});

function diagnostics() {
  const events: Record<string, unknown>[] = [];
  vi.spyOn(logger, "getLogger").mockReturnValue(
    logger.createLogger({
      write(line) {
        const event = JSON.parse(line);
        if (event.event === "github.saved_operation_failed") events.push(event);
      },
    }),
  );
  return events;
}

it("checks item denials once and distinguishes missing items, permissions, outages and loss", async () => {
  const events = diagnostics();
  const rolePath = path + "collaborators/" + githubUser.login + "/permission";
  for (const status of [401, 403, 404, 410]) {
    server.calls.mockClear();
    server.handlers[pull] = () => new Response(null, { status });
    await failure(await sessionPr(input()), "github_pr_unavailable");
    expect(paths().filter((p) => p === rolePath)).toHaveLength(1);
    expect(events.pop()).toMatchObject({ stage: "item", httpStatus: status });
    expect((await current()).accessLost).toBe(false);
  }
  server.handlers[ticket] = () => {
    install({ metadata: "read" });
    return new Response(null, { status: 404 });
  };
  await failure(await task.create(input(issue)), "github_issue_permission");
  expect(events.pop()).toMatchObject({ outcome: "permission_missing" });
  install();
  server.handlers[rolePath] = () => new Response(null, { status: 500 });
  await slots.updateMany({ data: { verifiedAt: new Date(0) } });
  expect((await taskPr(input())).status).toBe(503);
  expect(events.pop()).toMatchObject({ stage: "collaborator", httpStatus: 500 });
  expect((await current()).accessLost).toBe(false);
  server.handlers[rolePath] = () => Response.json({ ...role, permission: "read" });
  await failure(await taskPr(input()), "github_pr_access_lost");
  expect(await current()).toMatchObject({ revision: 2, accessLost: true, lossReason: "role_lost" });
  expect(events).toMatchObject([{ outcome: "access_denied" }]);
});

it("accepts concurrent successful checks and a concurrent receipt with the original revision", async () => {
  for (const [create, target, endpoint] of [
    [sessionPr, pr, pull],
    [task.create, issue, ticket],
    [taskPr, pr, pull],
  ] as const) {
    const body = input(target);
    const original = server.handlers[endpoint]!;
    let ready!: () => void;
    const both = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let reads = 0;
    server.handlers[endpoint] = async (url, init) => {
      if (++reads === 2) {
        server.handlers[endpoint] = original;
        await slots.updateMany({
          data: { revision: 2, permissionsRevision: 2, verifiedAt: new Date() },
        });
        ready();
      }
      await both;
      return original(url, init);
    };
    const [left, right] = await Promise.all([create(body), create(body)]);
    expect(await data(left, 201)).toEqual(await data(right, 201));
    expect(await data(await create(body), 201)).toHaveProperty("id");
    await slots.updateMany({ data: a.data });
  }
  expect((await links.findFirstOrThrow()).connectionRevision).toBe(1);
  expect((await db.gitHubAttachment.findFirstOrThrow()).connectionRevision).toBe(1);
});

it.each([
  "disconnect",
  "reconnect",
  "archive",
  "parent",
  "sign-out",
  "transfer",
  "account deletion",
  "loss",
  "permission",
])("discards a pending save on %s", async (change) => {
  let changed = false;
  server.handlers[pull] = async () => {
    if (change === "disconnect") await disconnect();
    if (change === "reconnect") await reconnect();
    if (change === "archive") await archive();
    if (change === "parent") await db.completedTimerSession.deleteMany();
    if (change === "sign-out") await db.session.deleteMany();
    if (change === "loss") await lose();
    if (change === "permission")
      await slots.updateMany({ data: { revision: 2, permissionsRevision: 2, listPermissions: 6 } });
    if (change === "transfer" || change === "account deletion") {
      const { id } = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
      await db.workspace.update({ where: { id: a.params.id }, data: { ownerId: id } });
      if (change === "account deletion") await db.user.delete({ where: { id: a.userId } });
    }
    changed = true;
    return Response.json(pullBody());
  };
  const res = await sessionPr(input());
  expect(changed).toBe(true);
  expect([401, 403, 404, 409]).toContain(res.status);
  expect(await links.count()).toBe(0);
});

it("checks the active link and attachment before data and after cleanup", async () => {
  for (const stage of [lookup[2]!, "/installation/token"]) {
    for (const [create, target, open, remove, endpoint] of [
      [sessionPr, pr, openPr, removePr, pull],
      [task.create, issue, task.open, task.remove, ticket],
      [session.create, commit, session.open, session.remove, gitCommit],
    ] as const) {
      const saved = await data(await create(input(target)), 201);
      server.calls.mockClear();
      const original = server.handlers[stage];
      server.handlers[stage] = async (url, init) => {
        await data(await remove(saved.id));
        if (original) {
          server.handlers[stage] = original;
          return original(url, init);
        }
        delete server.handlers[stage];
        return new Response(null, { status: 204 });
      };
      const res = await open(saved.id);
      expect(res.status).toBe(404);
      expect(res.headers.has("location")).toBe(false);
      expect(paths().includes(endpoint)).toBe(stage === "/installation/token");
    }
  }
});

it("matches each App marker by repository and number in a mixed page", async () => {
  const saved = await data(await sessionPr(input()), 201);
  const original = await links.findUniqueOrThrow({ where: { id: saved.id } });
  for (const change of [{ repositoryId: "45" }, { number: 32n }]) {
    const startRequestKey = randomUUID();
    await db.projectTimerRequest.create({
      data: { ...a.scope, requestKey: startRequestKey, action: "start", inputRevision: 0 },
    });
    const { id: sessionId } = await db.completedTimerSession.create({
      data: { ...a.scope, startRequestKey, stoppedAt: new Date("2099-01-01") },
    });
    await links.create({
      data: { ...original, ...change, id: randomUUID(), creationKey: randomUUID(), sessionId },
    });
  }
  await db.gitHubAppPullRequestMerge.create({
    data: { ...a.scope, repositoryId: "44", accountId: "33", number: 31n, mergedAt: new Date() },
  });
  expect(await data(await sessions())).toMatchObject([
    { pullRequest: { mergeStatus: null } },
    { pullRequest: { mergeStatus: null } },
    { pullRequest: { id: saved.id, mergeStatus: "merged" } },
  ]);
});

it("ignores App and pilot facts in another workspace or a sibling project", async () => {
  const saved = await data(await sessionPr(input()), 201);
  const sibling = await db.project.create({
    data: { workspaceId: a.scope.workspaceId, name: "Sibling", creationKey: randomUUID() },
  });
  const other = await fixture();
  for (const scope of [other.scope, { ...a.scope, projectId: sibling.id }]) {
    const fact = { ...scope, repositoryId: "44", number: 31n, mergedAt: new Date() };
    await db.gitHubPullRequestMerge.create({ data: fact });
    await db.gitHubAppPullRequestMerge.create({ data: { ...fact, accountId: "33" } });
  }
  for (const connectionId of [a.slot.connectionId, null]) {
    await links.update({ where: { id: saved.id }, data: { connectionId } });
    expect(await data(await sessions())).toMatchObject([
      { pullRequest: { id: saved.id, mergeStatus: null, mergedAt: null } },
    ]);
  }
});

it("keeps pilot merges separate even with the same project, repository and PR number", async () => {
  const saved = await data(await sessionPr(input()), 201);
  const startRequestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: { ...a.scope, requestKey: startRequestKey, action: "start", inputRevision: 0 },
  });
  const { id: sessionId } = await db.completedTimerSession.create({
    data: { ...a.scope, startRequestKey, stoppedAt: new Date() },
  });
  const pilot = await links.create({
    data: {
      ...a.scope,
      sessionId,
      repositoryId: "44",
      repositoryName: a.data.name,
      number: 31n,
      connectionRevision: 1,
      creationKey: randomUUID(),
    },
  });
  await db.gitHubPullRequestMerge.create({
    data: { ...a.scope, repositoryId: "44", number: 31n, mergedAt: new Date() },
  });
  async function check(status: string, legacy: boolean, appTime: string | null = null) {
    const rows = await data(await sessions());
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pullRequest: expect.objectContaining({
            id: saved.id,
            mergeStatus: appTime ? "merged" : null,
            mergedAt: appTime,
            canOpen: true,
          }),
        }),
        expect.objectContaining({
          pullRequest: expect.objectContaining({
            id: pilot.id,
            mergeStatus: status,
            mergedAt: status === "pending" ? null : expect.any(String),
            canOpen: legacy,
          }),
        }),
      ]),
    );
  }
  vi.stubEnv("GITHUB_PILOT_BINDING", "");
  await check("pending", false);
  configureGitHubPilot(a.params.id);
  await check("pending", true);
  await links.update({ where: { id: pilot.id }, data: { accountId: "33" } });
  const appTime = "2026-02-01T10:11:12.000Z";
  const fact = { ...a.scope, repositoryId: "44", number: 31n, mergedAt: new Date(appTime) };
  await db.gitHubAppPullRequestMerge.create({ data: { ...fact, accountId: "34" } });
  await check("pending", true);
  await db.gitHubAppPullRequestMerge.deleteMany();
  await db.gitHubAppPullRequestMerge.create({ data: { ...fact, accountId: "33" } });
  await check("pending", true, appTime);
  await db.gitHubPullRequestMerge.updateMany({ data: { readyAt: new Date() } });
  await check("merged", true, appTime);
  await disconnect();
  await slots.updateMany({
    data: {
      binding: getGitHubPilot(a.params.id)!.fingerprint,
      repositoryId: "44",
      name: a.data.name,
      url,
      verifiedAt: new Date(),
    },
  });
  await check("merged", true, appTime);
  await reconnect();
  redirect(await openPr(saved.id), url + "/pull/31");
  await check("merged", true, appTime);
  for (const change of [lose, disconnect, archive]) {
    await change();
    expect(await data(await sessions())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pullRequest: expect.objectContaining({
            id: saved.id,
            mergeStatus: "merged",
            mergedAt: appTime,
          }),
        }),
      ]),
    );
  }
});

// Advance the SQL clocks at the existing statements. No test transaction
// holds a lock when it waits for the application.
it.each(["before data", "before insert", "after insert", "issue", "after cleanup", "twice"])(
  "rechecks once on expiry %s",
  async (stage) => {
    const attachment = stage === "issue";
    const open = stage === "after cleanup" || stage === "before data";
    const saved = open ? await data(await task.create(input(issue)), 201) : null;
    const events = diagnostics();
    server.calls.mockClear();
    let changes = 0,
      reads = 0,
      clocks = 0,
      inserts = 0;
    function advance(config: QueryConfig, fragment: string) {
      changes++;
      return {
        ...config,
        text: config.text.replace(fragment, fragment + " + interval '10 minutes'"),
      };
    }
    const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
    const query = pool.query;
    vi.spyOn(pool, "query").mockImplementation(function (this: Pool, config) {
      if (config.text.includes("AS started") && config.text.includes('FROM "WorkspaceMember"')) {
        reads++;
        if ((stage === "before data" && reads === 2) || (stage === "after cleanup" && reads === 3))
          config = advance(config, "statement_timestamp()");
      }
      return query.call(this, config);
    });
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    const run = client.query;
    vi.spyOn(client, "query").mockImplementation(function (
      this: Client,
      config,
      ...rest: unknown[]
    ) {
      const table = attachment ? "GitHubAttachment" : "TaskPullRequestLink";
      if (config.text?.includes(`INSERT INTO "public"."${table}"`)) inserts++;
      if (config.text?.includes("clock_timestamp() AS now")) {
        clocks++;
        if (
          (stage === "before insert" && clocks === 2) ||
          ((stage === "after insert" || attachment) && clocks === 3) ||
          (stage === "twice" && (clocks === 3 || clocks === 8))
        )
          config = advance(config, "clock_timestamp()");
      }
      return Reflect.apply(run, this, [config, ...rest]);
    });
    const res = open
      ? await task.open(saved.id)
      : attachment
        ? await task.create(input(issue))
        : await taskPr(input());
    expect(changes).toBe(stage === "twice" ? 2 : 1);
    expect(inserts).toBe(open ? 0 : stage === "before insert" ? 1 : 2);
    expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
    expect(paths().filter((p) => p === (open || attachment ? ticket : pull))).toHaveLength(
      stage === "before data" ? 1 : 2,
    );
    expect(res.status).toBe(stage === "twice" ? 503 : open ? 303 : 201);
    expect(await (attachment ? db.gitHubAttachment.count() : db.taskPullRequestLink.count())).toBe(
      open || stage === "twice" ? 0 : 1,
    );
    expect(events.map((e) => e.outcome)).toEqual(stage === "twice" ? ["expired"] : []);
  },
);

it("refuses a second connection and a changed permission during opens", async () => {
  const link = await data(await sessionPr(input()), 201);
  const attachment = await data(await task.create(input(issue)), 201);
  for (const [endpoint, open, id] of [
    [pull, openPr, link.id],
    [ticket, task.open, attachment.id],
  ] as const) {
    const original = server.handlers[endpoint]!;
    for (const change of [
      reconnect,
      lose,
      () => slots.updateMany({ data: { revision: 2, permissionsRevision: 2, listPermissions: 0 } }),
    ]) {
      server.handlers[endpoint] = async (url, init) => {
        await change();
        return original(url, init);
      };
      expect((await open(id)).status).toBe(409);
      await reconnect();
    }
  }
});

it("exports the saved rows without internal connection identifiers", async () => {
  await data(await taskPr(input()), 201);
  await data(await sessionPr(input()), 201);
  for (const api of [task, session])
    for (const target of [issue, branch, commit]) await data(await api.create(input(target)), 201);
  await db.gitHubPullRequestMerge.create({
    data: {
      ...a.scope,
      repositoryId: "44",
      number: 31n,
      mergedAt: new Date(),
      readyAt: new Date(),
    },
  });
  expect(await data(await sessions())).toMatchObject([
    { pullRequest: { mergeStatus: null, mergedAt: null } },
  ]);
  const files = await exportFiles(await call("exportWorkspaceData"));
  const [row] = JSON.parse(files["completedTimerSessionPullRequests.json"]!);
  expect(row).toMatchObject({ repositoryName: a.data.name });
  expect(row).not.toHaveProperty("accountId");
  expect(row).not.toHaveProperty("connectionId");
});

it("refuses a mismatch at either local gate and a stale installation result", async () => {
  const link = await data(await sessionPr(input()), 201);
  const old = server.handlers[lookup[2]!]!;
  server.calls.mockClear();
  server.handlers[lookup[2]!] = async (url, init) => {
    await slots.updateMany({ data: { revision: 2, permissionsRevision: 2, listPermissions: 6 } });
    return old(url, init);
  };
  expect((await openPr(link.id)).status).toBe(409);
  expect(paths()).not.toContain(pull);
  expect(paths().at(-1)).toBe("/installation/token");
  await reconnect();
  server.handlers[lookup[2]!] = old;
  server.handlers[pull] = async () => {
    await slots.updateMany({
      data: { revision: 2, permissionsRevision: 2, verifiedAt: new Date() },
    });
    return Response.json(pullBody());
  };
  redirect(await openPr(link.id), url + "/pull/31");
  await slots.updateMany({ data: { url: "https://github.com/Synthetic/Other" } });
  expect(await data(await sessions())).toMatchObject([{ pullRequest: { canOpen: false } }]);
});

it("checks a denial after cleanup and discards an expired confirmation", async () => {
  const events = diagnostics();
  server.handlers[pull] = () => new Response(null, { status: 404 });
  let offset = 0;
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() + offset);
  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  vi.spyOn(pool, "query").mockImplementation(function (this: Pool, config) {
    if (config.text.includes("AS started") && paths().includes(lookup[3]!)) offset += 10001;
    return query.call(this, config);
  });
  expect((await taskPr(input())).status).toBe(503);
  expect(events).toHaveLength(1);
});

it("does not read pilot merge state for a page of saved links", async () => {
  await data(await sessionPr(input()), 201);
  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  vi.spyOn(pool, "query").mockImplementation(function (this: Pool, config) {
    if (config.text.includes("GitHubPullRequestMerge")) throw new Error("Unexpected merge read");
    return query.call(this, config);
  });
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  vi.spyOn(client, "query").mockImplementation(function (this: Client, config, ...rest: unknown[]) {
    if (config.text?.includes("GitHubPullRequestMerge")) throw new Error("Unexpected merge read");
    return Reflect.apply(run, this, [config, ...rest]);
  });
  expect(await data(await sessions())).toMatchObject([{ pullRequest: { mergeStatus: null } }]);
});

it("binds both open decisions to the original parent and item ID", async () => {
  const startRequestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: { ...a.scope, requestKey: startRequestKey, action: "start", inputRevision: 0 },
  });
  const { id: sessionId } = await db.completedTimerSession.create({
    data: { ...a.scope, startRequestKey, stoppedAt: new Date() },
  });
  const { id: taskId } = await db.task.create({
    data: { ...a.scope, creationKey: randomUUID(), title: "Other", type: "FEATURE" },
  });
  for (const [create, target, open, endpoint, move] of [
    [sessionPr, pr, openPr, pull, { sessionId }],
    [task.create, issue, task.open, ticket, { taskId }],
    [session.create, commit, session.open, gitCommit, { sessionId }],
  ] as const) {
    const original = server.handlers[endpoint]!;
    for (const change of [move, { id: randomUUID() }]) {
      const saved = await data(await create(input(target)), 201);
      server.handlers[endpoint] = async (url, init) => {
        const where = { id: saved.id };
        if (create === sessionPr) await links.update({ where, data: change });
        else await db.gitHubAttachment.update({ where, data: change });
        return original(url, init);
      };
      expect((await open(saved.id)).status).toBe(404);
      server.handlers[endpoint] = original;
    }
  }
});

it("checks age at installation, token, scope, data and cleanup waits", async () => {
  const saved = await data(await session.create(input(issue)), 201);
  for (const stage of [lookup[0]!, lookup[1]!, lookup[2]!, ticket, "/installation/token"]) {
    server.calls.mockClear();
    const handler = server.handlers[stage];
    server.handlers[stage] = async (url, init) => {
      await slots.updateMany({ data: { verifiedAt: new Date(0) } });
      if (handler) {
        server.handlers[stage] = handler;
        return handler(url, init);
      }
      delete server.handlers[stage];
      return new Response(null, { status: 204 });
    };
    redirect(await session.open(saved.id), url + "/issues/7");
    expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
    expect(paths().filter((p) => p === ticket)).toHaveLength(
      stage === ticket || stage === "/installation/token" ? 2 : 1,
    );
  }
});

it.each(["lookup", "refresh", "repeat", "race"])(
  "returns a concurrent receipt without a failure event on failed %s",
  async (stage) => {
    const events = diagnostics();
    for (const [create, target, endpoint] of [
      [sessionPr, pr, pull],
      [task.create, issue, ticket],
      [taskPr, pr, pull],
    ] as const) {
      const body = input(target);
      const checking = stage === "refresh" || stage === "race";
      if (checking) await slots.updateMany({ data: { verifiedAt: new Date(0) } });
      const key = checking ? lookup[0]! : endpoint;
      const original = server.handlers[key]!;
      let receipt: unknown;
      let attempts = 0;
      server.handlers[key] = async (url, init) => {
        if (++attempts === 1 && stage === "repeat") {
          await slots.updateMany({ data: { verifiedAt: new Date(0) } });
          return original(url, init);
        }
        server.handlers[key] = original;
        receipt = await data(await create(body), 201);
        if (stage === "race") {
          const collaborator = path + "collaborators/" + githubUser.login + "/permission";
          let checks = 0;
          server.handlers[collaborator] = async () => {
            await slots.updateMany({
              data: { verifiedAt: new Date(Date.now() + ++checks * 1000) },
            });
            return Response.json({ ...role, permission: "read" });
          };
          return original(url, init);
        }
        return new Response(null, { status: 500 });
      };
      expect(await data(await create(body), 201)).toEqual(receipt);
      expect(receipt).toBeDefined();
      repo(a.data.name);
    }
    expect(events).toHaveLength(0);
  },
);

it("checks a denied item for loss and isolates the second workspace", async () => {
  const other = await fixture();
  server.handlers[pull] = () => {
    server.handlers[path + "collaborators/" + githubUser.login + "/permission"] = () =>
      Response.json({ ...role, permission: "read" });
    return new Response(null, { status: 410 });
  };
  await failure(await taskPr(input()), "github_pr_access_lost");
  expect(await current()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
  expect(await slots.findFirstOrThrow({ where: other.scope })).toEqual(other.slot);
  expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
});

it("rejects a connection replacement between preflight and the first access statement", async () => {
  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  let changed = false;
  vi.spyOn(pool, "query").mockImplementation(async function (this: Pool, config) {
    if (!changed && config.text.includes("AS started")) {
      changed = true;
      await reconnect();
    }
    return query.call(this, config);
  });
  await failure(await taskPr(input()), "github_connection_changed");
  expect(changed).toBe(true);
  expect(server.calls).not.toHaveBeenCalled();
});

it("reports unavailable diagnostics only for failed lookups", async () => {
  const events = diagnostics();
  server.handlers[pull] = () => Response.json({ ...pullBody(), state: "closed" });
  await failure(await taskPr(input()), "github_pr_unavailable");
  expect(events).toMatchObject([{ stage: "item", outcome: "unavailable", httpStatus: 200 }]);
});

it.each(["fresh", "old"])(
  "checks a restored permission once with a snapshot that is %s",
  async (age) => {
    const events = diagnostics();
    async function missing() {
      await slots.updateMany({
        data: { listPermissions: 2, verifiedAt: age === "old" ? new Date(0) : new Date() },
      });
      server.calls.mockClear();
    }
    async function restored() {
      expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
      expect((await current()).listPermissions).toBe(7);
    }
    await missing();
    await data(await taskPr(input()), 201);
    await restored();
    await missing();
    const link = await data(await sessionPr(input()), 201);
    await restored();
    await missing();
    const attachment = await data(await session.create(input(issue)), 201);
    await restored();
    for (const archived of [false, true]) {
      if (archived) await archive();
      await missing();
      expect(await data(await sessions())).toMatchObject([{ pullRequest: { canOpen: false } }]);
      redirect(await openPr(link.id), url + "/pull/31");
      await restored();
      await missing();
      expect(await data(await session.list())).toMatchObject([{ canOpen: false }]);
      redirect(await session.open(attachment.id), url + "/issues/7");
      await restored();
    }
    expect(events).toHaveLength(0);
  },
);

it("returns item permission details when a full check confirms the missing grants", async () => {
  const link = await data(await sessionPr(input()), 201);
  const attachment = await data(await task.create(input(issue)), 201);
  const events = diagnostics();
  await slots.updateMany({ data: { listPermissions: 2 } });
  install({ metadata: "read", contents: "read" });
  server.calls.mockClear();
  await failure(await taskPr(input()), "github_pr_permission");
  await failure(await session.create(input(issue)), "github_issue_permission");
  await archive();
  await failure(await openPr(link.id), "github_pr_permission");
  await failure(await task.open(attachment.id), "github_issue_permission");
  expect(paths().filter((p) => p === lookup[3])).toHaveLength(4);
  expect(paths().filter((p) => p === lookup[0])).toHaveLength(4);
  expect(events.map((e) => e.outcome)).toEqual(Array(4).fill("permission_missing"));
});

it.each([
  ["session", sessionPr, pr, pull, "pr"],
  ["attachment", task.create, issue, ticket, "issue"],
] as const)(
  "checks the %s denial after another key wins",
  async (_, create, target, endpoint, code) => {
    const events = diagnostics();
    const original = server.handlers[endpoint]!;
    let saved: unknown;
    server.handlers[endpoint] = async () => {
      server.handlers[endpoint] = original;
      saved = await data(await create(input(target)), 201);
      server.handlers[path + "collaborators/" + githubUser.login + "/permission"] = () =>
        Response.json({ ...role, permission: "read" });
      return new Response(null, { status: 404 });
    };
    await failure(await create(input(target)), "github_" + code + "_access_lost");
    expect(saved).toBeDefined();
    expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
    expect(await current()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
    expect(events).toMatchObject([{ outcome: "access_denied" }]);
  },
);

const listPrs = (revision = 1) =>
  operationRequest(
    "listGitHubPullRequests",
    {
      cookie: a.cookie,
      params: a.params,
      query: `?revision=${revision}&page=1`,
    },
    false,
  );

for (const timing of ["before denial", "during check"]) {
  it.each(["attachment", "session", "list"])(
    "records loss for %s on archive " + timing + " and blocks the next open",
    async (kind) => {
      const attachment = kind === "attachment";
      const create = attachment ? () => task.create(input(issue)) : () => sessionPr(input());
      const endpoint = kind === "list" ? path + "pulls" : attachment ? ticket : pull;
      const original = server.handlers[endpoint];
      let id = "";
      server.handlers[endpoint] = async () => {
        if (original) server.handlers[endpoint] = original;
        id = (await data(await create(), 201)).id;
        if (timing === "before denial") await archive();
        server.handlers[path + "collaborators/" + githubUser.login + "/permission"] = async () => {
          if (timing === "during check") await archive();
          return Response.json({ ...role, permission: "read" });
        };
        return new Response(null, { status: 404 });
      };
      await failure(
        await (kind === "list" ? listPrs() : create()),
        attachment ? "github_issue_access_lost" : "github_pr_access_lost",
      );
      expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
      expect(await current()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
      server.calls.mockClear();
      expect((await (attachment ? task.open(id) : openPr(id))).status).toBe(409);
      expect(server.calls).not.toHaveBeenCalled();
    },
  );
}

it.each([
  ["session link", sessionPr, pr, openPr, pull, "github_pr_unavailable", "github_pr_permission"],
  [
    "attachment",
    task.create,
    issue,
    task.open,
    ticket,
    "github_attachment_unavailable",
    "github_issue_permission",
  ],
] as const)(
  "returns the item error for a denied %s open on an archived project",
  async (_, create, target, open, endpoint, unavailable, missing) => {
    const saved = await data(await create(input(target)), 201);
    await archive();
    const events = diagnostics();
    server.calls.mockClear();
    server.handlers[endpoint] = () => new Response(null, { status: 404 });
    await failure(await open(saved.id), unavailable);
    server.handlers[endpoint] = () => {
      install({ metadata: "read" });
      return new Response(null, { status: 404 });
    };
    await failure(await open(saved.id), missing);
    expect(paths().filter((p) => p === endpoint)).toHaveLength(2);
    expect(paths().filter((p) => p === lookup[3])).toHaveLength(2);
    expect(await current()).toMatchObject({ accessLost: false, listPermissions: 0 });
    expect(events).toMatchObject([
      { stage: "item", httpStatus: 404 },
      { stage: "installation", outcome: "permission_missing" },
    ]);
  },
);

for (const action of ["create", "list", "open"]) {
  it("keeps the missing grant on disconnect during " + action, async () => {
    const link = action === "open" ? await data(await sessionPr(input()), 201) : null;
    const events = diagnostics();
    server.handlers[lookup[0]!] = async () => {
      await disconnect();
      return Response.json({ ...installation, permissions: { metadata: "read" } });
    };
    await failure(
      await (link ? openPr(link.id) : action === "list" ? listPrs() : sessionPr(input())),
      "github_binding_unavailable",
    );
    expect(events).toMatchObject([
      { stage: "installation", outcome: "permission_missing", httpStatus: 200 },
    ]);
  });

  it.each([
    [404, archive, action === "open" ? "github_pr_unavailable" : "github_archived"],
    [500, disconnect, "github_binding_unavailable"],
  ] as const)(
    "keeps the " + action + " failure event for HTTP %i",
    async (status, change, code) => {
      const events = diagnostics();
      const link = action === "open" ? await data(await sessionPr(input()), 201) : null;
      server.handlers[action === "list" ? path + "pulls" : pull] = async () => {
        await change();
        return new Response(null, { status });
      };
      await failure(
        await (link ? openPr(link.id) : action === "list" ? listPrs() : sessionPr(input())),
        code,
      );
      if (status === 404)
        expect(await current()).toMatchObject({ githubLogin: githubUser.login, accessLost: false });
      expect(await links.count()).toBe(link ? 1 : 0);
      expect(events).toMatchObject([
        { stage: action === "list" ? "list" : "item", httpStatus: status },
      ]);
    },
  );
}

it("keeps the unavailable item event when the project is archived", async () => {
  const events = diagnostics();
  server.handlers[pull] = async () => {
    await archive();
    return Response.json({ ...pullBody(), state: "closed" });
  };
  await failure(await taskPr(input()), "github_archived");
  expect(events).toMatchObject([{ stage: "item", outcome: "unavailable", httpStatus: 200 }]);
});

it.each(["list", "create", "confirmation"])(
  "keeps the confirmed missing grant after archive during %s",
  async (step) => {
    const events = diagnostics();
    const collaborator = path + "collaborators/" + githubUser.login + "/permission";
    if (step === "confirmation") {
      server.handlers[collaborator] = async () => {
        await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "verifiedAt" = statement_timestamp()`;
        server.handlers[collaborator] = () => Response.json(role);
        return Response.json({ ...role, permission: "read" });
      };
    }
    server.handlers[step === "list" ? path + "pulls" : pull] = async () => {
      await archive();
      install({ metadata: "read" });
      return new Response(null, { status: 404 });
    };
    await failure(await (step === "list" ? listPrs() : taskPr(input())), "github_archived");
    expect(paths().filter((p) => p === collaborator)).toHaveLength(step === "confirmation" ? 2 : 1);
    expect(events).toMatchObject([
      { stage: "installation", outcome: "permission_missing", httpStatus: 200 },
    ]);
  },
);

it.each(["entry", "denial", "expiry"])(
  "keeps the role denial without saving loss after sign-out at %s",
  async (step) => {
    const events = diagnostics();
    const expire = () => slots.updateMany({ data: { verifiedAt: new Date(0) } });
    if (step === "entry") await expire();
    server.handlers[pull] = async () => {
      if (step === "denial") return new Response(null, { status: 404 });
      await expire();
      return Response.json(pullBody());
    };
    server.handlers[path + "collaborators/" + githubUser.login + "/permission"] = async () => {
      await db.session.deleteMany();
      return Response.json({ ...role, permission: "read" });
    };
    expect((await taskPr(input())).status).toBe(401);
    expect(await current()).toMatchObject({ accessLost: false, revision: 1 });
    expect(events).toMatchObject([
      { stage: "collaborator", outcome: "access_denied", httpStatus: 200 },
    ]);
  },
);

it.each(["archive", "sign-out"])("keeps the create failure event after %s", async (change) => {
  const events = diagnostics();
  server.handlers[pull] = async () => {
    if (change === "archive") await archive();
    else await db.session.deleteMany();
    return new Response(null, { status: 500 });
  };
  const response = await sessionPr(input());
  if (change === "archive") await failure(response, "github_archived");
  else expect(response.status).toBe(401);
  expect(events).toMatchObject([{ stage: "item", httpStatus: 500 }]);
});

it.each([
  [429, sessionPr, new Error("private detail")],
  [503, sessionPr, new Error("private detail")],
  [429, taskPr, new ApiError("INTERNAL_ERROR")],
] as const)("keeps %i when the receipt read fails (#%#)", async (status, create, error) => {
  const logs = captureLogs();
  if (status === 429) {
    await db.$executeRaw`INSERT INTO "RateLimit" (id,key,count,"lastRequest")
      VALUES (gen_random_uuid(), ${"github|link|" + a.userId}, 20, (extract(epoch FROM clock_timestamp())*1000)::bigint+60000)`;
  }
  server.handlers[pull] = () => new Response(null, { status: 500 });
  const transaction = db.$transaction.bind(db);
  vi.spyOn(db, "$transaction").mockImplementationOnce(transaction).mockRejectedValueOnce(error);
  const response = await create(input());
  expect(response.status).toBe(status);
  expect((await response.json()).error.code).toBe(
    status === 429 ? "RATE_LIMITED" : "SERVICE_UNAVAILABLE",
  );
  expect(logs.lines().filter((line) => line.event === "github.receipt_read_failed")).toEqual([
    {
      level: "error",
      time: expect.any(String),
      msg: "GitHub receipt read failed",
      event: "github.receipt_read_failed",
      error: logger.reduceLogArg(error),
    },
  ]);
  const events = logs.lines().filter((line) => line.event === "github.saved_operation_failed");
  expect(events).toMatchObject(status === 429 ? [] : [{ stage: "item", httpStatus: 500 }]);
  if (status === 429) expect(server.calls).not.toHaveBeenCalled();
});

it("checks a denial even when the same key wins and returns the receipt silently", async () => {
  const events = diagnostics();
  const body = input();
  let saved: unknown;
  server.handlers[pull] = async () => {
    repo(a.data.name);
    saved = await data(await taskPr(body), 201);
    return new Response(null, { status: 404 });
  };
  expect(await data(await taskPr(body), 201)).toEqual(saved);
  expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
  expect(events).toHaveLength(0);
});

it("checks the pilot account after a transfer only for App session links", async () => {
  const link = await data(await sessionPr(input()), 201);
  await disconnect();
  for (const accountId of [33, 99]) {
    configureGitHubPilot(a.params.id, { accountId });
    await slots.updateMany({
      data: {
        binding: getGitHubPilot(a.params.id)!.fingerprint,
        repositoryId: "44",
        name: a.data.name,
        url,
        verifiedAt: new Date(),
      },
    });
    const owner = { ...pilotInstallation.account, id: accountId };
    const calls = mockGitHub({
      installation: () =>
        Response.json({ ...pilotInstallation, account: owner, target_id: accountId }),
      repositories: () =>
        Response.json({ total_count: 1, repositories: [repository(a.data.name, { owner })] }),
    });
    expect(await data(await sessions())).toMatchObject([
      { pullRequest: { canOpen: accountId === 33 } },
    ]);
    if (accountId === 33) {
      redirect(await openPr(link.id), url + "/pull/31");
      await disconnect();
    } else {
      await failure(await openPr(link.id), "github_connection_changed");
      expect(calls).not.toHaveBeenCalled();
      await links.updateMany({ data: { connectionId: null } });
      expect(await data(await sessions())).toMatchObject([{ pullRequest: { canOpen: true } }]);
      redirect(await openPr(link.id), url + "/pull/31");
    }
  }
});

it("reports a changed issue node ID once", async () => {
  const events = diagnostics();
  const saved = await data(await task.create(input(issue)), 201);
  server.handlers[ticket] = () => Response.json({ ...issueBody, node_id: "replacement" });
  await failure(await task.open(saved.id), "github_attachment_unavailable");
  expect(events).toMatchObject([{ stage: "item", outcome: "unavailable", httpStatus: 200 }]);
});

it("reads link and attachment lists without creating preferences", async () => {
  const where = { userId: a.userId };
  await db.userPreferences.deleteMany({ where });
  for (const list of [sessions, () => call("listPullRequestLinks"), task.list]) {
    await data(await list());
    expect(await db.userPreferences.count({ where })).toBe(0);
  }
  expect(await current()).toEqual(a.slot);
  expect(server.calls).not.toHaveBeenCalled();
});

it("returns the authorized receipt when disconnect wins before first access", async () => {
  const body = input();
  let receipt: unknown;
  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  const spy = vi.spyOn(pool, "query").mockImplementation(async function (this: Pool, config) {
    if (config.text.includes("AS started")) {
      spy.mockRestore();
      receipt = await data(await taskPr(body), 201);
      await disconnect();
    }
    return query.call(this, config);
  });
  expect(await data(await taskPr(body), 201)).toEqual(receipt);
  expect(paths().filter((p) => p === pull)).toHaveLength(1);
});

it.each([2, 7])("bounds full checks with an old snapshot and mask %i", async (listPermissions) => {
  const events = diagnostics();
  await slots.updateMany({ data: { listPermissions, verifiedAt: new Date(0) } });
  let checks = 0;
  server.handlers[path + "collaborators/" + githubUser.login + "/permission"] = async () => {
    if (++checks === 1) {
      await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "verifiedAt" = statement_timestamp(), "listPermissions" = 7`;
      return Response.json({ ...role, permission: "read" });
    }
    return Response.json(role);
  };
  server.handlers[pull] = async () => {
    await slots.updateMany({ data: { verifiedAt: new Date(0) } });
    server.handlers[pull] = () => new Response(null, { status: 404 });
    return Response.json(pullBody());
  };
  await failure(await taskPr(input()), "github_pr_unavailable");
  expect(checks).toBe(4);
  expect(paths().filter((p) => p === pull)).toHaveLength(2);
  expect(events).toMatchObject([{ stage: "item", httpStatus: 404 }]);
});

it("reports the failed refresh when another target claimed the key", async () => {
  const events = diagnostics();
  const body = input(commit);
  await slots.updateMany({ data: { verifiedAt: new Date(0) } });
  server.handlers[lookup[0]!] = async () => {
    install();
    await data(await task.create({ ...input(issue), creationKey: body.creationKey }), 201);
    return new Response(null, { status: 500 });
  };
  await failure(await task.create(body), "attachment_creation_key_reused");
  expect(events).toMatchObject([{ stage: "installation", httpStatus: 500 }]);
});

describe("signed access events", () => {
  // Use the real SQL in a private session. The role suite installs both public endpoints.
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  beforeAll(async () => {
    await client.connect();
    loopbackTestUrl(client);
    const sql = await readFile("prisma/webhook/access.sql", "utf8");
    await client.query(sql.replace("devws_webhook.", "pg_temp."));
  });
  afterAll(() => client.end());
  const send = signedAccessEvent(async (hint) => {
    await client.query("SELECT pg_temp.github_webhook_access($1,$2,$3,$4)", [
      hint.appId,
      hint.installationId,
      hint.accountId,
      hint.repositoryIds,
    ]);
    // Checks use whole milliseconds. Let the next check start strictly after the event.
    await expect
      .poll(
        async () => {
          const result = await client.query(`SELECT 1 FROM "ProjectGitHubRepository"
        WHERE "recheckAt" >= date_trunc('milliseconds', clock_timestamp())`);
          return result.rowCount;
        },
        { interval: 1 },
      )
      .toBe(0);
  });
  const collaborator = path + "collaborators/" + githubUser.login + "/permission";
  const list = path + "pulls";
  beforeEach(() => {
    server.handlers[list] = () => Response.json([{ ...pullBody(), title: "Test" }]);
  });

  for (const [event, action, fields] of [
    ["installation", "deleted", {}],
    ["installation_repositories", "removed", { repositories_removed: [{ id: 44 }] }],
    [
      "repository",
      "privatized",
      { installation: { id: 22 }, repository: { id: 44, owner: { id: 33 } } },
    ],
  ] as const) {
    it.each(["list", "create", "open"])("checks before %s after " + event, async (kind) => {
      const open = kind === "open";
      const saved = open ? await data(await sessionPr(input()), 201) : null;
      const run = () => (open ? openPr(saved.id) : kind === "list" ? listPrs() : taskPr(input()));
      const endpoint = kind === "list" ? list : pull;
      const id = randomUUID();
      const deliver = async () => {
        server.calls.mockClear();
        expect((await send(event, action, fields, id)).status).toBe(200);
      };
      await deliver();
      await deliver();
      expect(await current()).toEqual({ ...a.slot, recheckAt: expect.any(Date) });
      expect((await run()).status).toBe(open ? 303 : kind === "list" ? 200 : 201);
      expect(paths().filter((p) => p === collaborator || p === endpoint)).toEqual([
        collaborator,
        endpoint,
      ]);
      await reconnect();
      await deliver();
      server.handlers[collaborator] = () => new Response(null, { status: 502 });
      const before = await current();
      const retry = () => (kind === "create" ? task.create(input(issue)) : run());
      expect((await retry()).status).toBe(503);
      expect(await current()).toEqual(before);
      expect(paths()).not.toContain(endpoint);
      expect(paths()).not.toContain(ticket);
      server.handlers[collaborator] = () => Response.json({ ...role, permission: "read" });
      await failure(
        await retry(),
        kind === "create" ? "github_issue_access_lost" : "github_pr_access_lost",
      );
      expect(await current()).toMatchObject({ accessLost: true, revision: 2 });
      expect(paths()).not.toContain(endpoint);
      expect(paths()).not.toContain(ticket);
    });
  }

  it("keeps a loss during recovery and checks again on the next list", async () => {
    await lose();
    const lost = await current();
    let during: typeof lost | undefined;
    server.handlers[collaborator] = async () => {
      await send();
      during = await current();
      return Response.json(role);
    };
    await data(await call("changeGitHubRepositoryConnection", { action: "check", revision: 1 }));
    expect(during).toEqual({ ...lost, recheckAt: expect.any(Date) });
    expect(await current()).toMatchObject({ accessLost: false, revision: 2 });
    server.calls.mockClear();
    server.handlers[collaborator] = () => Response.json({ ...role, permission: "read" });
    expect((await listPrs(2)).status).toBe(409);
    expect(paths()).toContain(collaborator);
    expect(paths()).not.toContain(list);
    expect(await current()).toMatchObject({
      accessLost: true,
      lossReason: "role_lost",
      revision: 3,
    });
  });

  it("skips a connection disconnected while the event waits for its row", async () => {
    const { pending } = await db.$transaction(async (tx) => {
      await disconnect(tx.projectGitHubRepository);
      const pending = send();
      await expect
        .poll(
          async () => {
            const locks = await tx.$queryRaw`SELECT 1 FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
            return locks;
          },
          { interval: 5, timeout: 500 },
        )
        .not.toHaveLength(0);
      return { pending };
    });
    expect((await pending).status).toBe(200);
    expect(await current()).toMatchObject({ binding: null, revision: 2, recheckAt: null });
  });

  it("counts a check at the event time as stale", async () => {
    await send();
    await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "verifiedAt" = "recheckAt"`;
    expect((await listPrs()).status).toBe(200);
    expect((await listPrs()).status).toBe(200);
    expect(paths().filter((p) => p === collaborator)).toHaveLength(1);
  });

  it.each(["check", "scope", "data", "cleanup", "twice"])(
    "rechecks a list during %s",
    async (stage) => {
      const endpoint =
        stage === "check"
          ? collaborator
          : stage === "scope"
            ? lookup[2]!
            : stage === "cleanup"
              ? "/installation/token"
              : list;
      if (stage === "check") await send();
      const original = server.handlers[endpoint];
      let calls = 0;
      server.handlers[endpoint] = async (url, init) => {
        if (++calls === 1 || stage === "twice") await send();
        return original ? original(url, init) : new Response(null, { status: 204 });
      };
      const response = await listPrs();
      expect(response.status).toBe(stage === "twice" ? 503 : 200);
      expect(paths().filter((p) => p === collaborator)).toHaveLength(stage === "check" ? 2 : 1);
      expect(paths().filter((p) => p === list)).toHaveLength(
        ["check", "scope"].includes(stage) ? 1 : 2,
      );
      expect((await current()).accessLost).toBe(false);
    },
  );

  it.each(["open", "create", "insert"])(
    "discards the first result on an event during %s",
    async (stage) => {
      const open = stage === "open";
      const saved = open ? await data(await sessionPr(input()), 201) : null;
      server.calls.mockClear();
      const trigger = async () => {
        await send();
        server.handlers[collaborator] = () => Response.json({ ...role, permission: "read" });
      };
      if (stage === "insert") {
        // A second project in the same workspace must not supply the event time.
        const other = await db.project.create({
          data: { workspaceId: a.scope.workspaceId, name: "Other", creationKey: randomUUID() },
        });
        await slots.create({
          data: { ...a.data, projectId: other.id, installationId: "23", repositoryId: "45" },
        });
        const driver: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
        const query = driver.query;
        vi.spyOn(driver, "query").mockImplementation(async function (
          this: Client,
          config,
          ...rest: unknown[]
        ) {
          const result = await Reflect.apply(query, this, [config, ...rest]);
          if (config.text?.includes('INSERT INTO "public"."TaskPullRequestLink"')) await trigger();
          return result;
        });
      } else {
        server.handlers[pull] = async () => {
          await trigger();
          return Response.json(pullBody());
        };
      }
      await failure(await (open ? openPr(saved.id) : taskPr(input())), "github_pr_access_lost");
      expect(paths().filter((p) => p === collaborator || p === pull)).toEqual([pull, collaborator]);
      expect(await db.taskPullRequestLink.count()).toBe(0);
    },
  );
});
