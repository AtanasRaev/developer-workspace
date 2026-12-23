import { randomUUID } from "node:crypto";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as branches } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/branches/route";
import { GET as commits } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/commits/route";
import { GET as issues } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/issues/route";
import { GET as pulls } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/pull-requests/route";
import {
  GET,
  POST,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { getDb } from "@/lib/db";
import { readGitHubBranches } from "@/modules/github-repositories";
import { savedConnection } from "../fixtures/github-connection";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { fakeApp, installation, issued, githubUser, lookup, repo, role } from "../setup/github-app";
import { issueInstallationPermissions as permissions } from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const slots = db.projectGitHubRepository;
const base = "/repos/" + repo.full_name + "/";
const issue = { number: 7, title: "Synthetic title", state: "open" };
const sha = "a".repeat(40);
const lists = [
  {
    route: pulls,
    path: "pulls",
    permission: "pull_requests",
    code: "pr",
    body: [{ ...issue, base: { repo: { id: 44 } } }],
    expected: { items: [{ number: 7 }] },
  },
  {
    route: branches,
    path: "branches",
    permission: "contents",
    code: "branch",
    body: [{ name: "synthetic-branch" }],
    expected: { names: ["synthetic-branch"] },
  },
  {
    route: commits,
    path: "commits",
    permission: "contents",
    code: "commit",
    body: [{ sha, commit: { message: "Subject", committer: { date: "2026-01-02T03:04:05Z" } } }],
    expected: { items: [{ sha, subject: "Subject" }] },
  },
  {
    route: issues,
    path: "issues",
    permission: "issues",
    code: "issue",
    body: [issue, { ...issue, number: 8, pull_request: {} }],
    expected: { items: [{ number: 7 }], filteredPullRequests: 1 },
  },
] as const;
type List = (typeof lists)[number];

async function owner(installationId = "22") {
  const { userId, cookie } = await createSignedInUser(db, randomUUID() + "@example.com");
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Synthetic", creationKey: randomUUID() },
  });
  const data = { ...savedConnection(id, projectId, userId), installationId };
  await slots.create({ data });
  return { id, projectId, cookie, userId, data };
}
type Owner = Awaited<ReturnType<typeof owner>>;
let a: Owner;
let server: ReturnType<typeof fakeApp>;
const paths = () => server.calls.mock.calls.map(([url]) => new URL(url).pathname);
const slot = () => slots.findFirstOrThrow({ where: { workspaceId: a.id } });
function age(seconds: number) {
  return db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "verifiedAt" = clock_timestamp() - ${seconds} * interval '1 second' WHERE "workspaceId" = ${a.id}::uuid`;
}
function api(target: Owner, list?: List, revision = 1, page = 1, action?: string) {
  const { id, projectId, cookie } = target;
  const suffix = list
    ? "/" +
      (list.route === pulls ? "pull-requests" : list.path) +
      "?revision=" +
      revision +
      "&page=" +
      page
    : "";
  return apiRequest(
    list?.route ?? (action ? POST : GET),
    `/workspaces/${id}/projects/${projectId}/github-repository` + suffix,
    {
      method: action ? "POST" : "GET",
      params: { id, projectId },
      cookie,
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: action ? JSON.stringify({ action, revision }) : undefined,
    },
  );
}
const load = () => api(a, lists[1]);
const manual = (revision = 1) => api(a, undefined, revision, 1, "check");
async function data(response: Response) {
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
function install(extra = {}) {
  return Response.json({ ...installation, permissions, repository_selection: "all", ...extra });
}
beforeEach(async () => {
  await resetTestDatabase(db);
  server = fakeApp();
  a = await owner();
  server.handlers[lookup[0]!] = () => install();
  server.handlers[lookup[1]!] = (_, init) =>
    Response.json(
      { ...issued, permissions: JSON.parse(String(init.body)).permissions },
      { status: 201 },
    );
  for (const list of lists)
    server.handlers[base + list.path] = (url) => {
      url.searchParams.set("page", String(Number(url.searchParams.get("page")) + 1));
      return Response.json(list.body, { headers: { link: "<" + url.href + '>; rel="next"' } });
    };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it.each(lists)("checks stale access once and scopes every $path page", async (list) => {
  await age(601);
  expect(await data(await api(a))).toMatchObject({
    canVerify: false,
    capabilities: { canCheck: true, branches: "unknown" },
  });
  for (const page of [1, 2, 50]) {
    expect(await data(await api(a, list, 1, page))).toMatchObject({
      ...list.expected,
      hasNext: page < 50,
    });
    expect(server.calls.mock.calls.at(-2)?.[0]).toContain("page=" + page);
    expect(paths().at(-1)).toBe("/installation/token");
  }
  expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
  expect(paths().filter((p) => p === "/installation/token")).toHaveLength(4);
  const scopes = server.calls.mock.calls
    .filter(([url]) => url.endsWith("/access_tokens"))
    .map(([, init]) => JSON.parse(String(init.body)));
  expect(scopes).toEqual([
    { repository_ids: [44], permissions: { metadata: "read" } },
    ...Array(3).fill({
      repository_ids: [44],
      permissions: { metadata: "read", [list.permission]: "read" },
    }),
  ]);
  expect(await slot()).toMatchObject({
    revision: 1,
    githubLogin: githubUser.login,
    name: repo.full_name,
    url: repo.html_url,
    repositoryRole: "write",
    listPermissions: 7,
  });
  expect(await data(await api(a))).toMatchObject({
    canVerify: false,
    capabilities: {
      canCheck: true,
      pullRequests: "available",
      branches: "available",
      commits: "available",
      issues: "available",
    },
  });
  expect((await api(a, list, 1, 51)).status).toBe(400);
});

it("checks local access on each list before GitHub", async () => {
  const b = await owner();
  const team = await createTeamWorkspace(db, a.userId);
  async function blocked(status: number, target = a, revision = 1) {
    for (const list of lists) expect((await api(target, list, revision)).status).toBe(status);
  }
  await blocked(404, { ...a, id: team });
  await blocked(404, { ...a, id: b.id });
  await blocked(404, { ...a, projectId: b.projectId });
  await blocked(404, { ...a, cookie: b.cookie });
  await blocked(409, a, 2);
  expect((await (await api(a, lists[1], 2)).json()).error.details[0].code).toBe("github_revision");
  vi.stubEnv("GITHUB_APP_ID", "12");
  await blocked(409);
  expect((await data(await api(a))).capabilities.canCheck).toBe(false);
  vi.stubEnv("GITHUB_APP_ID", "");
  await blocked(409);
  vi.stubEnv("GITHUB_APP_ID", "11");
  await slots.updateMany({ data: { listPermissions: 7 } });
  await db.project.update({ where: { id: a.projectId }, data: { archivedAt: new Date() } });
  await blocked(409);
  expect((await data(await api(a))).capabilities).toMatchObject({
    canCheck: false,
    branches: "unknown",
  });
  await db.project.update({ where: { id: a.projectId }, data: { archivedAt: null } });
  await slots.updateMany({ data: { accessLost: true, url: null, lossReason: "role_lost" } });
  await blocked(409);
  expect((await data(await api(a))).capabilities.canCheck).toBe(true);
  await data(await api(a, undefined, 1, 1, "disconnect"));
  await blocked(409, a, 2);
  expect((await (await api(a, lists[1], 2)).json()).error.details[0].code).toBe(
    "github_connection_changed",
  );
  expect(server.calls).not.toHaveBeenCalled();
});

it("requires the actual connector even for a current Personal Owner", async () => {
  const other = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
  await db.workspaceMember.create({ data: { userId: other.id, workspaceId: a.id, role: "OWNER" } });
  await slots.deleteMany();
  await slots.create({ data: { ...a.data, connectedBy: other.id } });
  expect((await load()).status).toBe(409);
  expect((await data(await api(a))).capabilities.canCheck).toBe(false);
  expect(server.calls).not.toHaveBeenCalled();
});

it("uses the database clock and refuses an expired result after a read", async () => {
  await age(595);
  vi.spyOn(Date, "now").mockImplementation(() => new Date().getTime() + 120000);
  expect((await load()).status).toBe(200);
  expect(paths()).not.toContain(lookup[3]);
  server.handlers[base + "branches"] = async () => {
    await age(600);
    return Response.json(lists[1].body);
  };
  expect((await load()).status).toBe(409);
});

it("keeps a failed check local and recovers only by manual check", async () => {
  const b = await owner();
  const other = await slots.findFirstOrThrow({ where: { workspaceId: b.id } });
  const original = await slot();
  server.handlers[lookup[3]!] = () => Response.json({ ...githubUser, id: 77 });
  expect((await load()).status).toBe(503);
  expect(await slot()).toEqual(original);
  delete server.handlers[lookup[3]!];
  server.handlers[lookup[4]!] = () => Response.json({ ...role, user: { ...githubUser, id: 77 } });
  const loss = await load();
  expect(loss.status).toBe(409);
  expect((await loss.json()).error.details[0].code).toBe("github_branch_access_lost");
  expect(await slot()).toMatchObject({
    revision: 2,
    accessLost: true,
    lossReason: "role_lost",
    verifiedAt: original.verifiedAt,
  });
  expect(paths()).not.toContain(base + "branches");
  delete server.handlers[lookup[4]!];
  expect((await api(a, lists[1], 2)).status).toBe(409);
  expect((await data(await manual(2))).state).toMatchObject({ status: "verified", revision: 3 });
  expect((await api(a, lists[1], 3)).status).toBe(200);
  expect(await slots.findFirstOrThrow({ where: { workspaceId: b.id } })).toEqual(other);
});

it("judges each permission separately for selected repositories", async () => {
  for (const missing of ["issues", "contents", "pull_requests"]) {
    const allowed = Object.fromEntries(
      Object.entries(permissions).filter(([key]) => key !== missing),
    );
    server.handlers[lookup[0]!] = () =>
      install({ permissions: allowed, repository_selection: "selected" });
    await age(610);
    for (const list of lists) {
      const res = await api(a, list);
      if (list.permission === missing) {
        expect(res.status).toBe(409);
        expect((await res.json()).error.details[0].code).toBe(
          "github_" + list.code + "_permission",
        );
      } else expect(res.status).toBe(200);
    }
    const capability = (p: string) => (p === missing ? "permission_missing" : "available");
    expect((await data(await api(a))).capabilities).toEqual({
      canCheck: true,
      pullRequests: capability("pull_requests"),
      branches: capability("contents"),
      commits: capability("contents"),
      issues: capability("issues"),
    });
  }
});

it("runs one full check on a data denial and uses its result", async () => {
  await age(0);
  for (const status of [401, 403, 404, 410]) {
    server.calls.mockClear();
    server.handlers[base + "branches"] = () => new Response(null, { status });
    expect((await load()).status).toBe(503);
    expect(paths().filter((p) => p === lookup[3])).toHaveLength(1);
    expect((await slot()).accessLost).toBe(false);
  }
  server.handlers[base + "branches"] = () => {
    server.handlers[lookup[0]!] = () => install({ permissions: { metadata: "read" } });
    return new Response(null, { status: 404 });
  };
  const missing = await load();
  expect(missing.status).toBe(409);
  expect((await missing.json()).error.details[0].code).toBe("github_branch_permission");
  server.handlers[lookup[0]!] = () => install({ permissions: { ...permissions, issues: "write" } });
  const loss = await load();
  expect(loss.status).toBe(409);
  expect((await loss.json()).error.details[0].code).toBe("github_branch_access_lost");
  expect(await slot()).toMatchObject({
    revision: 2,
    accessLost: true,
    lossReason: "access_denied",
  });
});

it("limits the four lists together per user", async () => {
  await db.$executeRaw`INSERT INTO "RateLimit"(id,key,count,"lastRequest") VALUES (gen_random_uuid(),${"github|list|" + a.userId},29,(extract(epoch FROM clock_timestamp())*1000)::bigint+60000)`;
  expect((await load()).status).toBe(200);
  server.calls.mockClear();
  for (const list of lists) expect((await api(a, list)).status).toBe(429);
  expect(server.calls).not.toHaveBeenCalled();
});

it.each([
  "disconnect",
  "reconnect",
  "archive",
  "project deletion",
  "sign-out",
  "account deletion",
  "transfer",
  "membership",
  "session owner",
  "App off",
  "loss",
  "visibility",
  "revision",
])("returns no list after %s during the read", async (change) => {
  await age(1);
  let changed = false;
  server.handlers[base + "branches"] = async () => {
    const where = { id: a.projectId };
    if (change === "disconnect" || change === "reconnect") {
      await data(await api(a, undefined, 1, 1, "disconnect"));
      if (change === "reconnect") await slots.updateMany({ data: { ...a.data, revision: 3 } });
    }
    if (change === "archive") await db.project.update({ where, data: { archivedAt: new Date() } });
    if (change === "project deletion") await db.project.delete({ where });
    if (change === "sign-out") await db.session.deleteMany();
    if (change === "membership") await db.workspaceMember.updateMany({ data: { role: "ADMIN" } });
    if (["account deletion", "transfer", "session owner"].includes(change)) {
      const { id } = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
      if (change === "session owner") await db.session.updateMany({ data: { userId: id } });
      else await db.workspace.update({ where: { id: a.id }, data: { ownerId: id } });
      if (change === "account deletion") await db.user.delete({ where: { id: a.userId } });
    }
    if (change === "App off") vi.stubEnv("GITHUB_APP_ID", "");
    if (change === "loss")
      await slots.updateMany({ data: { accessLost: true, url: null, lossReason: "role_lost" } });
    if (change === "visibility") await slots.updateMany({ data: { visibility: "public" } });
    if (change === "revision") await slots.updateMany({ data: { revision: 2 } });
    changed = true;
    return Response.json(lists[1].body);
  };
  const response = await load();
  expect(changed).toBe(true);
  expect([401, 403, 404, 409]).toContain(response.status);
  expect(await response.text()).not.toContain("synthetic-branch");
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { resolve, promise };
}

it.each(["lost", "verified", "visibility", "sign-out", "archive"])(
  "discards a late check after %s",
  async (change) => {
    const first = gate();
    const resume = gate();
    server.handlers[lookup[4]!] = async () => {
      first.resolve();
      await resume.promise;
      return Response.json({ ...role, permission: change === "verified" ? "read" : "admin" });
    };
    const late = load();
    await first.promise;
    if (change === "lost" || change === "verified") {
      server.handlers[lookup[4]!] = () =>
        Response.json({ ...role, permission: change === "lost" ? "read" : "write" });
      expect((await load()).status).toBe(change === "lost" ? 409 : 200);
    }
    if (change === "visibility") await slots.updateMany({ data: { visibility: "public" } });
    if (change === "sign-out") await db.session.deleteMany();
    if (change === "archive") await db.project.updateMany({ data: { archivedAt: new Date() } });
    const saved = await slot();
    resume.resolve();
    expect((await late).status).toBe(change === "sign-out" ? 401 : 409);
    expect(await slot()).toEqual(saved);
    expect(paths().filter((p) => p === base + "branches")).toHaveLength(
      change === "verified" ? 1 : 0,
    );
  },
);

it("checks session expiry after the last lock wait and rolls back a late save", async () => {
  const original = await slot();
  server.handlers[lookup[4]!] = async () => {
    await db.$executeRaw`UPDATE "Session" SET "expiresAt"=clock_timestamp()+interval '650 milliseconds'`;
    return Response.json(role);
  };
  let pending: Promise<Response>;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "ProjectGitHubRepository" IN SHARE MODE`;
    pending = load();
    await vi.waitFor(
      async () => {
        const [row] = await tx.$queryRaw<
          unknown[]
        >`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`;
        expect(row).toBeDefined();
      },
      { timeout: 2000 },
    );
    await tx.$executeRaw`SELECT pg_sleep(0.9)`;
  });
  expect((await pending!).status).toBe(401);
  expect(await slot()).toEqual(original);
  expect(paths()).not.toContain(base + "branches");
});

it("prevents a different session and a terminal principal from using a connection", async () => {
  const b = await owner();
  const session = await db.session.findFirstOrThrow({
    where: { userId: b.userId },
    select: { id: true },
  });
  const query = { revision: 1, page: 1 };
  await expect(
    readGitHubBranches(
      { authMethod: "session", userId: a.userId, sessionId: session.id },
      a.id,
      a.projectId,
      query,
    ),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(
    readGitHubBranches(
      {
        authMethod: "token",
        userId: a.userId,
        workspaceId: a.id,
        projectId: a.projectId,
        purpose: "TIMER",
        control: false,
      },
      a.id,
      a.projectId,
      query,
    ),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  expect(server.calls).not.toHaveBeenCalled();
});

it("persists primary and secondary pauses across requests and isolates other installations", async () => {
  const b = await owner("23");
  server.handlers["/app/installations/23"] = () => install({ id: 23 });
  server.handlers["/app/installations/23/access_tokens"] = server.handlers[lookup[1]!]!;
  const same = await owner();
  const sameRow = await slots.findFirstOrThrow({ where: { workspaceId: same.id } });
  const key = "github|pause|11|22";
  for (const [status, headers, seconds] of [
    [
      403,
      {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 120),
      },
      120,
    ],
    [403, { "retry-after": "90" }, 90],
    [403, {}, 60],
    [429, {}, 60],
    [429, { "retry-after": "7200" }, 3600],
    [503, { "retry-after": "70" }, 70],
  ] as const) {
    const original = await slot();
    server.handlers[lookup[0]!] = () =>
      Response.json({ message: "secondary rate limit" }, { status, headers });
    expect((await load()).status).toBe(503);
    expect(await slot()).toEqual(original);
    const stop = Number((await db.rateLimit.findUniqueOrThrow({ where: { key } })).lastRequest);
    expect(Math.abs(stop - Date.now() - seconds * 1000)).toBeLessThan(5000);
    server.handlers[lookup[0]!] = () => install();
    server.calls.mockClear();
    expect((await load()).status).toBe(503);
    expect((await manual()).status).toBe(503);
    expect((await api(same, lists[0])).status).toBe(503);
    expect(await slots.findFirstOrThrow({ where: { workspaceId: same.id } })).toEqual(sameRow);
    expect(server.calls).not.toHaveBeenCalled();
    const before = await slots.findFirstOrThrow({ where: { workspaceId: b.id } });
    expect((await api(b, lists[1])).status).toBe(200);
    if (before.listPermissions !== null)
      expect(await slots.findFirstOrThrow({ where: { workspaceId: b.id } })).toEqual(before);
    await db.rateLimit.update({ where: { key }, data: { lastRequest: 0 } });
    expect((await load()).status).toBe(200);
  }
});

it("revokes the token even when the data request starts a pause", async () => {
  await age(0);
  server.handlers[base + "branches"] = () => new Response(null, { status: 429 });
  expect((await load()).status).toBe(503);
  expect(paths().at(-1)).toBe("/installation/token");
  expect(paths()).not.toContain(lookup[3]);
  server.calls.mockClear();
  expect((await load()).status).toBe(503);
  expect(server.calls).not.toHaveBeenCalled();
});

it("checks again before the data endpoint if the token took too long", async () => {
  await age(1);
  server.handlers[lookup[2]!] = async () => {
    await age(601);
    return Response.json({ total_count: 1, repositories: [repo] });
  };
  expect((await load()).status).toBe(409);
  expect(paths()).not.toContain(base + "branches");
  expect(paths().at(-1)).toBe("/installation/token");
});

it("rejects a slow check without extending the verification interval", async () => {
  const original = await slot();
  // Advance only the database clock used by the final transaction.
  server.handlers[lookup[4]!] = () => {
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    const query = client.query;
    vi.spyOn(client, "query").mockImplementation(function (
      this: Client,
      config,
      ...rest: unknown[]
    ) {
      if (config.text?.includes("SELECT clock_timestamp() AS now"))
        config = { ...config, text: "SELECT clock_timestamp()+interval '10 minutes' AS now" };
      return Reflect.apply(query, this, [config, ...rest]);
    });
    return Response.json(role);
  };
  expect((await load()).status).toBe(409);
  expect(await slot()).toEqual(original);
  expect(paths()).not.toContain(base + "branches");
});

it("checks future dates, validates permission storage and clears the snapshot on old disconnect", async () => {
  await age(-10);
  expect((await load()).status).toBe(200);
  expect(paths()).toContain(lookup[3]);
  await expect(slots.updateMany({ data: { listPermissions: 8 } })).rejects.toThrow();
  await slots.updateMany({
    data: {
      binding: null,
      name: null,
      repositoryId: null,
      url: null,
      verifiedAt: null,
      revision: 2,
    },
  });
  expect((await slot()).listPermissions).toBeNull();
});

it("refuses extra or incorrect token permissions without saving a loss", async () => {
  await age(1);
  const original = await slot();
  for (const scope of [
    { metadata: "read", contents: "read", issues: "read" },
    { metadata: "read", issues: "read" },
  ]) {
    server.handlers[lookup[1]!] = () =>
      Response.json({ ...issued, permissions: scope }, { status: 201 });
    expect((await load()).status).toBe(503);
    expect(paths().at(-1)).toBe("/installation/token");
    expect(paths()).not.toContain(lookup[2]);
    expect(await slot()).toEqual(original);
  }
});

it("reports confirmed loss after a list denial", async () => {
  await age(1);
  server.handlers[base + "branches"] = () => {
    server.handlers[lookup[4]!] = () => Response.json({ ...role, permission: "read" });
    return new Response(null, { status: 404 });
  };
  const res = await load();
  expect(res.status).toBe(409);
  expect((await res.json()).error.details[0].code).toBe("github_branch_access_lost");
  expect(await slot()).toMatchObject({ revision: 2, lossReason: "role_lost" });
});

it("limits check controls to a usable revision", async () => {
  await slots.updateMany({ data: { revision: 2147483647 } });
  expect((await data(await api(a))).capabilities.canCheck).toBe(false);
  expect((await api(a, lists[1], 2147483647)).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});
