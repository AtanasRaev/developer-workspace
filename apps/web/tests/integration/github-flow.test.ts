import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import * as callback from "@/app/api/v1/github/callback/route";
import * as setup from "@/app/api/v1/github/setup/route";
import * as flow from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/flow/route";
import * as connection from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { getDb } from "@/lib/db";
import * as logger from "@/lib/logger";
import { apiRequest } from "../setup/api-request";
import { authRequest, BASE_URL, sessionCookie } from "../setup/auth-request";
import {
  authorization,
  code,
  fakeApp,
  githubUser,
  listing,
  lookup,
  oauth,
  repo,
  role,
} from "../setup/github-app";
import { installation, token } from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, PASSWORD } from "../setup/users";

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
async function ready(target = a) {
  const { state } = await start(target);
  expect((await finish(state, target)).status).toBe(303);
  const result = await data(await call(target));
  expect(result).toMatchObject({
    status: "choose",
    githubUserId: 55,
    candidates: [{ role: "write", repositoryId: 44 }],
  });
  return { action: "choose", repositoryId: 44, choice: result.candidates[0].choice as string };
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

it("binds state to the exact session, spends it once and revokes before redirect", async () => {
  const { state, challenge } = await start();
  expect(await data(await call(a))).toEqual({ status: "pending" });
  const b = await owner();
  const second = await signIn();
  expect((await apiRequest(callback.GET, "/github/callback", { cookie: a.cookie })).status).toBe(
    400,
  );
  expect(
    (await apiRequest(callback.HEAD, "/github/callback?state=" + state, { cookie: a.cookie }))
      .status,
  ).toBe(405);
  expect((await finish(state, { ...a, cookie: "" })).status).toBe(401);
  for (const target of [second, b]) expect((await finish(state, target)).status).toBe(409);
  expect((await finish("x".repeat(43))).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
  const parallel = await Promise.all([finish(state), finish(state)]);
  expect(parallel.map((r) => r.status).sort()).toEqual([303, 409]);
  expect(parallel.find((r) => r.status === 303)!.headers.get("location")).toBe(
    `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}?github=choose`,
  );
  expect((await finish(state)).status).toBe(409);
  expect(await data(await call(second))).toEqual({ status: "expired" });
  const calls = server.calls.mock.calls;
  expect(calls.map(([url]) => new URL(url).pathname)).toEqual([
    ...authorization,
    "/applications/SyntheticClientID/token",
  ]);
  const exchange = JSON.parse(String(calls[0]![1].body));
  expect(exchange.redirect_uri).toBe(BASE_URL + "/api/v1/github/callback");
  expect(createHash("sha256").update(exchange.code_verifier).digest("base64url")).toBe(challenge);
  secrets.push(exchange.code_verifier);
  expect(calls.at(-1)![1].method).toBe("DELETE");
  expect(JSON.parse(String(calls.at(-1)![1].body)).access_token === oauth.access_token).toBe(true);
});

it("expires, replaces and removes the flow on sign-out", async () => {
  const old = await start();
  const current = await start();
  expect((await finish(old.state)).status).toBe(409);
  await flows.updateMany({ data: { expiresAt: new Date(0) } });
  expect((await finish(current.state)).status).toBe(409);
  expect(await data(await call(a))).toEqual({ status: "expired" });
  const { state } = await start();
  expect((await authRequest("/sign-out", { cookie: a.cookie, origin: BASE_URL })).status).toBe(200);
  expect(await flows.count()).toBe(0);
  expect((await finish(state)).status).toBe(401);
  expect((await finish(state, await signIn())).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("handles denial and setup without trusting GitHub redirect fields", async () => {
  const denied = await finish(
    (await start()).state,
    a,
    "error=access_denied&next=https://example.com",
  );
  expect(denied.headers.get("location")).toBe(
    `${BASE_URL}/app/workspaces/${a.id}/projects/${a.projectId}?github=failed`,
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
  await finish((await start()).state);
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
    expect(await data(await call(a))).toEqual({ status: "failed", reason: "provider" });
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
  expect(await data(first)).toEqual(await data(second));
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
  expect(await data(await call(a, body))).toEqual({
    state: await data(await call(a, undefined, true)),
  });
  expect((await call(a, { action: "start" })).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects a lowered role, repository removal and changed visibility before choice", async () => {
  const body = await ready();
  server.handlers[lookup[4]!] = () => Response.json({ ...role, permission: "read" });
  expect((await call(a, body)).status).toBe(409);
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
    [0, { ...installation, suspended_at: "2026-01-01" }, "installation_suspended"],
    [0, { ...installation, app_id: 12 }, "access_denied"],
    [0, { ...installation, account: { id: 99, type: "User" } }, "owner_changed"],
    [2, 404, "repository_removed"],
    [2, 410, "repository_deleted"],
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
  for (const response of [
    await call(a),
    await call(a, { action: "start" }),
    await check(1),
    await call(a, {
      action: "choose",
      repositoryId: 44,
      choice: randomUUID() + "." + "a".repeat(64),
    }),
    await finish("a".repeat(43)),
    await apiRequest(setup.GET, "/github/setup", { cookie: a.cookie }),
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
