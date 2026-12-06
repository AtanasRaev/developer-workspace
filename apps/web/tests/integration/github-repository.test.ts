import { randomUUID } from "node:crypto";
import { ErrorResponse } from "@devws/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as getPullRequests } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/pull-requests/route";
import * as github from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { POST as issueTerminalToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import {
  configureGitHubPilot,
  installation,
  mockGitHub,
  repository,
  repositoryUrl,
  token,
} from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const headers = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(async () => {
  await resetTestDatabase(db);
  vi.stubEnv("GITHUB_PILOT_BINDING", "");
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

async function owner(email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const workspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const project = await createProject(workspace.id);
  return { cookie, userId, id: workspace.id, projectId: project.id };
}

function createProject(workspaceId: string) {
  return db.project.create({
    data: { workspaceId, name: "Synthetic GitHub project", creationKey: randomUUID() },
  });
}

type Target = Awaited<ReturnType<typeof owner>>;
function post(target: Target, action: string, revision: number, extra = {}, extraHeaders = {}) {
  const { id, projectId, cookie } = target;
  return apiRequest(github.POST, `/workspaces/${id}/projects/${projectId}/github-repository`, {
    method: "POST",
    body: JSON.stringify({ action, revision, ...extra }),
    headers: { ...headers, ...extraHeaders },
    cookie: cookie || undefined,
    params: { id, projectId },
  });
}
function get(target: Target) {
  const { id, projectId, cookie } = target;
  return apiRequest(github.GET, `/workspaces/${id}/projects/${projectId}/github-repository`, {
    cookie,
    params: { id, projectId },
  });
}
function list(target: Target, query = "revision=1", extraHeaders = {}) {
  const { id, projectId, cookie } = target;
  return apiRequest(
    getPullRequests,
    `/workspaces/${id}/projects/${projectId}/github-repository/pull-requests?${query}`,
    { cookie: cookie || undefined, headers: extraHeaders, params: { id, projectId } },
  );
}
function archive(target: Target) {
  const { id, projectId, cookie } = target;
  return apiRequest(patchProject, `/workspaces/${id}/projects/${projectId}`, {
    method: "PATCH",
    body: JSON.stringify({ revision: 0, archive: true }),
    headers,
    cookie,
    params: { id, projectId },
  });
}
async function data(response: Response, status = 200) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data;
}
async function listError(response: Response, status: number, code: string, detail?: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  const { error } = ErrorResponse.parse(body);
  expect(error.code).toBe(code);
  expect(body).not.toHaveProperty("data");
  if (detail) expect(error.details).toContainEqual({ path: [], code: detail });
  expect(JSON.stringify(body)).not.toContain(token);
}
async function preview(target: Target, revision = 0) {
  return (await data(await post(target, "preview", revision))).preview;
}
async function connect(target: Target, revision = 0) {
  const { confirmation } = await preview(target, revision);
  return data(await post(target, "connect", revision, { confirmation }));
}

const pull = {
  number: 31,
  title: "Synthetic draft pull request",
  state: "open",
  draft: true,
  base: { repo: { id: 44 } },
  html_url: `${repositoryUrl}/pull/31`,
  body: token,
};

function mockPullRequests(response: (url: URL) => Response | Promise<Response>) {
  const permissions = { metadata: "read", pull_requests: "read" };
  const metadataFetch = mockGitHub({
    installation: () => Response.json({ ...installation, permissions }),
    issue: () =>
      Response.json(
        { token, expires_at: new Date(Date.now() + 3600000).toISOString(), permissions },
        { status: 201 },
      ),
  });
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/repos/TestOwner/TestRepo/pulls") {
      expect(parsed.origin).toBe("https://api.github.com");
      expect(init?.redirect).toBe("error");
      expect(parsed.searchParams.get("per_page")).toBe("20");
      expect(parsed.searchParams.get("state")).toBe("open");
      return response(parsed);
    }
    return metadataFetch(url, init);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("rejects unauthorized or stale pull-request listings before GitHub", async () => {
  const target = await owner();
  const other = await owner("second@example.com");
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const issued = await apiRequest(
    issueTerminalToken,
    `/workspaces/${target.id}/projects/${target.projectId}/terminal-tokens`,
    { method: "POST", headers, cookie: target.cookie, params: target, body: "{}" },
  );
  const { token: terminalToken } = await data(issued, 201);
  const bearer = { authorization: `Bearer ${terminalToken}` };
  const fetch = mockGitHub();
  await listError(await list({ ...target, cookie: "" }), 401, "UNAUTHENTICATED");
  await listError(
    await list({ ...target, cookie: "" }, "revision=1", bearer),
    401,
    "UNAUTHENTICATED",
  );
  await listError(
    await list(target, "revision=1", bearer),
    400,
    "VALIDATION_ERROR",
    "mixed_credentials",
  );
  await listError(await list({ ...target, cookie: other.cookie }), 404, "WORKSPACE_NOT_FOUND");
  await listError(await list({ ...target, projectId: other.projectId }), 404, "NOT_FOUND");
  for (const query of [
    "page=1",
    "revision=1&page=0",
    "revision=1&page=51",
    "revision=1&page=1&page=2",
  ]) {
    await listError(await list(target, query), 400, "VALIDATION_ERROR");
  }
  await listError(await list(target, "revision=0"), 409, "CONFLICT", "github_revision");
  await listError(await list(other, "revision=0"), 409, "CONFLICT", "github_connection_changed");
  configureGitHubPilot(target.id, { installationId: 55 });
  await listError(await list(target), 409, "CONFLICT", "github_binding_unavailable");
  configureGitHubPilot(target.id);
  expect((await archive(target)).status).toBe(200);
  await listError(await list(target), 409, "CONFLICT", "github_archived");
  expect(fetch).not.toHaveBeenCalled();
});

it("returns bounded pages, preserves the saved connection and manual PR link on errors", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const scope = { projectId: target.projectId, workspaceId: target.id };
  const saved = await db.projectGitHubRepository.findUniqueOrThrow({
    where: { workspaceId_projectId: scope },
  });
  const task = await db.task.create({
    data: { ...scope, title: "Synthetic task", type: "FEATURE", creationKey: randomUUID() },
  });
  const manual = await db.taskPullRequestLink.create({
    data: {
      ...scope,
      taskId: task.id,
      url: pull.html_url,
      label: "Manual reference",
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
    },
  });
  const pageItems = Array.from({ length: 20 }, (_, index) => {
    const number = pull.number - index;
    return { ...pull, number, html_url: `${repositoryUrl}/pull/${number}` };
  });
  mockPullRequests((url) => {
    if (url.searchParams.get("page") === "1") {
      url.searchParams.set("page", "2");
      return Response.json(pageItems, { headers: { link: `<${url.href}>; rel="next"` } });
    }
    expect(url.searchParams.get("page")).toBe("2");
    return Response.json([]);
  });
  expect(await data(await list(target))).toEqual({
    items: pageItems.map(({ number, title, draft, html_url }) => ({
      number,
      title,
      draft,
      url: html_url,
    })),
    hasNext: true,
  });
  expect(await data(await list(target, "revision=1&page=2"))).toEqual({
    items: [],
    hasNext: false,
  });

  mockGitHub();
  await listError(await list(target), 409, "CONFLICT", "github_pr_permission");
  mockGitHub({ installation: () => new Response(token, { status: 404 }) });
  await listError(await list(target), 409, "CONFLICT", "github_pr_access_lost");
  mockPullRequests(() => new Response(token, { status: 503 }));
  await listError(await list(target), 503, "SERVICE_UNAVAILABLE");
  expect(
    await db.projectGitHubRepository.findUnique({ where: { workspaceId_projectId: scope } }),
  ).toEqual(saved);
  expect(await db.taskPullRequestLink.findUnique({ where: { id: manual.id } })).toEqual(manual);
});

it("authorizes the browser owner and exact workspace/project before GitHub or slot writes", async () => {
  const primary = await owner();
  const secondary = await owner("second@example.com");
  const fetch = mockGitHub();
  expect(await data(await get(primary))).toMatchObject({
    status: "disconnected",
    canVerify: false,
  });
  expect((await post(primary, "preview", 0)).status).toBe(409);
  configureGitHubPilot(primary.id);
  expect((await post(primary, "preview", 0, {}, { origin: "https://other.example" })).status).toBe(
    403,
  );
  expect((await post(primary, "preview", 0, {}, { authorization: `Bearer ${token}` })).status).toBe(
    400,
  );
  expect(
    (await post({ ...primary, cookie: "" }, "preview", 0, {}, { authorization: `Bearer ${token}` }))
      .status,
  ).toBe(401);
  const noCookie = await apiRequest(github.GET, "/github-repository", {
    headers: { authorization: `Bearer ${token}` },
    params: primary,
  });
  expect(noCookie.status).toBe(401);
  expect((await get({ ...primary, cookie: secondary.cookie })).status).toBe(404);
  expect((await post({ ...primary, cookie: secondary.cookie }, "disconnect", 0)).status).toBe(404);
  expect((await post({ ...primary, projectId: secondary.projectId }, "preview", 0)).status).toBe(
    404,
  );
  expect((await post(secondary, "preview", 0)).status).toBe(409);
  expect((await post(primary, "preview", 0, { repositoryId: 888 })).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  expect(await db.projectGitHubRepository.count()).toBe(0);
});

it("requires a project-bound preview, verifies each change and preserves manual links", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  const second = { ...target, projectId: (await createProject(target.id)).id };
  const manual = await db.projectRepositoryLink.create({
    data: {
      workspaceId: target.id,
      projectId: target.projectId,
      url: repositoryUrl,
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
    },
  });
  const fetch = mockGitHub();
  const { confirmation, name } = await preview(target);
  expect(name).toBe("TestOwner/TestRepo");
  expect(await db.projectGitHubRepository.count()).toBe(0);
  expect((await post(second, "connect", 0, { confirmation })).status).toBe(409);
  expect(await data(await post(target, "connect", 0, { confirmation }))).toMatchObject({
    state: { status: "verified", url: repositoryUrl, revision: 1 },
  });
  expect((await post(target, "connect", 0, { confirmation })).status).toBe(409);
  const other = await preview(second);
  expect((await post(second, "connect", 0, { confirmation: other.confirmation })).status).toBe(409);
  const calls = fetch.mock.calls.length;
  expect(await data(await get(target))).toMatchObject({ revision: 1, url: repositoryUrl });
  expect(fetch).toHaveBeenCalledTimes(calls);

  mockGitHub({
    repositories: () =>
      Response.json({
        total_count: 1,
        repositories: [repository("TestOwner/Renamed")],
      }),
  });
  expect(await data(await post(target, "check", 1))).toMatchObject({
    state: { status: "verified", url: "https://github.com/TestOwner/Renamed", revision: 2 },
  });
  configureGitHubPilot(target.id, { installationId: 55 });
  expect(await data(await get(target))).toMatchObject({ status: "binding_changed", url: null });
  expect((await post(target, "check", 2)).status).toBe(409);

  expect((await archive(target)).status).toBe(200);
  const offline = mockGitHub({
    installation: () => {
      throw new Error("offline");
    },
  });
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "");
  expect((await post(target, "check", 2)).status).toBe(409);
  expect(await data(await post(target, "disconnect", 2))).toMatchObject({
    state: { status: "disconnected", url: null, name: null, revision: 3 },
  });
  expect(offline).not.toHaveBeenCalled();
  expect(await db.projectRepositoryLink.findUnique({ where: { id: manual.id } })).toEqual(manual);
});

it("distinguishes confirmed loss from temporary failure and redacts provider errors", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const before = await data(await get(target));
  const logs = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  mockGitHub({
    repositories: () => {
      throw new Error(token);
    },
  });
  const failed = await post(target, "check", 1);
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain(token);
  const output = logs.mock.calls.map(([line]) => String(line)).join("");
  logs.mockRestore();
  expect(output).toContain('"event":"api.request"');
  expect(output).not.toContain(token);
  expect(output).not.toContain("api.unhandled_error");
  expect(await data(await get(target))).toEqual(before);

  mockGitHub({ installation: () => new Response(token, { status: 404 }) });
  const lost = await data(await post(target, "check", 1));
  expect(lost.state).toMatchObject({
    status: "access_lost",
    url: null,
    revision: 2,
    verifiedAt: before.verifiedAt,
  });
  expect(JSON.stringify(lost)).not.toContain(token);

  mockGitHub();
  expect(await data(await post(target, "check", 2))).toMatchObject({
    state: { status: "verified", url: repositoryUrl, revision: 3 },
  });
});

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

it.each(["disconnect", "archive", "ownership loss"] as const)(
  "discards a pull-request page in flight at %s",
  async (change) => {
    const target = await owner();
    configureGitHubPilot(target.id);
    mockGitHub();
    await connect(target);
    const entered = gate();
    const resume = gate();
    mockPullRequests(async () => {
      entered.open();
      await resume.wait;
      return Response.json([pull]);
    });

    const pending = list(target);
    try {
      await Promise.race([
        entered.wait,
        pending.then((response) => {
          throw new Error(
            `The listing finished before its provider response was released (HTTP ${response.status}).`,
          );
        }),
      ]);
      if (change === "disconnect") expect((await post(target, "disconnect", 1)).status).toBe(200);
      if (change === "archive") expect((await archive(target)).status).toBe(200);
      if (change === "ownership loss") {
        await db.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: target.id, userId: target.userId } },
        });
      }
    } finally {
      resume.open();
    }
    await listError(
      await pending,
      change === "ownership loss" ? 404 : 409,
      change === "ownership loss" ? "WORKSPACE_NOT_FOUND" : "CONFLICT",
    );
  },
);

it.each(["disconnect", "archive", "ownership loss"] as const)(
  "rejects a connect result already in flight at %s",
  async (change) => {
    const target = await owner();
    configureGitHubPilot(target.id);
    mockGitHub();
    const { confirmation } = await preview(target);
    const entered = gate();
    const resume = gate();
    mockGitHub({
      repositories: async () => {
        entered.open();
        await resume.wait;
        return Response.json({ total_count: 1, repositories: [repository()] });
      },
    });

    const pending = post(target, "connect", 0, { confirmation });
    try {
      await entered.wait;
      if (change === "disconnect") expect((await post(target, "disconnect", 0)).status).toBe(200);
      if (change === "archive") expect((await archive(target)).status).toBe(200);
      if (change === "ownership loss") {
        await db.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: target.id, userId: target.userId } },
        });
      }
    } finally {
      resume.open();
    }
    expect((await pending).status).toBe(change === "ownership loss" ? 404 : 409);
    expect(await db.projectGitHubRepository.count({ where: { repositoryId: "44" } })).toBe(0);
  },
);

it("serializes concurrent connects across two projects with a database uniqueness constraint", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  const alternate = { ...target, projectId: (await createProject(target.id)).id };
  mockGitHub();
  const [first, second] = await Promise.all([preview(target), preview(alternate)]);
  const results = await Promise.all([
    post(target, "connect", 0, { confirmation: first.confirmation }),
    post(alternate, "connect", 0, { confirmation: second.confirmation }),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  expect(await db.projectGitHubRepository.count({ where: { repositoryId: "44" } })).toBe(1);
});

it("discards a late access check after disconnect and reconnect", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);

  const entered = gate();
  const resume = gate();
  mockGitHub({
    repositories: async () => {
      entered.open();
      await resume.wait;
      return Response.json({
        total_count: 1,
        repositories: [repository("TestOwner/OldResult")],
      });
    },
  });
  const pending = post(target, "check", 1);
  try {
    await entered.wait;
    expect((await post(target, "disconnect", 1)).status).toBe(200);
    mockGitHub({
      repositories: () =>
        Response.json({
          total_count: 1,
          repositories: [repository("TestOwner/NewResult")],
        }),
    });
    await connect(target, 2);
  } finally {
    resume.open();
  }
  expect((await pending).status).toBe(409);
  expect(await data(await get(target))).toMatchObject({
    status: "verified",
    url: "https://github.com/TestOwner/NewResult",
    revision: 3,
  });
});
