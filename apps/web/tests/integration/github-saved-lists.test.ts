import { randomUUID } from "node:crypto";
import { Pool, type QueryConfig, type QueryResult } from "pg";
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
import * as logger from "@/lib/logger";
import { requireApp } from "@/modules/github-repositories/app";
import { discover } from "@/modules/github-repositories/app-provider";
import {
  changeGitHubRepository,
  readGitHubRepository,
  readGitHubBranches,
} from "@/modules/github-repositories";
import { savedConnection } from "../fixtures/github-connection";
import { apiRequest } from "../setup/api-request";
import { authRequest, BASE_URL, PASSWORD } from "../setup/auth-request";
import {
  code,
  detailsAnswer,
  fakeApp,
  installation,
  issued,
  githubUser,
  lookup,
  repo,
  role,
} from "../setup/github-app";
import { issuePage, issueRows } from "../setup/github-issues";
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
    expected: {
      names: ["synthetic-branch"],
      details: "available",
      items: [{ isDefault: false, comparison: { aheadBy: 0, behindBy: 0 } }],
    },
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
  return db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "listPermissions" = 7, "permissionsRevision" = revision, "verifiedAt" = statement_timestamp() - ${seconds} * interval '1 second' WHERE "workspaceId" = ${a.id}::uuid`;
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
  server.handlers["/graphql"] = (_, init) => Response.json(detailsAnswer(init));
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
  expect(await data(await api(a))).toMatchObject({
    canVerify: false,
    capabilities: { canCheck: true, branches: "unknown" },
  });
  for (const page of [1, 2, 50]) {
    expect(await data(await api(a, list, 1, page))).toMatchObject({
      ...list.expected,
      hasNext: page < 50,
    });
    expect(
      server.calls.mock.calls.at(["pulls", "branches"].includes(list.path) ? -3 : -2)?.[0],
    ).toContain("page=" + page);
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

it("reads issue labels and assignees for a Personal project without another request", async () => {
  await age(1);
  const previous = await slot();
  server.handlers[base + "issues"] = () => Response.json(issueRows);
  const logs = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  expect(await data(await api(a, lists[3]))).toEqual(issuePage(repo.full_name));
  expect(paths()).toEqual([...lookup.slice(0, 3), base + "issues", "/installation/token"]);
  const output = logs.mock.calls.map(([line]) => String(line)).join("");
  expect(output).toContain("github-repository/issues");
  expect(output).not.toMatch(/synthetic-private-value|reader|Sample|label-/);
  expect(await slot()).toEqual(previous);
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
  await age(1);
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
  await age(580);
  vi.spyOn(Date, "now").mockImplementation(() => new Date().getTime() + 120000);
  expect((await load()).status).toBe(200);
  expect(paths()).not.toContain(lookup[3]);
  server.handlers[base + "branches"] = async () => {
    delete server.handlers[base + "branches"];
    await age(600);
    return Response.json(lists[1].body);
  };
  server.handlers[lookup[4]!] = () => new Response(null, { status: 502 });
  expect((await load()).status).toBe(503);
  expect(paths()).toContain(lookup[4]);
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
      ci: "permission_missing",
    });
  }
});

it.each(["replacement", "newer check"])(
  "discards a late grant check after a %s",
  async (change) => {
    await age(60);
    server.handlers[lookup[0]!] = () =>
      install({ permissions: { metadata: "read", pull_requests: "read" } });
    let current: Awaited<ReturnType<typeof slot>> | undefined;
    server.handlers[lookup[4]!] = async () => {
      delete server.handlers[lookup[4]!];
      if (change === "replacement") {
        await data(await api(a, undefined, 1, 1, "disconnect"));
        await slots.updateMany({
          where: { workspaceId: a.id },
          data: {
            ...a.data,
            revision: 3,
            permissionsRevision: 3,
            listPermissions: 7,
            verifiedAt: new Date(),
          },
        });
      } else {
        server.handlers[lookup[0]!] = () => install();
        // A second list now gets a data denial and verifies all grants.
        server.handlers[base + "branches"] = () => new Response(null, { status: 404 });
        const newer = await load();
        if (newer.status !== 503) throw new Error("Expected a failed list read");
      }
      current = await slot();
      return Response.json(role);
    };
    expect((await load()).status).toBe(change === "replacement" ? 409 : 503);
    expect(current).toMatchObject({
      listPermissions: 7,
      accessLost: false,
      revision: change === "replacement" ? 3 : 1,
    });
    if (change === "newer check") expect(paths().filter((p) => p === lookup[4])).toHaveLength(2);
    expect(await slot()).toEqual(current);
  },
);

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
  "workspace type",
  "membership",
  "session owner",
  "App off",
  "loss",
  "visibility",
  "account type",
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
    if (change === "workspace type")
      await db.$executeRaw`UPDATE "Workspace" SET type='TEAM' WHERE id=${a.id}::uuid`;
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
    if (change === "account type")
      await slots.updateMany({ data: { accountType: "Organization" } });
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

it.each(["lost", "visibility", "sign-out", "archive"])(
  "withholds list data after %s during a check",
  async (change) => {
    const first = gate();
    const resume = gate();
    server.handlers[lookup[4]!] = async () => {
      first.resolve();
      await resume.promise;
      return Response.json({ ...role, permission: "admin" });
    };
    const late = load();
    await first.promise;
    if (change === "lost") {
      server.handlers[lookup[4]!] = () => Response.json({ ...role, permission: "read" });
      expect((await load()).status).toBe(409);
    }
    if (change === "visibility") await slots.updateMany({ data: { visibility: "public" } });
    if (change === "sign-out") await db.session.deleteMany();
    if (change === "archive") await db.project.updateMany({ data: { archivedAt: new Date() } });
    const saved = await slot();
    resume.resolve();
    expect((await late).status).toBe(change === "sign-out" ? 401 : 409);
    if (change === "archive")
      expect(await slot()).toMatchObject({
        name: repo.full_name,
        permissionsRevision: saved.revision,
        revision: saved.revision,
      });
    else expect(await slot()).toEqual(saved);
    expect(paths().filter((p) => p === base + "branches")).toHaveLength(0);
  },
);

it("confirms a competing loss after archive without starting another list", async () => {
  await age(1);
  server.handlers[base + "branches"] = () => new Response(null, { status: 404 });
  let checks = 0;
  server.handlers[lookup[4]!] = async () => {
    if (++checks === 1) {
      await age(0);
      await db.project.updateMany({ data: { archivedAt: new Date() } });
    }
    return Response.json({ ...role, permission: "read" });
  };
  expect((await (await load()).json()).error.details[0].code).toBe("github_branch_access_lost");
  expect(checks).toBe(2);
  expect(await slot()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
});

it.each(["save", "confirmation"])("blocks a manual check on archive before %s", async (step) => {
  const archive = () => db.project.updateMany({ data: { archivedAt: new Date() } });
  observeReads(async (_, n) => {
    if (step === "confirmation" && n === 2) await archive();
  });
  server.handlers[lookup[4]!] = async () => {
    if (step === "save") await archive();
    else await age(0);
    return Response.json({ ...role, permission: "read" });
  };
  const response = await manual();
  expect(response.status).toBe(409);
  expect((await response.json()).error.details[0].code).toBe("github_archived");
  expect(paths().filter((p) => p === lookup[4])).toHaveLength(1);
  expect(await slot()).toMatchObject({ revision: 1, accessLost: false });
});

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
  const key = "11|22";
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
    const stop = Number((await db.gitHubPause.findUniqueOrThrow({ where: { key } })).deadline);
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
    await db.gitHubPause.update({ where: { key }, data: { deadline: new Date(0) } });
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

// Intercept only the plain access statement. Keep the driver, SQL joins and
// transaction boundaries real. Each invocation can advance either clock.
function observeReads(intercept: (config: QueryConfig, number: number) => Promise<void>) {
  const pool: { query(config: QueryConfig): Promise<QueryResult> } = Pool.prototype;
  const query = pool.query;
  let reads = 0;
  vi.spyOn(pool, "query").mockImplementation(async function (this: Pool, config) {
    if (config.text.includes("AS started") && config.text.includes('FROM "WorkspaceMember"')) {
      config = { ...config };
      await intercept(config, ++reads);
    }
    return query.call(this, config);
  });
  return () => reads;
}

it("enforces the exact database age boundary and ten second margin", async () => {
  const initial = a.data.verifiedAt;
  let ageMs = 589999;
  observeReads(async (config) => {
    config.text = config.text.replace(
      "statement_timestamp() AS started",
      "timestamptz '" +
        initial.toISOString() +
        "' + interval '" +
        ageMs +
        " milliseconds' AS started",
    );
  });
  for (const ms of [589999, 590000, 600000, -1]) {
    ageMs = ms;
    await slots.updateMany({
      data: { verifiedAt: initial, permissionsRevision: 1, listPermissions: 7 },
    });
    server.calls.mockClear();
    expect((await load()).status).toBe(200);
    expect(paths().includes(lookup[4]!)).toBe(ms !== 589999);
  }
});

it.each(["installation", "token", "scope", "data", "cleanup", "pre-read", "answer"])(
  "rechecks once when access expires during %s",
  async (wait) => {
    await age(580);
    const original = server.handlers[base + "branches"]!;
    let reads = 0;
    let offset = 0;
    vi.spyOn(performance, "now").mockImplementation(() => Date.now() + offset);
    observeReads(async (_, n) => {
      if ((wait === "pre-read" && n === 2) || (wait === "answer" && n === 3)) offset += 10001;
    });
    const delays: Record<string, string | undefined> = {
      installation: lookup[0],
      token: lookup[1],
      scope: lookup[2],
      cleanup: "/installation/token",
    };
    const slow = delays[wait];
    if (slow) {
      const handler = server.handlers[slow];
      server.handlers[slow] = async (url, init) => {
        await age(600);
        if (handler) {
          server.handlers[slow] = handler;
          return handler(url, init);
        }
        delete server.handlers[slow];
        return wait === "cleanup"
          ? new Response(null, { status: 204 })
          : Response.json({ total_count: 1, repositories: [repo] });
      };
    }
    const repeats = ["data", "cleanup", "answer"].includes(wait);
    server.handlers[base + "branches"] = async (url, init) => {
      if (++reads === 1 && repeats) {
        if (wait === "data") await age(600);
        return Response.json([{ name: "obsolete" }]);
      }
      return original(url, init);
    };
    expect(await data(await load())).toMatchObject(lists[1].expected);
    expect(reads).toBe(repeats ? 2 : 1);
    expect(paths().filter((p) => p === lookup[4])).toHaveLength(1);
    expect(paths().at(-1)).toBe("/installation/token");
  },
);

it("bounds repeated expiry after a slow check", async () => {
  let offset = 0;
  observeReads(async (config) => {
    config.text = config.text.replace(
      "statement_timestamp() AS started",
      "statement_timestamp()+interval '" + offset + " minutes' AS started",
    );
  });
  server.handlers[lookup[4]!] = () => {
    offset += 10;
    return Response.json(role);
  };
  expect((await load()).status).toBe(503);
  expect(paths().filter((p) => p === lookup[4])).toHaveLength(2);
  expect(paths()).not.toContain(base + "branches");
});

it("checks future dates, validates permission storage and clears the snapshot on old disconnect", async () => {
  await age(-10);
  expect((await load()).status).toBe(200);
  expect(paths()).toContain(lookup[3]);
  await expect(slots.updateMany({ data: { listPermissions: 32 } })).rejects.toThrow();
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
  expect(await slot()).toMatchObject({
    connectionId: null,
    listPermissions: null,
    permissionsRevision: null,
  });
});

it("refuses extra or incorrect token permissions without saving a loss", async () => {
  await age(1);
  const original = await slot();
  for (const scope of [
    { metadata: "read", contents: "read", issues: "read" },
    { metadata: "read", contents: "read", ["__proto__"]: "write" },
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
  const reads = observeReads(async () => {});
  const failures = savedEvents();
  server.handlers[base + "branches"] = () => {
    server.handlers[lookup[4]!] = () => Response.json({ ...role, permission: "read" });
    return new Response(null, { status: 404 });
  };
  const res = await load();
  expect(res.status).toBe(409);
  expect((await res.json()).error.details[0].code).toBe("github_branch_access_lost");
  expect(await slot()).toMatchObject({ revision: 2, lossReason: "role_lost" });
  expect(failures).toMatchObject([
    { stage: "collaborator", outcome: "access_denied", httpStatus: 200 },
  ]);
  expect(reads()).toBe(3);
});

it("limits check controls to a usable revision", async () => {
  await slots.updateMany({ data: { revision: 2147483647 } });
  expect((await data(await api(a))).capabilities.canCheck).toBe(false);
  expect((await api(a, lists[1], 2147483647)).status).toBe(409);
  expect(server.calls).not.toHaveBeenCalled();
});

it("rejects inconsistent Metadata tokens on automatic checks without saving loss", async () => {
  const before = await slot();
  for (const permissions of [
    { metadata: "read", ["__proto__"]: "write" },
    { metadata: "write" },
    { metadata: "read", issues: "read" },
  ]) {
    server.handlers[lookup[1]!] = () => Response.json({ ...issued, permissions }, { status: 201 });
    expect((await load()).status).toBe(503);
    expect(paths().at(-1)).toBe("/installation/token");
    expect(await slot()).toEqual(before);
  }
});

it.each(["parallel lists", "manual first", "manual last"])(
  "returns the visibility loss saved by a competing request during %s",
  async (mode) => {
    const events = savedEvents();
    const started = gate();
    const resume = gate();
    let calls = 0;
    server.handlers[lookup[2]!] = async () => {
      if (++calls === lists.length) resume.resolve();
      started.resolve();
      if (mode === "parallel lists" || calls === 1) await resume.promise;
      return Response.json({ total_count: 1, repositories: [{ ...repo, visibility: "public" }] });
    };
    async function listLoss(list: List) {
      const response = await api(a, list);
      expect(response.status).toBe(409);
      expect((await response.json()).error.details[0].code).toBe(
        "github_" + list.code + "_access_lost",
      );
    }
    async function manualLoss() {
      expect((await data(await manual())).state.status).toBe("access_lost");
    }
    if (mode === "parallel lists") await Promise.all(lists.map(listLoss));
    else {
      const list = () => listLoss(lists[0]);
      const late = mode === "manual first" ? list() : manualLoss();
      await started.promise;
      await (mode === "manual first" ? manualLoss() : list());
      resume.resolve();
      await late;
    }
    expect(await slot()).toMatchObject({
      revision: 2,
      visibility: "public",
      lossReason: "visibility_changed",
    });
    expect(events).toMatchObject([{ stage: "scope", outcome: "access_denied" }]);
  },
);

it("returns all four parallel lists after expiry", async () => {
  await age(601);
  const all = gate();
  let calls = 0;
  server.handlers[lookup[4]!] = async () => {
    if (++calls === 4) all.resolve();
    await all.promise;
    return Response.json(role);
  };
  const pages = await Promise.all(lists.map((list) => api(a, list).then(data)));
  expect(calls).toBe(4);
  lists.forEach((list, i) => expect(pages[i]).toMatchObject(list.expected));
  expect((await slot()).revision).toBe(1);
});

for (const pair of ["auto-auto", "manual-auto", "auto-manual"]) {
  for (const last of [0, 1]) {
    it.each(["neither", "first", "second"])(
      `orders ${pair} when check ${last + 1} finishes last and %s denies`,
      async (loss) => {
        const starts = [gate(), gate()];
        const ends = [gate(), gate()];
        const denied = loss === "first" ? 0 : loss === "second" ? 1 : -1;
        let count = 0;
        server.handlers[lookup[4]!] = async () => {
          const i = count++;
          if (i < 2) {
            starts[i]!.resolve();
            await ends[i]!.promise;
          }
          // Confirm an older denial on the one permitted repeat.
          return Response.json({
            ...role,
            permission: i === denied || i === 2 ? "read" : i === 0 ? "admin" : "maintain",
          });
        };
        const manualIndex = pair.split("-").indexOf("manual");
        const run = (i: number) => (manualIndex === i ? manual() : load());
        const a1 = run(0);
        await starts[0]!.promise;
        const a2 = run(1);
        await starts[1]!.promise;
        const pending = [a1, a2];
        for (const i of [1 - last, last]) {
          ends[i]!.resolve();
          const response = await pending[i]!;
          const lost = denied === i || (i === last && denied !== -1);
          if (manualIndex === i) {
            expect((await data(response)).state.status).toBe(lost ? "access_lost" : "verified");
          } else if (lost) {
            expect((await response.json()).error.details[0].code).toBe("github_branch_access_lost");
          } else expect(response.status).toBe(200);
        }
        expect(count).toBe(denied === 0 && last === 0 ? 3 : 2);
        if (denied !== -1) {
          const manualSavedFirst = manualIndex === 1 - last && last === denied;
          expect(await slot()).toMatchObject({
            revision: manualSavedFirst ? 3 : 2,
            accessLost: true,
            lossReason: "role_lost",
          });
        } else {
          const revision = pair === "auto-auto" || (pair === "manual-auto" && last === 0) ? 1 : 2;
          expect(await slot()).toMatchObject({ revision, repositoryRole: "maintain" });
        }
      },
    );
  }
}

it.each(["write", "read"])(
  "repeats an older loss once and saves the new %s role",
  async (permission) => {
    const failures = savedEvents();
    const started = gate();
    const end = gate();
    let count = 0;
    server.handlers[lookup[4]!] = async () => {
      const i = ++count;
      if (i === 1) {
        started.resolve();
        await end.promise;
      }
      return Response.json({
        ...role,
        permission: i === 1 ? "read" : i === 2 ? "admin" : permission,
      });
    };
    const first = load();
    await started.promise;
    expect((await load()).status).toBe(200);
    end.resolve();
    expect((await first).status).toBe(permission === "write" ? 200 : 409);
    expect(count).toBe(3);
    expect(failures).toMatchObject(permission === "read" ? [{ outcome: "access_denied" }] : []);
    expect(await slot()).toMatchObject({
      accessLost: permission === "read",
      revision: permission === "write" ? 1 : 2,
    });
  },
);

it("confirms a denial when a competing success has the same start time", async () => {
  const events = savedEvents();
  const started = new Date();
  observeReads(async (config) => {
    config.text = config.text.replace(
      "statement_timestamp() AS started",
      "timestamptz '" + started.toISOString() + "' AS started",
    );
  });
  let calls = 0;
  server.handlers[lookup[4]!] = async () => {
    if (++calls > 1) return Response.json(role);
    await slots.updateMany({
      data: { verifiedAt: started, listPermissions: 7, permissionsRevision: 1 },
    });
    return Response.json({ ...role, permission: "read" });
  };
  expect((await load()).status).toBe(200);
  expect(calls).toBe(2);
  expect(events).toEqual([]);
  expect((await slot()).accessLost).toBe(false);
});

it("accepts a manual success in the same millisecond during a list but rejects the old revision at entry", async () => {
  await age(1);
  const previous = await slot();
  const events = savedEvents();
  observeReads(async (config) => {
    config.text = config.text.replace(
      "statement_timestamp() AS started",
      "timestamptz '" + previous.verifiedAt!.toISOString() + "' AS started",
    );
  });
  server.handlers[base + "branches"] = async () => {
    expect((await data(await manual())).state.revision).toBe(2);
    return Response.json(lists[1].body);
  };
  expect((await load()).status).toBe(200);
  expect(await slot()).toMatchObject({
    connectionId: previous.connectionId,
    verifiedAt: previous.verifiedAt,
    permissionsRevision: 2,
  });
  expect(events).toEqual([]);
  expect((await load()).status).toBe(409);
});

it("uses the automatic start time and reads local changes after the save", async () => {
  let start: Date | undefined;
  server.handlers[lookup[4]!] = async () => {
    const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    start = row!.now;
    await db.$executeRaw`SELECT pg_sleep(0.02)`;
    return Response.json(role);
  };
  observeReads(async (_, n) => {
    if (n === 2) await db.project.updateMany({ data: { archivedAt: new Date() } });
  });
  expect((await load()).status).toBe(409);
  const saved = await slot();
  expect(saved.verifiedAt!.getTime()).toBeLessThanOrEqual(start!.getTime());
  expect(saved.permissionsRevision).toBe(1);
  expect(paths().filter((p) => p === lookup[0])).toHaveLength(1);
});

it("invalidates the permission snapshot after a G2 success in the same millisecond and refreshes an unchanged mask", async () => {
  await age(1);
  const state = async () => (await data(await api(a))).capabilities.branches;
  expect(await state()).toBe("available");
  await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET revision=revision+1, "verifiedAt"="verifiedAt"`;
  expect(await state()).toBe("unknown");
  expect((await api(a, lists[1], 2)).status).toBe(200);
  expect(paths()).toContain(lookup[4]);
  expect(await state()).toBe("available");
  const checked = await slot();
  expect(checked.permissionsRevision).toBe(2);
  await manual(2);
  const changed = await slot();
  expect(changed.permissionsRevision).toBe(3);
  expect(changed.connectionId).toBe(checked.connectionId);
});

it("treats a recent G2 row without a snapshot as due", async () => {
  await slots.updateMany({ data: { verifiedAt: new Date() } });
  expect((await load()).status).toBe(200);
  expect(paths()).toContain(lookup[4]);
});

it("preserves Organization accounts and rejects a conflicting scope owner type", async () => {
  await slots.updateMany({ data: { accountType: "Organization" } });
  server.handlers[lookup[0]!] = () =>
    install({ account: { ...installation.account, type: "Organization" } });
  const before = await slot();
  expect((await load()).status).toBe(503);
  expect(await slot()).toEqual(before);
  server.handlers[lookup[2]!] = () =>
    Response.json({
      total_count: 1,
      repositories: [{ ...repo, owner: { ...repo.owner, type: "Organization" } }],
    });
  expect((await load()).status).toBe(200);
  expect((await slot()).accountType).toBe("Organization");
});

for (const change of ["sign-out", "transfer"]) {
  it.each(["state", "pilot state", "before data", "after cleanup"])(
    `withholds %s on ${change} immediately before the access statement`,
    async (stage) => {
      await age(1);
      const state = stage.includes("state");
      if (stage === "pilot state") {
        await slots.deleteMany();
        await slots.create({
          data: {
            workspaceId: a.id,
            projectId: a.projectId,
            revision: 1,
            binding: "b".repeat(64),
            name: a.data.name,
            url: a.data.url,
            repositoryId: "44",
            verifiedAt: new Date(),
          },
        });
      }
      const when = state ? 1 : stage === "before data" ? 2 : 3;
      const reads = observeReads(async (_, n) => {
        if (n !== when) return;
        if (change === "sign-out") await db.session.deleteMany();
        else {
          const user = await db.user.create({
            data: { name: "Other", email: "other@example.com" },
          });
          await db.workspace.update({ where: { id: a.id }, data: { ownerId: user.id } });
        }
      });
      const response = state ? await api(a) : await load();
      expect(reads()).toBe(when);
      expect(response.status).toBe(change === "sign-out" ? 401 : 404);
      expect(await response.text()).not.toMatch(/Synthetic|synthetic-branch|capabilities/);
      expect(paths().includes(base + "branches")).toBe(stage === "after cleanup");
    },
  );
}

it("checks session identity, expiry and project format in the state statement", async () => {
  const login = await db.session.findFirstOrThrow({ where: { userId: a.userId } });
  const principal = { authMethod: "session", userId: a.userId, sessionId: login.id } as const;
  const read = (sessionId: string) =>
    readGitHubRepository({ ...principal, sessionId }, a.id, a.projectId);
  await expect(read(randomUUID())).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(readGitHubRepository(principal, a.id, "x")).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await expect(readGitHubRepository(principal, "x", a.projectId)).rejects.toMatchObject({
    code: "WORKSPACE_NOT_FOUND",
  });
  await db.session.updateMany({ data: { expiresAt: new Date(0) } });
  await expect(read(login.id)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it("blocks competing writers only on the authorized rows until the save", async () => {
  const other = await owner();
  const login = await db.session.findFirstOrThrow({
    where: { userId: a.userId },
    select: { id: true },
  });
  const second = await db.session.create({
    data: { userId: a.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60000) },
  });
  const team = await createTeamWorkspace(db, a.userId);
  await db.workspaceMember.create({
    data: { workspaceId: a.id, userId: other.userId, role: "MEMBER" },
  });
  let pending: Promise<Response>;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "ProjectGitHubRepository" IN SHARE MODE`;
    pending = load();
    await vi.waitFor(
      async () => {
        // Refresh the activity snapshot on each poll inside this transaction.
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
        const rows = await tx.$queryRaw<unknown[]>`
          SELECT pid FROM pg_locks JOIN pg_stat_activity USING (pid)
          WHERE NOT granted AND locktype = 'relation' AND mode = 'RowExclusiveLock'
            AND relation = '"ProjectGitHubRepository"'::regclass
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            AND backend_type = 'client backend' AND query LIKE 'UPDATE %"ProjectGitHubRepository" SET %'`;
        expect(rows).toHaveLength(1);
      },
      { timeout: 2000 },
    );
    // A missing predicate would also lock another workspace or member.
    await tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE id=${team}::uuid FOR NO KEY UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT 1 FROM "WorkspaceMember" WHERE "userId"=${other.userId}::uuid OR "workspaceId"=${team}::uuid FOR NO KEY UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT 1 FROM "Session" WHERE "userId"=${other.userId}::uuid OR id=${second.id}::uuid FOR NO KEY UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT 1 FROM "Project" WHERE id=${other.projectId}::uuid FOR NO KEY UPDATE NOWAIT`;
    // Use the weakest conflicting lock. KEY SHARE would allow NO KEY UPDATE.
    // A project lock weakened to SHARE would allow another SHARE.
    const probes = {
      Workspace: () =>
        tx.$queryRaw`SELECT 1 FROM "Workspace" WHERE id=${a.id}::uuid FOR NO KEY UPDATE NOWAIT`,
      WorkspaceMember: () =>
        tx.$queryRaw`SELECT 1 FROM "WorkspaceMember" WHERE "userId"=${a.userId}::uuid AND "workspaceId"=${a.id}::uuid FOR NO KEY UPDATE NOWAIT`,
      Session: () =>
        tx.$queryRaw`SELECT 1 FROM "Session" WHERE id=${login.id}::uuid FOR NO KEY UPDATE NOWAIT`,
      Project: () =>
        tx.$queryRaw`SELECT 1 FROM "Project" WHERE id=${a.projectId}::uuid FOR SHARE NOWAIT`,
    };
    for (const [table, probe] of Object.entries(probes)) {
      await tx.$executeRaw`SAVEPOINT writer`;
      await expect(probe(), table).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { code: "55P03" } } },
      });
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT writer`;
    }
  });
  expect((await pending!).status).toBe(200);
});

it("isolates discovery by verified user from the installation pause", async () => {
  const app = requireApp();
  const path = "/user/installations/22/repositories";
  server.handlers[path] = () => new Response(null, { status: 429 });
  const run = () => discover(app, "synthetic", code);
  expect(await run()).toMatchObject({ status: "failed", reason: "provider" });
  delete server.handlers[path];
  server.calls.mockClear();
  expect(await run()).toMatchObject({ status: "failed", reason: "provider" });
  expect(paths()).not.toContain("/user/installations");
  expect((await load()).status).toBe(200);
  server.handlers[lookup[0]!] = () => new Response(null, { status: 429 });
  expect((await load()).status).toBe(503);
  server.handlers["/user"] = () => Response.json({ ...githubUser, id: 77 });
  expect(await run()).toMatchObject({ status: "choose", githubUserId: 77 });
});

it("checks the installation pause after scope and permits only cleanup", async () => {
  await age(1);
  server.handlers[lookup[2]!] = async () => {
    await db.gitHubPause.create({
      data: {
        key: "11|22",
        count: 1,
        deadline: new Date(Date.now() + 60000),
      },
    });
    return Response.json({ total_count: 1, repositories: [repo] });
  };
  expect((await load()).status).toBe(503);
  expect(paths()).not.toContain(base + "branches");
  expect(paths().at(-1)).toBe("/installation/token");
});

it.each([4, 8])("counts %i parallel limits without a header as one pause", async (size) => {
  const targets = size === 4 ? [a] : [a, await owner()];
  const all = gate();
  let calls = 0;
  server.handlers[lookup[0]!] = async () => {
    if (++calls === size) all.resolve();
    await all.promise;
    return new Response(null, { status: 429 });
  };
  const responses = await Promise.all(
    targets.flatMap((target) => lists.map((list) => api(target, list))),
  );
  for (const response of responses) expect(response.status).toBe(503);
  const where = { key: "11|22" };
  for (const count of [1, 2]) {
    const pause = await db.gitHubPause.findUniqueOrThrow({ where });
    expect(pause.count).toBe(count);
    expect(Math.abs(Number(pause.deadline) - Date.now() - count * 60000)).toBeLessThan(1500);
    if (count === 1) {
      await db.gitHubPause.update({ where, data: { deadline: new Date(Date.now() - 1000) } });
      expect((await load()).status).toBe(503);
    }
  }
});

it.each(["10", ""])(
  "keeps the longer deadline when two limit responses overlap (retry %s)",
  async (retry) => {
    const started = gate(),
      resume = gate();
    let calls = 0;
    server.handlers[lookup[0]!] = async () => {
      const first = ++calls === 1;
      if (first) {
        started.resolve();
        await resume.promise;
      }
      return new Response(null, { status: 429, headers: { "retry-after": first ? retry : "600" } });
    };
    const shorter = load();
    await started.promise;
    expect((await load()).status).toBe(503);
    resume.resolve();
    expect((await shorter).status).toBe(503);
    const pause = await db.gitHubPause.findUniqueOrThrow({ where: { key: "11|22" } });
    expect(Number(pause.deadline) - Date.now()).toBeGreaterThan(590000);
    expect(pause.count).toBe(0);
  },
);

it("ignores secondary resets and doubles repeated fallback delays up to one hour", async () => {
  const key = "11|22";
  const reset = String(Math.floor(Date.now() / 1000) + 1800);
  for (const [retry, seconds, count] of [
    ["5", 5, 0],
    ["", 60, 1],
    ["", 120, 2],
    ["", 240, 3],
    ["", 480, 4],
    ["", 960, 5],
    ["", 1920, 6],
    ["", 3600, 7],
    ["", 3600, 7],
    ["90", 90, 0],
  ] as const) {
    server.handlers[lookup[0]!] = () =>
      Response.json(
        { message: "secondary rate limit" },
        {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "1500",
            "x-ratelimit-reset": reset,
            ...(retry ? { "retry-after": retry } : {}),
          },
        },
      );
    expect((await load()).status).toBe(503);
    const saved = await db.gitHubPause.findUniqueOrThrow({ where: { key } });
    expect(saved.count).toBe(count);
    expect(Math.abs(Number(saved.deadline) - Date.now() - seconds * 1000)).toBeLessThan(1500);
    await db.gitHubPause.update({
      where: { key },
      data: { deadline: new Date(Date.now() - 1000) },
    });
  }
});

it("logs one fixed redacted diagnostic per failed saved operation", async () => {
  await age(1);
  const records = savedEvents();
  const raw = repo.full_name + githubUser.login + issued.token + a.userId;
  const ids = new Set();
  for (const [outcome, status, reply] of [
    ["unexpected_http_status", 502, () => new Response(raw, { status: 502 })],
    ["invalid_response", 200, () => new Response(raw)],
    [
      "request_error",
      undefined,
      () => {
        throw new Error(raw);
      },
    ],
    ["unexpected_http_status", 404, () => new Response(raw, { status: 404 })],
    ["provider_limit", 429, () => new Response(raw, { status: 429 })],
    ["local_pause", undefined, () => Response.json([])],
  ] as const) {
    server.handlers[base + "branches"] = reply;
    expect((await load()).status).toBe(503);
    expect(records).toHaveLength(1);
    const event = records.pop()!;
    expect(event).toEqual({
      event: "github.saved_operation_failed",
      level: "warn",
      msg: "GitHub saved operation failed",
      time: expect.any(String),
      correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      stage: outcome === "local_pause" ? "installation" : "list",
      outcome,
      ...(status ? { httpStatus: status } : {}),
    });
    expect(ids.has(event.correlationId)).toBe(false);
    ids.add(event.correlationId);
    expect(logger.getLogger).toHaveBeenCalledWith({ bindRequest: false });
  }
});

it("isolates each workspace, member, project and slot in one read", async () => {
  const state = async (target: Owner, code: string) => {
    const response = await api(target);
    expect((await response.json()).error.code).toBe(code);
  };
  const team = await createTeamWorkspace(db, a.userId);
  const teamProject = await db.project.create({
    data: { workspaceId: team, name: "Team", creationKey: randomUUID() },
  });
  expect(await data(await api({ ...a, id: team, projectId: teamProject.id }))).toMatchObject({
    status: "disconnected",
    canVerify: false,
  });
  await state({ ...a, id: team }, "NOT_FOUND");
  await state({ ...a, id: randomUUID() }, "WORKSPACE_NOT_FOUND");
  await state({ ...a, projectId: teamProject.id }, "NOT_FOUND");
  await state({ ...a, projectId: randomUUID() }, "NOT_FOUND");
  const empty = await db.project.create({
    data: { workspaceId: a.id, name: "Empty", creationKey: randomUUID() },
  });
  expect(await data(await api({ ...a, projectId: empty.id }))).toMatchObject({
    status: "disconnected",
  });
  await db.workspaceMember.updateMany({ where: { workspaceId: a.id }, data: { role: "ADMIN" } });
  const session = await db.session.findFirstOrThrow({ where: { userId: a.userId } });
  await expect(
    readGitHubRepository(
      { authMethod: "session", userId: a.userId, sessionId: session.id },
      a.id,
      a.projectId,
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const other = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
  await db.workspaceMember.create({ data: { workspaceId: a.id, userId: other.id, role: "OWNER" } });
  const second = await db.session.create({
    data: { userId: other.id, token: randomUUID(), expiresAt: new Date(Date.now() + 60000) },
  });
  await expect(
    readGitHubRepository(
      { authMethod: "session", userId: other.id, sessionId: second.id },
      a.id,
      a.projectId,
    ),
  ).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
  await db.workspaceMember.deleteMany({ where: { workspaceId: a.id, userId: a.userId } });
  const login = await db.session.findFirstOrThrow({ where: { userId: a.userId } });
  await expect(
    readGitHubRepository(
      { authMethod: "session", userId: a.userId, sessionId: login.id },
      a.id,
      a.projectId,
    ),
  ).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
});

it("refuses a backward revision during a successful read", async () => {
  await age(1);
  await slots.updateMany({ data: { revision: 3, permissionsRevision: 3 } });
  server.handlers[base + "branches"] = async () => {
    const earlier = new Date(Date.now() - 2000);
    await slots.updateMany({
      data: { revision: 2, verifiedAt: earlier, permissionsRevision: 2 },
    });
    return Response.json(lists[1].body);
  };
  expect((await api(a, lists[1], 3)).status).toBe(409);
});

it("requires both the mask and its matching revision", async () => {
  await age(1);
  await slots.updateMany({ data: { listPermissions: null } });
  expect((await data(await api(a))).capabilities.branches).toBe("unknown");
  expect((await load()).status).toBe(200);
  expect(paths()).toContain(lookup[4]);
});

it("rejects terminal access before a state query or disconnect lock", async () => {
  const terminal = {
    authMethod: "token",
    userId: a.userId,
    workspaceId: a.id,
    projectId: a.projectId,
    purpose: "TIMER",
    control: false,
  } as const;
  const reads = observeReads(async () => {});
  await expect(readGitHubRepository(terminal, a.id, a.projectId)).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
  });
  expect(reads()).toBe(0);
  await expect(
    changeGitHubRepository(terminal, "invalid", a.projectId, { action: "disconnect", revision: 1 }),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it("checks project format and session expiry before a locked disconnect", async () => {
  const { id: sessionId } = await db.session.findFirstOrThrow();
  const principal = { authMethod: "session", userId: a.userId, sessionId } as const;
  const disconnect = (project: string) =>
    changeGitHubRepository(principal, a.id, project, { action: "disconnect", revision: 2 });
  const other = await owner();
  await expect(disconnect(other.projectId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(disconnect("invalid")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await db.session.updateMany({ data: { expiresAt: new Date(0) } });
  await expect(disconnect(a.projectId)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
});

it("checks session ownership under the save lock", async () => {
  const other = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
  const before = await slot();
  server.handlers[lookup[4]!] = async () => {
    await db.session.updateMany({ data: { userId: other.id } });
    return Response.json(role);
  };
  expect((await load()).status).toBe(401);
  expect(await slot()).toEqual(before);
});

it("returns a temporary failure when a second older loss still races a new success", async () => {
  const events = savedEvents();
  let checks = 0;
  server.handlers[lookup[4]!] = async () => {
    const checkedAt = new Date(Date.now() + 1000 * ++checks);
    await slots.updateMany({
      data: { listPermissions: 7, verifiedAt: checkedAt, permissionsRevision: 1 },
    });
    return Response.json({ ...role, permission: "read" });
  };
  expect((await load()).status).toBe(503);
  expect(checks).toBe(2);
  expect(events).toMatchObject([{ outcome: "check_race" }]);
  expect((await slot()).accessLost).toBe(false);
});

it("uses the visibility at confirmation after a competing success and loss", async () => {
  let denied = false;
  server.handlers[lookup[4]!] = async () => {
    if (denied) return Response.json(role);
    await slots.updateMany({
      data: { verifiedAt: new Date(Date.now() + 1000), listPermissions: 7, permissionsRevision: 1 },
    });
    denied = true;
    return Response.json({ ...role, permission: "read" });
  };
  observeReads(async () => {
    if (denied)
      await slots.updateMany({
        data: {
          visibility: "public",
          accessLost: true,
          url: null,
          lossReason: "visibility_changed",
          revision: 2,
        },
      });
  });
  expect((await data(await manual())).state).toMatchObject({
    status: "access_lost",
    lossReason: "visibility_changed",
    revision: 3,
  });
  expect(await slot()).toMatchObject({ visibility: "private", accessLost: true });
});

function savedEvents() {
  const events: Record<string, unknown>[] = [];
  vi.spyOn(logger, "getLogger").mockReturnValue(
    logger.createLogger({
      write(line) {
        const row = JSON.parse(line);
        if (row.event === "github.saved_operation_failed") events.push(row);
      },
    }),
  );
  return events;
}

it("keeps the failed role lookup after a denial and sign-out", async () => {
  await age(1);
  const events = savedEvents();
  server.handlers[base + "branches"] = () => new Response(null, { status: 404 });
  server.handlers[lookup[4]!] = async () => {
    await db.session.deleteMany();
    return new Response(null, { status: 502 });
  };
  expect((await load()).status).toBe(401);
  expect((await slot()).accessLost).toBe(false);
  expect(events).toMatchObject([
    { stage: "collaborator", outcome: "unexpected_http_status", httpStatus: 502 },
  ]);
});

it("attributes a missing permission after a data denial to the installation", async () => {
  await age(1);
  const events = savedEvents();
  server.handlers[base + "branches"] = () => {
    server.handlers[lookup[0]!] = () => install({ permissions: { metadata: "read" } });
    return new Response(null, { status: 403 });
  };
  expect((await load()).status).toBe(409);
  expect(events).toMatchObject([
    { stage: "installation", outcome: "permission_missing", httpStatus: 200 },
  ]);
});

it("does not retry a list when the grant returns before expiry", async () => {
  await age(1);
  server.handlers[lookup[0]!] = () => {
    server.handlers[lookup[0]!] = () => install();
    return install({ permissions: { metadata: "read" } });
  };
  expect((await load()).status).toBe(503);
  expect(paths()).toEqual([lookup[0], ...lookup, "/installation/token"]);
  expect(await slot()).toMatchObject({ listPermissions: 7, revision: 1, accessLost: false });
  expect(await data(await load())).toMatchObject(lists[1].expected);
});

it("does not repeat a denied data request if access expires during the denial", async () => {
  await age(1);
  server.handlers[base + "branches"] = async () => {
    await age(601);
    return new Response(null, { status: 404 });
  };
  expect((await load()).status).toBe(503);
  expect(paths().filter((path) => path === base + "branches")).toHaveLength(1);
  expect(paths().filter((path) => path === lookup[4])).toHaveLength(1);
});

it.each([200, 429])("discards an expired permission failure before a final %i", async (status) => {
  await age(1);
  const events = savedEvents();
  server.handlers[lookup[0]!] = async () => {
    await age(601);
    server.handlers[lookup[0]!] = () =>
      status === 200 ? install() : new Response(null, { status });
    return install({ permissions: { metadata: "read" } });
  };
  expect((await load()).status).toBe(status === 200 ? 200 : 503);
  expect(events).toMatchObject(
    status === 200 ? [] : [{ stage: "installation", outcome: "provider_limit", httpStatus: 429 }],
  );
});

it("shares one confirmation across expiry and a data denial", async () => {
  let checks = 0,
    requests = 0;
  server.handlers[lookup[4]!] = async () => {
    checks++;
    if (checks === 1 || checks === 4) {
      await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET revision=revision+1,"listPermissions"=7,"permissionsRevision"=revision+1,"verifiedAt"=statement_timestamp()`;
      return Response.json({ ...role, permission: "read" });
    }
    return Response.json(role);
  };
  server.handlers[base + "branches"] = async () => {
    if (++requests === 2) return new Response(null, { status: 403 });
    await age(601);
    return Response.json(lists[1].body);
  };
  expect((await load()).status).toBe(503);
  expect(requests).toBe(2);
  expect(checks).toBe(4);
  expect((await slot()).accessLost).toBe(false);
});

it("retains both fallback counts across sign-in window cleanup", async () => {
  const signIn = () =>
    authRequest("/sign-in/email", { body: { email: "unknown@example.com", password: PASSWORD } });
  expect((await signIn()).status).toBe(401);
  server.handlers["/user/installations"] = server.handlers[lookup[0]!] = () =>
    new Response(null, { status: 429 });
  async function both() {
    expect((await load()).status).toBe(503);
    expect(await discover(requireApp(), "synthetic", code)).toMatchObject({
      status: "failed",
      reason: "provider",
    });
  }
  await both();
  const old = BigInt(Date.now() - 125000);
  await db.gitHubPause.updateMany({ data: { deadline: new Date(Number(old)) } });
  await db.rateLimit.updateMany({ data: { lastRequest: old } });
  await db.rateLimit.create({
    data: { id: randomUUID(), key: "expired", count: 1, lastRequest: old },
  });
  expect((await signIn()).status).toBe(401);
  expect(await db.rateLimit.findUnique({ where: { key: "expired" } })).toBeNull();
  await both();
  const pauses = await db.gitHubPause.findMany({ orderBy: { key: "asc" } });
  expect(pauses.map((p) => p.key)).toEqual(["11|22", "55"]);
  for (const pause of pauses) {
    expect(pause.count).toBe(2);
    expect(Math.abs(Number(pause.deadline) - Date.now() - 120000)).toBeLessThan(2000);
  }
});

it("restricts pause values and removes at most 100 old keys per limit", async () => {
  const pauses = db.gitHubPause;
  const row = { key: "11|22", deadline: new Date(0), count: 7 };
  for (const invalid of [
    { count: -1 },
    { count: 8 },
    { count: 2147483647 },
    { deadline: new Date(-1) },
    { deadline: new Date(Date.now() + 7200000) },
    { key: "name" },
    { key: "0|1" },
    { key: "9007199254740992" },
  ])
    await expect(pauses.create({ data: { ...row, ...invalid } })).rejects.toThrow();
  await pauses.create({ data: row });
  await pauses.createMany({
    data: Array.from({ length: 101 }, (_, i) => ({ ...row, key: String(i + 1) })),
  });
  server.handlers[lookup[0]!] = () => new Response(null, { status: 429 });
  expect((await load()).status).toBe(503);
  expect(await pauses.count()).toBe(2);
  expect((await pauses.findUniqueOrThrow({ where: { key: row.key } })).count).toBe(1);
});

it("discards a missing snapshot grant when the list lookup succeeds", async () => {
  const events = savedEvents();
  server.handlers[lookup[0]!] = () => {
    server.handlers[lookup[0]!] = () => install();
    return install({ permissions: { metadata: "read" } });
  };
  expect((await load()).status).toBe(200);
  expect(events).toEqual([]);
});

it("keeps all four lists independent of missing snapshot permissions", async () => {
  await age(1);
  await slots.updateMany({ data: { listPermissions: 0 } });
  const before = await slot();
  const events = savedEvents();
  for (const list of lists) {
    expect(await data(await api(a, list))).toMatchObject(list.expected);
    server.handlers[base + list.path] = () => new Response(null, { status: 500 });
    expect((await api(a, list)).status).toBe(503);
  }
  expect(paths()).not.toContain(lookup[3]);
  expect(await slot()).toEqual(before);
  expect(events).toMatchObject(
    lists.map(() => ({ stage: "list", outcome: "unexpected_http_status", httpStatus: 500 })),
  );
});

it("blocks only the pages with an optional query for a pause that starts during the list", async () => {
  await age(1);
  for (const list of lists) {
    server.handlers[base + list.path] = async () => {
      await db.gitHubPause.create({
        data: { key: "11|22", deadline: new Date(Date.now() + 60000), count: 1 },
      });
      return Response.json(list.body);
    };
    expect((await api(a, list)).status).toBe(["pulls", "branches"].includes(list.path) ? 503 : 200);
    await db.gitHubPause.deleteMany();
  }
});

it("reads Personal opinions for the full page with the same token and one query", async () => {
  await age(1);
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...lists[0].body[0], number: i + 1 }));
  server.handlers[base + "pulls"] = () => Response.json(rows);
  const repository = Object.fromEntries(
    rows.map(({ number }, i) => [
      "pr" + i,
      {
        number,
        reviewDecision: "APPROVED",
        latestOpinionatedReviews: { totalCount: 0, nodes: [] },
      },
    ]),
  );
  server.handlers["/graphql"] = () =>
    Response.json({ data: { repository: { databaseId: 44, ...repository } } });
  const result = await data(await api(a, lists[0]));
  expect(result.reviews).toBe("available");
  expect(result.items[19].review.decision).toBe("APPROVED");
  expect(paths()).toEqual([
    ...lookup.slice(0, 3),
    base + "pulls",
    "/graphql",
    "/installation/token",
  ]);
  const { variables } = JSON.parse(String(server.calls.mock.calls[4]![1].body));
  expect(variables).toMatchObject({ use19: true, n19: 20 });
});
