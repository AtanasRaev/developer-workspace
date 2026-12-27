import { createHash, randomUUID } from "node:crypto";
import { Pool, type QueryConfig, type QueryResult } from "pg";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import * as callback from "@/app/api/v1/github/callback/route";
import * as setup from "@/app/api/v1/github/setup/route";
import * as flow from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/flow/route";
import * as connection from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { readFlow, writeFlow, callback as finishFlow } from "@/modules/github-repositories/flow";
import { changeGitHubRepository } from "@/modules/github-repositories";
import * as logger from "@/lib/logger";
import { lockWorkspaceForTimeWrite, lockTimeProject } from "@/modules/time-tracking/locks";
import { apiRequest } from "../setup/api-request";
import { authRequest, BASE_URL, sessionCookie } from "../setup/auth-request";
import {
  authorization,
  installation,
  issued,
  answers,
  code,
  fakeApp,
  githubUser,
  listing,
  lookup,
  oauth,
  repo,
  role,
} from "../setup/github-app";
import { token } from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace, PASSWORD } from "../setup/users";

const db = getDb();
const flows = db.gitHubConnectionFlow;
const slots = db.projectGitHubRepository;
async function project(id: string) {
  return (
    await db.project.create({ data: { workspaceId: id, name: "Test", creationKey: randomUUID() } })
  ).id;
}
async function owner() {
  const user = await createSignedInUser(db, randomUUID() + "@example.com");
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });
  return { ...user, id, projectId: await project(id) };
}
type Owner = Awaited<ReturnType<typeof owner>>;
let a: Owner;
let server: ReturnType<typeof fakeApp>;
let logs: string;
let secrets: string[];
beforeEach(async () => {
  await resetTestDatabase(db);
  server = fakeApp();
  logs = "";
  secrets = [
    code,
    token,
    oauth.access_token,
    oauth.refresh_token,
    process.env.GITHUB_APP_CLIENT_SECRET!,
  ];
  vi.spyOn(logger, "getLogger").mockReturnValue(
    logger.createLogger({
      write(line) {
        logs += line;
      },
    }),
  );
  a = await owner();
});
afterEach(async () => {
  const records = JSON.stringify([
    await flows.findMany(),
    await slots.findMany(),
    await db.account.findMany(),
  ]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const value of [...secrets, repo.full_name, githubUser.login])
    expect(logs.includes(value)).toBe(false);
  for (const value of secrets) expect(records.includes(value)).toBe(false);
});
afterAll(() => db.$disconnect());

async function safe(response: Response) {
  const serialized = JSON.stringify([...response.headers]) + (await response.clone().text());
  for (const value of secrets) expect(serialized.includes(value)).toBe(false);
  return response;
}
function call(target: Owner, body?: object, base = false) {
  const { id, projectId, cookie } = target;
  const route = base ? connection : flow;
  return apiRequest(
    body ? route.POST : route.GET,
    `/workspaces/${id}/projects/${projectId}/github-repository` + (base ? "" : "/flow"),
    {
      method: body ? "POST" : "GET",
      params: { id, projectId },
      cookie,
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify(body),
    },
  ).then(safe);
}
async function data(res: Response) {
  expect(res.status).toBe(200);
  return (await res.json()).data;
}
async function start(target = a) {
  const url = new URL((await data(await call(target, { action: "start" }))).authorizeUrl);
  const state = url.searchParams.get("state")!;
  secrets.push(state);
  expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: "SyntheticClientID",
    redirect_uri: BASE_URL + "/api/v1/github/callback",
    code_challenge_method: "S256",
    allow_signup: "false",
  });
  return { state, challenge: url.searchParams.get("code_challenge") };
}
function finish(state: string, target = a, params = "code=" + code) {
  return apiRequest(callback.GET, `/github/callback?state=${state}&${params}`, {
    cookie: target.cookie,
  }).then(safe);
}
async function failed(response: Response) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(BASE_URL + "/app?github=failed");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
}
async function ready(target = a) {
  const { state } = await start(target);
  expect((await finish(state, target)).status).toBe(303);
  const result = await data(await call(target));
  expect(result).toMatchObject({
    status: "choose",
    githubUserId: 55,
    candidates: [{ role: "write", repositoryId: 44 }],
  });
  return { action: "choose", repositoryId: 44, flowId: result.flowId as string };
}
const check = (revision: number) => call(a, { action: "check", revision }, true);
async function connect(target = a) {
  const result = await data(await call(target, await ready(target)));
  expect(result.state).toMatchObject({ status: "verified", revision: 1, canVerify: false });
}
async function signIn() {
  const response = await authRequest("/sign-in/email", {
    body: { email: a.email, password: PASSWORD },
  });
  expect(response.status).toBe(200);
  return { ...a, cookie: sessionCookie(response)! };
}

async function addOwnerMember() {
  const { id: userId } = await db.user.create({
    data: { name: "Other", email: "other@example.com" },
  });
  await db.workspaceMember.create({ data: { workspaceId: a.id, userId, role: "OWNER" } });
  return userId;
}

it("binds state to the exact session, spends it once and revokes before redirect", async () => {
  const { state, challenge } = await start();
  expect(await data(await call(a))).toEqual({ status: "pending" });
  const b = await owner();
  const second = await signIn();
  await failed(await apiRequest(callback.GET, "/github/callback", { cookie: a.cookie }));
  await failed(await finish(state, a, ""));
  await failed(await finish(state, a, "code=x&error=access_denied"));
  expect(
    (await apiRequest(callback.HEAD, "/github/callback?state=" + state, { cookie: a.cookie }))
      .status,
  ).toBe(405);
  for (const target of [{ ...a, cookie: "" }, second, b]) await failed(await finish(state, target));
  await failed(await finish("x".repeat(43)));
  expect(server.calls).not.toHaveBeenCalled();
  const parallel = await Promise.all([finish(state), finish(state)]);
  expect(parallel.map((r) => r.status)).toEqual([303, 303]);
  expect(parallel.map((r) => r.headers.get("location")).sort()).toEqual(
    [
      `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}/github?github=choose`,
      BASE_URL + "/app?github=failed",
    ].sort(),
  );
  await failed(await finish(state));
  expect(await data(await call(second))).toEqual({ status: "expired" });
  const calls = server.calls.mock.calls;
  expect(calls.map(([url]) => new URL(url).pathname)).toEqual([
    ...authorization,
    "/applications/SyntheticClientID/token",
  ]);
  const exchange = JSON.parse(String(calls[0]![1].body));
  expect(exchange.client_secret === process.env.GITHUB_APP_CLIENT_SECRET).toBe(true);
  expect(exchange.redirect_uri).toBe(BASE_URL + "/api/v1/github/callback");
  expect(createHash("sha256").update(exchange.code_verifier).digest("base64url")).toBe(challenge);
  secrets.push(exchange.code_verifier);
  expect(calls.at(-1)![1].method).toBe("DELETE");
  expect(JSON.parse(String(calls.at(-1)![1].body)).access_token === oauth.access_token).toBe(true);
});

it.each(["App", "session", "user", "project"])(
  "hides completed choices from another %s",
  async (other) => {
    const { flowId } = await ready();
    let reader = a;
    if (other === "App") vi.stubEnv("GITHUB_APP_ID", "12");
    if (other === "session") reader = await signIn();
    if (other === "user") {
      const { userId } = await owner();
      const { id: sessionId } = await db.session.findFirstOrThrow({ where: { userId } });
      await db.workspaceMember.create({ data: { workspaceId: a.id, userId, role: "OWNER" } });
      await flows.update({ where: { id: flowId }, data: { userId, sessionId } });
    }
    if (other === "project") reader = { ...a, projectId: await project(a.id) };
    const response = await call(reader);
    expect(await response.clone().text()).not.toContain('"candidates"');
    expect(await data(response)).toEqual({ status: "expired" });
    expect(logs).not.toContain("api.unhandled_error");
  },
);

it("reads only the requested project and its own slot in the requested workspace", async () => {
  const b = await owner();
  await slots.create({ data: { workspaceId: a.id, projectId: await project(a.id), revision: 1 } });
  await ready();
  for (const projectId of [b.projectId, randomUUID()]) {
    const response = await call({ ...a, projectId });
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("NOT_FOUND");
  }
});

it.each([
  "sign-out",
  "account deletion",
  "ownership transfer",
  "workspace type change",
  "replacement Personal workspace",
  "session and flow user change",
  "session user change",
  "role change",
  "session expiry by update",
  "session expiry by time",
  "flow expiry",
  "new start",
  "project archive",
  "project deletion",
  "slot connection",
  "slot revision change",
])("withholds choices after %s before the final flow read", async (change) => {
  const scope = { workspaceId: a.id, projectId: a.projectId };
  if (change === "slot connection") await slots.create({ data: { ...scope, revision: 1 } });
  const { flowId } = await ready();
  const { sessionId } = await flows.findUniqueOrThrow({ where: { id: flowId } });
  const otherUserId =
    change === "session and flow user change" || change === "session user change"
      ? await addOwnerMember()
      : undefined;
  if (change === "role change") {
    // A different member and a different workspace each still have an OWNER.
    await addOwnerMember();
    await createTeamWorkspace(db, a.userId);
  }
  if (change === "session expiry by update") await signIn();
  if (change === "session expiry by time")
    await db.$executeRaw`UPDATE "Session" SET "expiresAt" = clock_timestamp() + interval '650 milliseconds' WHERE "userId"=${a.userId}::uuid`;

  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  let paused = false;
  const spy = vi.spyOn(pool, "query").mockImplementation(async function (this: Pool, config) {
    if (config.text.includes("statement_timestamp()")) {
      spy.mockRestore();
      paused = true;
      if (change === "sign-out") {
        const response = await authRequest("/sign-out", { cookie: a.cookie, origin: BASE_URL });
        expect(response.status).toBe(200);
      }
      if (change === "account deletion" || change === "ownership transfer") {
        const next = await db.user.create({ data: { name: "New", email: "next@example.com" } });
        await db.workspace.update({ where: { id: a.id }, data: { ownerId: next.id } });
        if (change === "account deletion") await db.user.delete({ where: { id: a.userId } });
      }
      if (change === "workspace type change" || change === "replacement Personal workspace")
        await db.workspace.update({ where: { id: a.id }, data: { type: "TEAM" } });
      if (change === "replacement Personal workspace") {
        const id = await createTeamWorkspace(db, a.userId);
        await db.workspace.update({ where: { id }, data: { type: "PERSONAL" } });
      }
      if (otherUserId) {
        await db.session.update({ where: { id: sessionId }, data: { userId: otherUserId } });
        if (change === "session and flow user change")
          await flows.update({ where: { id: flowId }, data: { userId: otherUserId } });
      }
      if (change === "role change")
        await db.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId: a.id, userId: a.userId } },
          data: { role: "ADMIN" },
        });
      if (change === "session expiry by update")
        await db.session.update({
          where: { id: sessionId },
          data: { expiresAt: new Date(0) },
        });
      if (change === "session expiry by time") await db.$executeRaw`SELECT pg_sleep(0.9)`;
      if (change === "flow expiry") await flows.updateMany({ data: { expiresAt: new Date(0) } });
      if (change === "new start") await start();
      if (change === "project archive")
        await db.project.update({ where: { id: a.projectId }, data: { archivedAt: new Date() } });
      if (change === "project deletion") await db.project.delete({ where: { id: a.projectId } });
      if (change === "slot connection")
        await slots.updateMany({
          where: scope,
          data: {
            binding: "b".repeat(64),
            repositoryId: "99",
            name: "Team/Repo",
            url: "https://github.com/Team/Repo",
            verifiedAt: new Date(),
          },
        });
      if (change === "slot revision change")
        await slots.create({ data: { ...scope, revision: 1 } });
    }
    return query.call(this, config);
  });
  const response = await call(a);
  expect(paused).toBe(true);
  expect(await response.clone().text()).not.toContain('"candidates"');
  if (change === "project archive") {
    expect(response.status).toBe(409);
    expect((await response.json()).error.details[0].code).toBe("github_archived");
  } else if (change === "project deletion") {
    expect(response.status).toBe(404);
    expect((await response.json()).error.code).toBe("NOT_FOUND");
  } else {
    expect(await data(response)).toEqual({
      status: change === "new start" ? "pending" : "expired",
    });
  }
  if (change === "sign-out" || change === "account deletion") expect(await flows.count()).toBe(0);
  expect(logs).not.toContain("api.unhandled_error");
});

it("expires, replaces and removes the flow on sign-out", async () => {
  const old = await start();
  const current = await start();
  await failed(await finish(old.state));
  await flows.updateMany({ data: { expiresAt: new Date(0) } });
  await failed(await finish(current.state));
  expect(await data(await call(a))).toEqual({ status: "expired" });
  const { state } = await start();
  expect((await authRequest("/sign-out", { cookie: a.cookie, origin: BASE_URL })).status).toBe(200);
  expect(await flows.count()).toBe(0);
  await failed(await finish(state));
  await failed(await finish(state, await signIn()));
  expect(server.calls).not.toHaveBeenCalled();
});

it("handles denial and setup without trusting GitHub redirect fields", async () => {
  const denied = await finish(
    (await start()).state,
    a,
    "error=access_denied&next=https://example.com",
  );
  expect(denied.headers.get("location")).toBe(
    `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}/github?github=failed`,
  );
  expect(await data(await call(a))).toEqual({ status: "failed", reason: "denied" });
  const response = await apiRequest(
    setup.GET,
    "/github/setup?installation_id=12&next=https://example.com",
    { cookie: a.cookie },
  );
  expect(response.headers.get("location")).toBe(BASE_URL + "/app");
  expect(server.calls).not.toHaveBeenCalled();
  server.handlers["/user/installations"] = () =>
    Response.json({ total_count: 0, installations: [] });
  const install = await finish((await start()).state);
  expect(install.headers.get("location")).toBe(
    `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}/github?github=install_required`,
  );
  expect(install.headers.get("referrer-policy")).toBe("no-referrer");
  expect(install.headers.get("cache-control")).toBe("no-store");
  expect(await data(await call(a))).toEqual({
    status: "install_required",
    incomplete: false,
    installUrl: "https://github.com/apps/synthetic-app/installations/new",
  });
});

it("discards credentials after failures, including failed revocation", async () => {
  server.handlers["/applications/SyntheticClientID/token"] = () =>
    new Response(code, { status: 500 });
  for (const path of authorization) {
    server.handlers[path] = () => Response.json({ ...oauth, code }, { status: 500 });
    await finish((await start()).state);
    expect(await data(await call(a))).toMatchObject({
      status: "failed",
      reason: "provider",
      incomplete: true,
    });
    delete server.handlers[path];
  }
  await ready();
  expect(logs.match(/github.token_revocation_failed/g)).toHaveLength(4);
});

it("binds the choice to session, project and candidate, and handles parallel retries", async () => {
  const body = await ready();
  const b = await owner();
  for (const other of [b, await signIn(), { ...a, projectId: await project(a.id) }])
    expect((await call(other, body)).status).toBe(409);
  expect((await call({ ...a, id: b.id }, body)).status).toBe(404);
  expect((await call(a, { ...body, repositoryId: 45 })).status).toBe(409);
  const [first, second] = await Promise.all([call(a, body), call(a, body)]);
  expect([first.status, second.status].sort()).toEqual([200, 409]);
  expect((await (first.status === 409 ? first : second).json()).error.details[0].code).toBe(
    "github_connection_changed",
  );
  expect(await flows.count()).toBe(0);
  expect(await slots.findFirst()).toMatchObject({
    repositoryRole: "write",
    githubLogin: githubUser.login,
    revision: 1,
  });
  for (const [url, init] of server.calls.mock.calls) {
    expect(new URL(url).origin).toBe(
      url.includes("/login/oauth") ? "https://github.com" : "https://api.github.com",
    );
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
    if (url.endsWith("/access_tokens"))
      expect(JSON.parse(String(init.body))).toEqual({
        permissions: { metadata: "read" },
        repository_ids: [44],
      });
  }
  server.calls.mockClear();
  expect((await call(a, body)).status).toBe(409);
  expect(await data(await call(a, undefined, true))).toMatchObject({
    status: "verified",
    revision: 1,
  });
  expect((await call(a, { action: "start" })).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects a lowered role, repository removal and changed visibility before choice", async () => {
  const body = await ready();
  server.handlers[lookup[4]!] = () => Response.json({ ...role, permission: "read" });
  expect((await call(a, body)).status).toBe(409);
  expect(logs.match(/github.saved_operation_failed/g)).toHaveLength(1);
  server.handlers[lookup[2]!] = () => Response.json({ total_count: 0, repositories: [] });
  expect((await call(a, body)).status).toBe(409);
  server.handlers[lookup[2]!] = () =>
    Response.json({ ...listing, repositories: [{ ...repo, visibility: "public" }] });
  expect((await call(a, body)).status).toBe(409);
  expect(await slots.count()).toBe(0);
});

it.each(["archive", "delete", "session", "role", "owner", "replace", "disconnect", "occupied"])(
  "rejects %s during choice",
  async (change) => {
    const body = await ready();
    server.handlers[lookup[4]!] = async () => {
      const where = { id: a.projectId };
      if (change === "archive")
        await db.project.update({ where, data: { archivedAt: new Date() } });
      if (change === "delete") await db.project.delete({ where });
      if (change === "session") await db.session.deleteMany({ where: { userId: a.userId } });
      if (change === "role")
        await db.workspaceMember.updateMany({
          where: { workspaceId: a.id },
          data: { role: "ADMIN" },
        });
      if (change === "owner") {
        const next = await db.user.create({ data: { name: "New", email: "next@example.com" } });
        await db.workspace.update({ where: { id: a.id }, data: { ownerId: next.id } });
      }
      if (change === "occupied")
        await slots.create({
          data: {
            projectId: a.projectId,
            workspaceId: a.id,
            revision: 1,
            binding: "b".repeat(64),
            repositoryId: "99",
            name: "Team/Repo",
            url: "https://github.com/Team/Repo",
            verifiedAt: new Date(),
          },
        });
      if (change === "replace") await start();
      if (change === "disconnect") await call(a, { action: "disconnect", revision: 0 }, true);
      return Response.json(role);
    };
    const expected =
      change === "session"
        ? 401
        : change === "role"
          ? 403
          : change === "owner" || change === "delete"
            ? 404
            : 409;
    expect((await call(a, body)).status).toBe(expected);
    expect(await slots.count({ where: { binding: "app" } })).toBe(0);
  },
);

it("keeps repository uniqueness and access loss local to a workspace", async () => {
  await connect();
  const other = { ...a, projectId: await project(a.id) };
  const conflict = await call(other, await ready(other));
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).error.details[0].code).toBe("github_repository_already_connected");
  const b = await owner();
  await connect(b);
  server.handlers[lookup[4]!] = () => Response.json({ ...role, user: { ...githubUser, id: 99 } });
  expect((await data(await check(1))).state).toMatchObject({
    status: "access_lost",
    lossReason: "role_lost",
    url: null,
  });
  expect(await data(await call(b, undefined, true))).toMatchObject({
    status: "verified",
    revision: 1,
  });
});

it("checks each loss reason, preserves the last verification and restores only the same identity", async () => {
  await connect();
  let revision = 1;
  const before = await slots.findFirstOrThrow();
  for (const [step, answer, lossReason] of [
    [0, 404, "installation_removed"],
    [0, { ...installation, suspended_at: "2026-01-01T00:00:00Z" }, "installation_suspended"],
    [0, { ...installation, account: { id: 99, type: "User" } }, "owner_changed"],
    [2, { total_count: 0, repositories: [] }, "repository_removed"],
    [
      2,
      { ...listing, repositories: [{ ...repo, owner: { type: "User", id: 66 } }] },
      "repository_transferred",
    ],
    [4, { ...role, permission: "read" }, "role_lost"],
    [2, { ...listing, repositories: [{ ...repo, visibility: "public" }] }, "visibility_changed"],
  ] as const) {
    const path = lookup[step]!;
    server.handlers[path] = () =>
      typeof answer === "number" ? new Response(null, { status: answer }) : Response.json(answer);
    expect((await data(await check(revision++))).state).toMatchObject({
      status: "access_lost",
      lossReason,
      verifiedAt: before.verifiedAt!.toISOString(),
    });
    delete server.handlers[path];
  }
  server.handlers[lookup[2]!] = () =>
    Response.json({
      ...listing,
      repositories: [{ ...repo, visibility: "public", full_name: "owner_org/New" }],
    });
  const user = { ...githubUser, login: "renamed" };
  server.handlers[lookup[3]!] = () => Response.json(user);
  server.handlers["/repos/owner_org/New/collaborators/renamed/permission"] = () =>
    Response.json({ ...role, user });
  expect((await data(await check(revision))).state).toMatchObject({
    status: "verified",
    lossReason: null,
    name: "owner_org/New",
  });
  expect(await slots.findFirst()).toMatchObject({
    githubLogin: "renamed",
    visibility: "public",
    githubUserId: "55",
  });
});

it("preserves the connection on outage and permits offline disconnect", async () => {
  await connect();
  const saved = await slots.findFirstOrThrow();
  for (const path of lookup) {
    server.handlers[path] = () => new Response(code, { status: 503 });
    expect((await check(1)).status).toBe(503);
    expect(await slots.findFirst()).toEqual(saved);
    delete server.handlers[path];
  }
  server.calls.mockClear();
  vi.stubEnv("GITHUB_APP_SLUG", "");
  await failed(await finish("a".repeat(43)));
  await failed(await apiRequest(setup.GET, "/github/setup", { cookie: a.cookie }));
  for (const response of [
    await call(a),
    await call(a, { action: "start" }),
    await check(1),
    await call(a, {
      action: "choose",
      repositoryId: 44,
      flowId: randomUUID(),
    }),
  ]) {
    expect(response.status).toBe(409);
    expect((await response.json()).error.details[0].code).toBe("github_binding_unavailable");
  }
  expect(
    (await data(await call(a, { action: "disconnect", revision: 1 }, true))).state.status,
  ).toBe("disconnected");
  expect(server.calls).not.toHaveBeenCalled();
});

it("removes choices with membership and workspace", async () => {
  await ready();
  await db.workspaceMember.deleteMany({ where: { workspaceId: a.id } });
  expect(await flows.count()).toBe(0);
  const b = await owner();
  await ready(b);
  await db.workspace.delete({ where: { id: b.id } });
  expect(await flows.count()).toBe(0);
});

it("limits starts by user across projects", async () => {
  await start();
  await db.rateLimit.update({
    where: { key: `github|start|${a.userId}` },
    data: { count: 10, lastRequest: BigInt(Date.now() + 60_000) },
  });
  expect((await call({ ...a, projectId: await project(a.id) }, { action: "start" })).status).toBe(
    429,
  );
});

async function waitForBlock(tx: Prisma.TransactionClient) {
  await vi.waitFor(
    async () => {
      const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
              SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
      expect(row?.waiting).toBe(true);
    },
    { timeout: 2000 },
  );
}

it.each(["session", "flow", "ownership", "state hash"])(
  "rejects a callback if %s changes while waiting",
  async (change) => {
    const { state } = await start();
    let pending: Promise<Response>;
    await db.$transaction(async (tx) => {
      await lockWorkspaceForTimeWrite(tx, a.id);
      pending = finish(state);
      await waitForBlock(tx);
      if (change === "session")
        await tx.session.updateMany({
          where: { userId: a.userId },
          data: { expiresAt: new Date(0) },
        });
      if (change === "flow")
        await tx.gitHubConnectionFlow.updateMany({ data: { expiresAt: new Date(0) } });
      if (change === "state hash")
        await tx.gitHubConnectionFlow.updateMany({ data: { stateHash: "a".repeat(64) } });
      if (change === "ownership")
        await tx.workspaceMember.updateMany({
          where: { workspaceId: a.id },
          data: { role: "ADMIN" },
        });
    });
    await failed(await pending!);
    expect(server.calls).not.toHaveBeenCalled();
  },
);

for (const writer of ["time entry", "archive"]) {
  it.each(["GET", "start", "callback", "choose"])(
    `does not deadlock %s against ${writer}`,
    async (operation) => {
      const choice = operation === "choose" ? await ready() : undefined;
      const state = operation === "callback" ? (await start()).state : undefined;
      let pending: Promise<Response>;
      await db.$transaction(async (tx) => {
        await lockWorkspaceForTimeWrite(tx, a.id);
        pending = state
          ? finish(state)
          : call(a, operation === "start" ? { action: "start" } : choice);
        if (operation === "GET") {
          expect((await pending).status).toBe(200);
        } else {
          await waitForBlock(tx);
        }
        if (writer === "time entry") await lockTimeProject(tx, a.id, a.projectId);
        else
          await tx.project.update({ where: { id: a.projectId }, data: { archivedAt: new Date() } });
      });
      const result = await pending!;
      if (state) {
        expect(result.headers.get("location")).toBe(
          `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}/github?github=${writer === "archive" ? "failed" : "choose"}`,
        );
      } else expect(result.status).toBe(writer === "archive" && operation !== "GET" ? 409 : 200);
    },
  );
}

it("rejects a direct terminal principal before any flow query or provider call", async () => {
  const { state } = await start();
  const principal = {
    authMethod: "token",
    userId: a.userId,
    workspaceId: a.id,
    projectId: a.projectId,
    purpose: "TIMER",
    control: true,
  } as const;
  const args = [principal, a.id, a.projectId] as const;
  for (const invoke of [
    () => readFlow(...args),
    () => writeFlow(...args, { action: "start" }),
    () => changeGitHubRepository(...args, { action: "check", revision: 1 }),
    () => finishFlow(principal, { state, code }),
  ])
    await expect(invoke()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  expect(server.calls).not.toHaveBeenCalled();
});

it("checks the flow user even when the session and state match", async () => {
  const { state } = await start();
  const b = await owner();
  await db.workspaceMember.create({
    data: { workspaceId: a.id, userId: b.userId, role: "MEMBER" },
  });
  await flows.updateMany({ data: { userId: b.userId } });
  await failed(await finish(state));
  expect(server.calls).not.toHaveBeenCalled();
});

it.each(["state", "session", "user", "App"])(
  "rejects a different %s at the callback lookup before locking",
  async (field) => {
    const { state } = await start();
    const { sessionId, userId, id } = await flows.findFirstOrThrow();
    if (field === "state")
      await flows.update({ where: { id }, data: { stateHash: "a".repeat(64) } });
    if (field === "session") {
      await signIn();
      const other = await db.session.findFirstOrThrow({
        where: { userId, id: { not: sessionId } },
      });
      await flows.update({ where: { id }, data: { sessionId: other.id } });
    }
    if (field === "user")
      await flows.update({ where: { id }, data: { userId: await addOwnerMember() } });
    if (field === "App") vi.stubEnv("GITHUB_APP_ID", "12");
    // The redirect hides the difference between a lookup failure and a later lock conflict.
    const principal = { authMethod: "session", userId, sessionId } as const;
    await expect(finishFlow(principal, { state, code })).rejects.toMatchObject({
      code: "CONFLICT",
      details: [{ code: "github_flow_invalid" }],
    });
    await failed(await finish(state));
    expect(server.calls).not.toHaveBeenCalled();
  },
);

it.each(["flow ID", "user", "App", "revision"])(
  "rejects a different %s at the choice lock",
  async (field) => {
    const choice = await ready();
    server.calls.mockClear();
    if (field === "flow ID") choice.flowId = randomUUID();
    if (field === "user")
      await flows.update({
        where: { id: choice.flowId },
        data: { userId: await addOwnerMember() },
      });
    if (field === "App") vi.stubEnv("GITHUB_APP_ID", "12");
    if (field === "revision")
      await slots.create({ data: { workspaceId: a.id, projectId: a.projectId, revision: 1 } });
    const response = await call(a, choice);
    expect(response.status).toBe(409);
    expect((await response.json()).error.details[0].code).toBe("github_connection_changed");
    expect(server.calls).not.toHaveBeenCalled();
  },
);

it("rejects an old tab after another GitHub identity connects the same repository", async () => {
  const old = await ready();
  server.handlers["/user"] = () => Response.json({ ...githubUser, id: 77, login: "other" });
  await finish((await start()).state);
  const { flowId } = await data(await call(a));
  const other = { ...githubUser, id: 77, login: "other" };
  server.handlers["/user/77"] = () => Response.json(other);
  server.handlers["/repos/owner_org/Example/collaborators/other/permission"] = () =>
    Response.json({ ...role, user: other });
  expect((await call(a, { ...old, flowId })).status).toBe(200);
  server.calls.mockClear();
  const stale = await call(a, old);
  expect(stale.status).toBe(409);
  expect((await stale.json()).error.details[0].code).toBe("github_connection_changed");
  expect(await slots.findFirst()).toMatchObject({ githubUserId: "77", revision: 1 });
  expect(server.calls).not.toHaveBeenCalled();
});

it("redirects an occupied flow once and hides it on replay or rate limit", async () => {
  const { state } = await start();
  await slots.create({
    data: {
      workspaceId: a.id,
      projectId: a.projectId,
      binding: "a".repeat(64),
      revision: 1,
      repositoryId: "44",
      name: repo.full_name,
      url: repo.html_url,
      verifiedAt: new Date(),
    },
  });
  const response = await finish(state);
  expect(response.headers.get("location")).toBe(
    `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}/github?github=failed`,
  );
  await failed(await finish(state));
  const next = await start({ ...a, projectId: await project(a.id) });
  await db.rateLimit.update({
    where: { key: `github|callback|${a.userId}` },
    data: { count: 10, lastRequest: BigInt(Date.now() + 60000) },
  });
  await failed(await finish(next.state));
  expect(server.calls).not.toHaveBeenCalled();
});

it("skips cleanup on reads, refused requests and disabled requests", async () => {
  const b = await owner();
  const { state } = await start();
  await ready(b);
  await flows.updateMany({ where: { workspaceId: b.id }, data: { expiresAt: new Date(0) } });
  expect(await data(await call(b))).toEqual({ status: "expired" });
  await failed(await apiRequest(callback.GET, "/github/callback"));
  await failed(await finish("x".repeat(43)));
  await failed(await finish(state, b));
  expect((await call({ ...a, cookie: b.cookie }, { action: "start" })).status).toBe(404);
  expect(await flows.count()).toBe(2);
  vi.stubEnv("GITHUB_APP_ID", "");
  expect((await call(a, { action: "start" })).status).toBe(409);
  await failed(await finish(state));
  expect(await flows.count()).toBe(2);
  vi.stubEnv("GITHUB_APP_ID", "11");
  for (const operation of ["start", "callback"]) {
    await db.rateLimit.update({
      where: { key: `github|${operation}|${a.userId}` },
      data: { count: 10, lastRequest: BigInt(Date.now() + 60000) },
    });
  }
  expect((await call(a, { action: "start" })).status).toBe(429);
  await failed(await finish(state));
  expect(await flows.count()).toBe(2);
  await db.rateLimit.deleteMany();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "GitHubConnectionFlow" WHERE "workspaceId"=${b.id}::uuid FOR UPDATE`;
    const fresh = await start();
    await finish(fresh.state);
    expect(await flows.count()).toBe(2);
  });
  await start();
  expect(await flows.count()).toBe(1);
});

it.each(["error", "timeout"])("isolates cleanup %s from start and callback", async (failure) => {
  const b = await owner();
  await ready(b);
  await flows.updateMany({ data: { expiresAt: new Date(0) } });
  await db.$executeRawUnsafe(`CREATE FUNCTION test_fail_purge() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN ${failure === "timeout" ? "PERFORM pg_sleep(2);" : "RAISE EXCEPTION 'synthetic';"} RETURN OLD; END $$`);
  try {
    await db.$executeRaw`CREATE TRIGGER test_fail_purge BEFORE DELETE ON "GitHubConnectionFlow" FOR EACH ROW EXECUTE FUNCTION test_fail_purge()`;
    await ready();
    expect(logs.match(/github.flow_purge_failed/g)).toHaveLength(2);
    expect(await flows.count()).toBe(2);
  } finally {
    await db.$executeRaw`DROP FUNCTION test_fail_purge() CASCADE`;
  }
});

it("purges abandoned choices in bounded worker batches without a live App or session", async () => {
  await ready();
  const { sessionId } = await flows.findFirstOrThrow();
  await db.session.update({ where: { id: sessionId }, data: { expiresAt: new Date(0) } });
  vi.stubEnv("GITHUB_APP_ID", "");
  await db.$executeRaw`
    WITH projects AS (
      INSERT INTO "Project" (id,"workspaceId", name, "creationKey", "updatedAt")
      SELECT gen_random_uuid(), ${a.id}::uuid, 'Batch', gen_random_uuid(), now() FROM generate_series(1,501)
      RETURNING id
    )
    INSERT INTO "GitHubConnectionFlow" (id,"workspaceId","projectId","sessionId","userId","appId",revision,"expiresAt",result)
    SELECT gen_random_uuid(), f."workspaceId",p.id,f."sessionId",f."userId",f."appId",0,now()-interval '1 minute',f.result
    FROM projects p CROSS JOIN "GitHubConnectionFlow" f`;
  await db.$executeRaw`SELECT public.purge_github_connection_flows()`;
  expect(await flows.count()).toBe(2);
  await db.$executeRaw`SELECT public.purge_github_connection_flows()`;
  expect(await flows.count()).toBe(1);
});

it("stores and returns 300 writable candidates without storing lower roles", async () => {
  const owner = "a".repeat(39);
  server.handlers[authorization[3]!] = (url) => {
    expect(url.searchParams.get("per_page")).toBe("100");
    const page = Number(url.searchParams.get("page"));
    const repositories = Array.from({ length: 100 }, (_, i) => {
      const id = (page - 1) * 100 + i + 1;
      const name = page === 1 ? "omitted" + id : String(id).padStart(100, "x");
      return {
        ...repo,
        id,
        name,
        full_name: owner + "/" + name,
        html_url: `https://github.com/${owner}/${name}`,
        owner: { ...repo.owner, login: owner },
        permissions: { admin: false, pull: true, push: page > 1 },
      };
    });
    return Response.json({ total_count: 400, repositories });
  };
  await finish((await start()).state);
  const response = await call(a);
  const text = await response.clone().text();
  const result = await data(response);
  expect(result).toMatchObject({ status: "choose", incomplete: false, omittedBelowWrite: true });
  expect(result.candidates).toHaveLength(300);
  expect(result.candidates.at(-1).repositoryId).toBe(400);
  const [stored] = await db.$queryRaw<
    { bytes: number }[]
  >`SELECT octet_length(result::text) AS bytes FROM "GitHubConnectionFlow"`;
  expect(stored?.bytes).toBeLessThan(128 * 1024);
  expect(Buffer.byteLength(text)).toBeLessThan(128 * 1024);
  expect(text + JSON.stringify(await flows.findMany())).not.toContain("omitted1");
});

const denial = {
  message:
    "There is at least one repository that does not exist or is not accessible to the parent installation.",
};
type Probe = [number, number, unknown, string?];
const probes: Probe[] = [
  [0, 200, { ...installation, app_id: 12 }],
  [0, 200, { ...installation, id: 23 }],
  [3, 200, { ...githubUser, id: 77 }],
  [0, 404, { message: "Not Found" }, "installation_removed"],
  [0, 200, { ...installation, suspended_at: "" }],
  [0, 200, { ...installation, suspended_at: "2026-02-30T00:00:00Z" }],
  [0, 200, { ...installation, suspended_at: "2026-02-01T00:00:00Z" }, "installation_suspended"],
  [0, 200, { ...installation, permissions: { metadata: "unknown" } }],
  [
    0,
    200,
    { ...installation, permissions: { metadata: "read", members: "read" } },
    "access_denied",
  ],
  [
    0,
    200,
    { ...installation, permissions: { metadata: "read", issues: "write" } },
    "access_denied",
  ],
  [1, 201, { ...issued, repository_selection: "all" }],
  [1, 201, { ...issued, repositories: [{ id: 45 }] }],
  [1, 201, { ...issued, repositories: [{ id: 44 }, { id: 45 }] }],
  [1, 201, { ...issued, permissions: {} }],
  [1, 201, { ...issued, permissions: { metadata: "read", ["__proto__"]: "write" } }],
  [1, 201, { ...issued, permissions: { metadata: "write" } }],
  [1, 201, { ...issued, permissions: { metadata: "read", issues: "read" } }],
  [1, 201, { ...issued, permissions: { metadata: "invalid" } }],
  [1, 201, { ...issued, expires_at: "invalid" }],
  [1, 422, denial, "repository_removed"],
  [1, 422, { message: denial.message + " extra" }],
  [1, 422, null],
  [1, 404, { message: "Not Found" }],
  [2, 404, { message: "Not Found" }],
  [2, 200, { total_count: 0, repositories: [] }, "repository_removed"],
  [2, 200, { ...listing, repositories: [{ ...repo, id: 45, owner: { type: "User", id: 66 } }] }],
  [
    2,
    200,
    { ...listing, repositories: [{ ...repo, owner: { type: "User", id: 66 } }] },
    "repository_transferred",
  ],
  [3, 200, { ...githubUser, id: null }],
  [4, 200, { ...role, user: null }],
  [4, 200, { ...role, permission: "unknown" }],
  [4, 200, { ...role, permission: "read" }, "role_lost"],
  [4, 200, { ...role, user: { ...githubUser, id: 77 } }, "role_lost"],
];
for (const [step, path] of lookup.entries()) {
  probes.push(
    [step, step === 1 ? 200 : 201, answers[path as keyof typeof answers]],
    [step, 410, { message: "Gone" }],
    [step, 422, { message: "Validation Failed" }],
    [step, 503, { message: "Service unavailable" }],
  );
  if (step !== 1) probes.push([step, 422, denial]);
}

it.each(["choose", "check"])(
  "classifies endpoint evidence for %s",
  async (operation) => {
    const body = await ready();
    if (operation === "check") await data(await call(a, body));
    let revision = 1;
    for (const [index, [step, status, answer, loss]] of probes.entries()) {
      if (index % 10 === 0)
        await db.rateLimit.deleteMany({ where: { key: `github|${operation}|${a.userId}` } });
      const path = lookup[step]!;
      server.handlers[path] = () => Response.json(answer, { status });
      const before = await slots.findFirst();
      server.calls.mockClear();
      const response = operation === "choose" ? await call(a, body) : await check(revision);
      const message = `probe ${index} at ${path}`;
      expect(response.status, message).toBe(!loss ? 503 : operation === "choose" ? 409 : 200);
      if (loss && operation === "check") {
        expect((await data(response)).state).toMatchObject({
          status: "access_lost",
          lossReason: loss,
          revision: ++revision,
        });
      } else {
        if (loss) expect((await response.json()).error.details[0].code).toBe("github_" + loss);
        expect(await slots.findFirst()).toEqual(before);
      }
      if (step > 1 || (step === 1 && (status === 201 || status === 200)))
        expect(server.calls.mock.calls.at(-1)?.[0]).toBe(
          "https://api.github.com/installation/token",
        );
      delete server.handlers[path];
    }
  },
  30000,
);

it("hides internal lookup failures without logging callback data", async () => {
  const { state } = await start();
  const error = new Error(code + state);
  vi.spyOn(db.gitHubConnectionFlow, "findFirst").mockRejectedValueOnce(error);
  await failed(await finish(state));
  expect(server.calls).not.toHaveBeenCalled();
});

it.each(["flow", "session"])(
  "makes no GitHub requests if the %s expires at the callback flow lock",
  async (expiry) => {
    const { state } = await start();
    if (expiry === "flow")
      await db.$executeRaw`UPDATE "GitHubConnectionFlow" SET "expiresAt" = clock_timestamp() + interval '650 milliseconds'`;
    else
      await db.$executeRaw`UPDATE "Session" SET "expiresAt" = clock_timestamp() + interval '650 milliseconds' WHERE "userId"=${a.userId}::uuid`;
    let pending: Promise<Response>;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "GitHubConnectionFlow" FOR UPDATE`;
      pending = finish(state);
      await waitForBlock(tx);
      await tx.$executeRaw`SELECT pg_sleep(0.9)`;
    });
    await failed(await pending!);
    expect(server.calls).not.toHaveBeenCalled();
    expect((await flows.findFirstOrThrow()).stateHash).not.toBeNull();
  },
);

it.each(["choose-flow", "choose-session", "check-session"])(
  "rolls back a connection write if authorization expires at the last wait (%s)",
  async (mode) => {
    const choice = await ready();
    if (mode === "check-session") await data(await call(a, choice));
    const before = await slots.findFirst();
    server.handlers[lookup[4]!] = async () => {
      if (mode === "choose-flow")
        await db.$executeRaw`UPDATE "GitHubConnectionFlow" SET "expiresAt" = clock_timestamp() + interval '650 milliseconds'`;
      else
        await db.$executeRaw`UPDATE "Session" SET "expiresAt" = clock_timestamp() + interval '650 milliseconds' WHERE "userId"=${a.userId}::uuid`;
      return Response.json(role);
    };
    let pending: Promise<Response>;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "ProjectGitHubRepository" IN SHARE MODE`;
      pending = mode === "check-session" ? check(1) : call(a, choice);
      await waitForBlock(tx);
      await tx.$executeRaw`SELECT pg_sleep(0.9)`;
    });
    expect((await pending!).status).toBe(mode === "choose-flow" ? 409 : 401);
    expect(await slots.findFirst()).toEqual(before);
    expect(await flows.count()).toBe(before ? 0 : 1);
  },
);

it("timestamps choice and manual success before the role lookup", async () => {
  const choice = await ready();
  let started: Date | undefined;
  server.handlers[lookup[4]!] = async () => {
    const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    started = row!.now;
    await db.$executeRaw`SELECT pg_sleep(0.02)`;
    return Response.json(role);
  };
  for (const run of [() => call(a, choice), () => check(1)]) {
    started = undefined;
    expect((await run()).status).toBe(200);
    const saved = await slots.findFirstOrThrow();
    expect(saved.verifiedAt!.getTime()).toBeLessThanOrEqual(Number(started));
    expect(saved.permissionsRevision).toBe(saved.revision);
  }
});

it.each(["candidate", "revision", "App", "binding"])(
  "rejects a changed %s at the final choice lock",
  async (field) => {
    if (field === "binding")
      await slots.create({ data: { workspaceId: a.id, projectId: a.projectId, revision: 1 } });
    const choice = await ready();
    server.handlers[lookup[4]!] = async () => {
      if (field === "candidate") {
        const flow = await flows.findFirstOrThrow();
        await flows.updateMany({ data: { result: { ...Object(flow.result), githubUserId: 88 } } });
      }
      if (field === "revision")
        await slots.create({ data: { workspaceId: a.id, projectId: a.projectId, revision: 1 } });
      if (field === "binding")
        await slots.updateMany({
          data: {
            binding: "b".repeat(64),
            repositoryId: "77",
            name: "Team/Repo",
            url: "https://github.com/Team/Repo",
            verifiedAt: new Date(),
          },
        });
      if (field === "App") {
        vi.stubEnv("GITHUB_APP_ID", "12");
        await flows.updateMany({ data: { appId: "12" } });
      }
      return Response.json(role);
    };
    expect((await call(a, choice)).status).toBe(409);
    expect(await slots.count({ where: { binding: "app" } })).toBe(0);
  },
);
