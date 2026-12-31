import { createHash, randomUUID } from "node:crypto";
import { ErrorResponse } from "@devws/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as getBranches } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/branches/route";
import { GET as getCommits } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/commits/route";
import { GET as getIssues } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/issues/route";
import { GET as getPullRequests } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/pull-requests/route";
import * as github from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { POST as saveManualPullRequestLink } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/route";
import { POST as savePullRequestLink } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/from-github/route";
import { DELETE as removePullRequestLink } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/[linkId]/route";
import { POST as issueTerminalToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { getDb } from "@/lib/db";
import { readOnboardingSteps } from "@/modules/onboarding";
import { savedConnection } from "../fixtures/github-connection";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { emptyWork, issuePage, issueRows } from "../setup/github-issues";
import {
  branchInstallationPermissions,
  branchTokenPermissions,
  configureGitHubPilot,
  installation,
  issueInstallationPermissions,
  issueTokenPermissions,
  mockGitHub,
  repository,
  repositoryUrl,
  token,
} from "../setup/github-pilot";
import { completed } from "../setup/github-team-items";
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
function listBranches(target: Target, query = "revision=1", extraHeaders = {}) {
  const { id, projectId, cookie } = target;
  return apiRequest(
    getBranches,
    `/workspaces/${id}/projects/${projectId}/github-repository/branches?${query}`,
    { cookie: cookie || undefined, headers: extraHeaders, params: { id, projectId } },
  );
}
function listCommits(target: Target, query = "revision=1", extraHeaders = {}) {
  const { id, projectId, cookie } = target;
  return apiRequest(
    getCommits,
    `/workspaces/${id}/projects/${projectId}/github-repository/commits?${query}`,
    { cookie: cookie || undefined, headers: extraHeaders, params: { id, projectId } },
  );
}
function listIssues(target: Target, query = "revision=1", extraHeaders = {}) {
  const { id, projectId, cookie } = target;
  return apiRequest(
    getIssues,
    `/workspaces/${id}/projects/${projectId}/github-repository/issues?${query}`,
    { cookie: cookie || undefined, headers: extraHeaders, params: { id, projectId } },
  );
}

function mockBranches(branches: NonNullable<Parameters<typeof mockGitHub>[0]>["branches"]) {
  return mockGitHub({
    installation: () =>
      Response.json({ ...installation, permissions: branchInstallationPermissions }),
    issue: () =>
      Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          permissions: branchTokenPermissions,
        },
        { status: 201 },
      ),
    branches,
  });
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

function mockPullRequests(
  response: (url: URL) => Response | Promise<Response>,
  selection?: () => Response | Promise<Response>,
  state = "open",
) {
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
      expect(parsed.searchParams.get("state")).toBe(state);
      return response(parsed);
    }
    if (parsed.pathname === "/repos/TestOwner/TestRepo/pulls/31" && selection) {
      expect(parsed.origin).toBe("https://api.github.com");
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe("GET");
      return selection();
    }
    return metadataFetch(url, init);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("counts a GitHub App connection only while its binding matches, and counts manual links", async () => {
  const target = await owner();
  const principal = {
    authMethod: "session",
    userId: target.userId,
    sessionId: randomUUID(),
  } as const;
  const step = async () =>
    (await readOnboardingSteps(principal, target.id)).find(({ id }) => id === "github");
  configureGitHubPilot(target.id);
  const fetch = mockGitHub();
  await connect(target);
  fetch.mockClear();
  expect(await step()).toMatchObject({ done: true });

  configureGitHubPilot(target.id, { installationId: 55 });
  expect(await data(await get(target))).toMatchObject({ status: "binding_changed" });
  expect(await step()).toMatchObject({ done: false });

  const manualProject = await createProject(target.id);
  const link = await db.projectRepositoryLink.create({
    data: {
      workspaceId: target.id,
      projectId: manualProject.id,
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
      url: "https://github.com/example/project",
    },
  });
  expect(await step()).toMatchObject({
    done: true,
    href: `/app/workspaces/${target.id}/projects/${manualProject.id}/settings#repository-links`,
  });
  await db.projectRepositoryLink.update({
    where: { id: link.id },
    data: { removedAt: new Date(), url: null },
  });
  expect(await step()).toMatchObject({ done: false });
  expect(fetch).not.toHaveBeenCalled();
});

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
    "revision=1&state=merged",
    "revision=1&state=closed&state=closed",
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

it.each(["open", "closed", "all"])(
  "pages the pilot with state %s and no review query",
  async (state) => {
    const target = await owner();
    configureGitHubPilot(target.id);
    mockGitHub();
    await connect(target);
    const closedAt = "2026-01-02T03:04:05Z";
    const closed = { ...pull, state: "closed", closed_at: closedAt, draft: false, user: null };
    const merged = { ...closed, number: 29, merged_at: closedAt };
    const open = {
      ...pull,
      number: 30,
      user: { login: "check[bot]", type: "Bot", name: "hidden" },
      labels: Array.from({ length: 15 }, (_, i) => ({
        name: "  a\n\u202e" + i,
        color: i ? "12345z" : "aB1234",
      })),
      requested_reviewers: Array.from({ length: 15 }, (_, i) => ({
        type: "User",
        login: "reviewer-" + i,
      })),
    };
    const rows =
      state === "open" ? [open] : state === "closed" ? [closed, merged] : [closed, open, merged];
    for (const next of [state, state === "open" ? "closed" : "open", null]) {
      const fetch = mockPullRequests(
        (url) => {
          expect(url.searchParams.get("page")).toBe("2");
          url.searchParams.set("page", "3");
          if (next) url.searchParams.set("state", next);
          else url.searchParams.delete("state");
          return Response.json(rows, { headers: { link: "<" + url.href + '>; rel="next"' } });
        },
        undefined,
        state,
      );
      const page = await data(await list(target, "revision=1&page=2&state=" + state));
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(page.reviews).toBe("unavailable");
      expect(page.hasNext).toBe((next ?? "open") === state);
      expect(page.items.map((row: typeof pull) => row.number)).toEqual(
        rows.map((row) => row.number),
      );
      if (state !== "open") {
        expect(page.items[0]).toMatchObject({
          state: "closed",
          author: null,
          closedAt,
          mergedAt: null,
        });
        expect(page.items.at(-1)).toMatchObject({ state: "merged", mergedAt: closedAt, closedAt });
      }
      if (state !== "closed") {
        const item = page.items.find((row: typeof pull) => row.number === 30);
        expect(item).toMatchObject({
          state: "open",
          draft: true,
          labelCount: 15,
          reviewerCount: 15,
        });
        expect(item.author).toEqual({ login: "check[bot]", type: "bot" });
        expect(item.labels).toHaveLength(10);
        expect(item.labels.slice(0, 2)).toEqual([
          { name: "a��0", color: "aB1234" },
          { name: "a��1", color: null },
        ]);
        expect(item.reviewers).toHaveLength(10);
      }
    }
  },
);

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
      url: pull.html_url.toLowerCase(),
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
    reviews: "unavailable",
    items: pageItems.map(({ number, title, draft, html_url }) => ({
      number,
      title,
      draft,
      state: "open",
      author: null,
      mergedAt: null,
      closedAt: null,
      headSha: null,
      createdAt: null,
      updatedAt: null,
      headBranch: null,
      baseBranch: null,
      isFork: null,
      linkedWork: {
        ...emptyWork,
        tasks:
          number === pull.number
            ? [
                {
                  id: task.id,
                  title: task.title,
                  status: task.status,
                  archived: false,
                  linkId: manual.id,
                  revision: manual.revision,
                  canRemove: true,
                },
              ]
            : [],
      },
      labels: [],
      labelCount: 0,
      reviewers: [],
      reviewerCount: 0,
      review: null,
      url: html_url,
    })),
    hasNext: true,
    limitReached: false,
  });
  expect(await data(await list(target, "revision=1&page=2"))).toEqual({
    reviews: "unavailable",
    items: [],
    hasNext: false,
    limitReached: false,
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

const commitSha = "abcd".repeat(10);
const committedAt = "2026-03-14T01:59:26Z";
const commit = {
  sha: commitSha,
  commit: {
    message: "Synthetic commit subject\n\nPrivate fixture body",
    committer: { date: committedAt, email: "synthetic@example.com" },
  },
  html_url: "https://invalid.example/not-the-commit",
};

function mockCommits(
  response: (url: URL) => Response | Promise<Response>,
  repositoryName = "TestOwner/TestRepo",
) {
  const metadataFetch = mockGitHub({
    installation: () =>
      Response.json({ ...installation, permissions: branchInstallationPermissions }),
    issue: () =>
      Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          permissions: branchTokenPermissions,
        },
        { status: 201 },
      ),
    repositories: () =>
      Response.json({ total_count: 1, repositories: [repository(repositoryName)] }),
  });
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    if (parsed.pathname === `/repos/${repositoryName}/commits`) {
      expect(parsed.origin).toBe("https://api.github.com");
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe("GET");
      const branch = parsed.searchParams.has("sha") ? ["sha"] : [];
      expect([...parsed.searchParams.keys()].sort()).toEqual(["page", "per_page", ...branch]);
      expect(parsed.searchParams.get("per_page")).toBe("20");
      return response(parsed);
    }
    return metadataFetch(url, init);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("rejects unauthorized and stale commit requests before contacting GitHub", async () => {
  const target = await owner();
  const outsider = await owner("outsider@example.com");
  const disconnected = await createProject(target.id);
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
  const fetch = mockCommits(() => Response.json([]));
  const anonymous = { ...target, cookie: "" };
  await listError(await listCommits(anonymous), 401, "UNAUTHENTICATED");
  await listError(await listCommits(anonymous, "revision=1", bearer), 401, "UNAUTHENTICATED");
  await listError(
    await listCommits(target, "revision=1", bearer),
    400,
    "VALIDATION_ERROR",
    "mixed_credentials",
  );
  await listError(
    await listCommits({ ...target, cookie: outsider.cookie }),
    404,
    "WORKSPACE_NOT_FOUND",
  );
  await listError(
    await listCommits({ ...target, projectId: outsider.projectId }),
    404,
    "NOT_FOUND",
  );
  await listError(await listCommits(target, "revision=0"), 409, "CONFLICT", "github_revision");
  await listError(
    await listCommits({ ...target, projectId: disconnected.id }, "revision=0"),
    409,
    "CONFLICT",
    "github_connection_changed",
  );
  for (const query of [
    "page=1",
    "revision=1&page=0",
    "revision=1&page=51",
    "revision=1&page=1&page=2",
    "revision=1&sha=main",
    "revision=1&branch=",
    "revision=1&branch=main&branch=main",
    "revision=1&branch=main~1",
    "revision=1&branch=" + commitSha,
  ]) {
    await listError(await listCommits(target, query), 400, "VALIDATION_ERROR");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("returns only display fields and leaves the saved connection intact on history errors", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const where = { workspaceId_projectId: { workspaceId: target.id, projectId: target.projectId } };
  const saved = await db.projectGitHubRepository.findUniqueOrThrow({ where });

  const renamed = "TestOwner/RenamedRepo";
  const fetch = mockCommits(() => Response.json([commit]), renamed);
  expect(await data(await listCommits(target))).toEqual({
    items: [
      {
        sha: commitSha,
        linkedWork: emptyWork,
        subject: "Synthetic commit subject",
        committedAt: expect.stringMatching(/^2026-03-14T01:59:26(?:\.000)?Z$/),
        author: null,
        url: `https://github.com/${renamed}/commit/${commitSha}`,
      },
    ],
    hasNext: false,
    limitReached: false,
  });
  const issuance = fetch.mock.calls.find(([url]) => url.endsWith("/access_tokens"));
  expect(JSON.parse(String(issuance?.[1]?.body))).toEqual({
    repository_ids: [44],
    permissions: branchTokenPermissions,
  });

  mockGitHub();
  await listError(await listCommits(target), 409, "CONFLICT", "github_commit_permission");
  mockGitHub({ installation: () => new Response(null, { status: 404 }) });
  await listError(await listCommits(target), 409, "CONFLICT", "github_commit_access_lost");
  mockCommits(() => Response.json({ message: "Git Repository is empty." }, { status: 409 }));
  expect(await data(await listCommits(target))).toEqual({
    items: [],
    hasNext: false,
    limitReached: false,
  });
  mockCommits(() => Response.json({ message: token }, { status: 409 }));
  await listError(await listCommits(target), 503, "SERVICE_UNAVAILABLE");
  mockCommits(() => new Response(null, { status: 404 }));
  await listError(await listCommits(target), 503, "SERVICE_UNAVAILABLE");
  await listError(
    await listCommits(target, "revision=1&branch=release%2Fold"),
    409,
    "CONFLICT",
    "github_branch_unavailable",
  );
  expect(await db.projectGitHubRepository.findUniqueOrThrow({ where })).toEqual(saved);
});

it("requires a current owner session and repository revision before reading branches", async () => {
  const target = await owner();
  const outsider = await owner("outsider@example.com");
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);

  const fetch = mockBranches(() => Response.json([]));
  await listError(await listBranches({ ...target, cookie: "" }), 401, "UNAUTHENTICATED");
  await listError(
    await listBranches(target, "revision=1", { authorization: `Bearer ${token}` }),
    400,
    "VALIDATION_ERROR",
  );
  await listError(
    await listBranches({ ...target, cookie: outsider.cookie }),
    404,
    "WORKSPACE_NOT_FOUND",
  );
  await listError(
    await listBranches({ ...target, projectId: outsider.projectId }),
    404,
    "NOT_FOUND",
  );
  await listError(await listBranches(target, "revision=0"), 409, "CONFLICT", "github_revision");
  await listError(await listBranches(target, "revision=1&page=51"), 400, "VALIDATION_ERROR");
  expect(fetch).not.toHaveBeenCalled();

  const before = await db.projectGitHubRepository.findFirstOrThrow({
    where: { projectId: target.projectId },
  });
  const result = await data(await listBranches(target, "revision=1&page=2"));
  expect(result).toEqual({
    names: [],
    items: [],
    details: "unavailable",
    hasNext: false,
    limitReached: false,
  });
  expect(fetch.mock.calls[3]?.[0]).toContain("per_page=20&page=2");
  expect(
    await db.projectGitHubRepository.findFirstOrThrow({ where: { projectId: target.projectId } }),
  ).toEqual(before);
});

const issue = {
  number: 42,
  title: "Synthetic issue",
  state: "open",
  html_url: `${repositoryUrl}/issues/42`,
  body: token,
};

const noDetails = {
  author: null,
  createdAt: null,
  updatedAt: null,
  linkedWork: emptyWork,
  labels: [],
  labelCount: 0,
  assignees: [],
  assigneeCount: 0,
};

function mockIssues(issues: NonNullable<Parameters<typeof mockGitHub>[0]>["issues"]) {
  return mockGitHub({
    installation: () =>
      Response.json({ ...installation, permissions: issueInstallationPermissions }),
    issue: () =>
      Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          permissions: issueTokenPermissions,
        },
        { status: 201 },
      ),
    issues,
  });
}

it("rejects unauthorized and stale issue requests before contacting GitHub", async () => {
  const target = await owner();
  const outsider = await owner("outsider@example.com");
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
  const anonymous = { ...target, cookie: "" };
  const fetch = mockIssues(() => Response.json([]));
  await listError(await listIssues(anonymous), 401, "UNAUTHENTICATED");
  await listError(await listIssues(anonymous, "revision=1", bearer), 401, "UNAUTHENTICATED");
  await listError(
    await listIssues(target, "revision=1", bearer),
    400,
    "VALIDATION_ERROR",
    "mixed_credentials",
  );
  await listError(
    await listIssues({ ...target, cookie: outsider.cookie }),
    404,
    "WORKSPACE_NOT_FOUND",
  );
  await listError(await listIssues({ ...target, projectId: outsider.projectId }), 404, "NOT_FOUND");
  await listError(await listIssues(target, "revision=0"), 409, "CONFLICT", "github_revision");
  for (const query of [
    "page=1",
    "revision=1&page=0",
    "revision=1&page=51",
    "revision=1&page=1&page=2",
    "revision=1&state=closed",
  ]) {
    await listError(await listIssues(target, query), 400, "VALIDATION_ERROR");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("matches the pilot owner account for session PR links and issue attachments", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const sessionId = await completed(target.id, target.projectId, null);
  const parent = {
    workspaceId: target.id,
    projectId: target.projectId,
    sessionId,
    repositoryId: "44",
    repositoryName: "TestOwner/TestRepo",
    accountId: "33",
    connectionRevision: 1,
  };
  const link = await db.completedTimerSessionPullRequest.create({
    data: { ...parent, number: BigInt(pull.number), creationKey: randomUUID() },
  });
  const attachment = await db.gitHubAttachment.create({
    data: {
      ...parent,
      kind: "ISSUE",
      issueNumber: BigInt(issue.number),
      issueNodeId: "pilot-issue",
      targetKey: createHash("sha256").update(String(issue.number)).digest("hex"),
      createdBy: target.userId,
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
    },
  });
  mockPullRequests(() => Response.json([pull]));
  expect((await data(await list(target))).items[0].linkedWork.sessions).toMatchObject([
    { id: sessionId, linkId: link.id },
  ]);
  mockIssues(() => Response.json([issue]));
  expect((await data(await listIssues(target))).items[0].linkedWork.sessions).toMatchObject([
    { id: sessionId, linkId: attachment.id },
  ]);
});

it("reads pilot issue labels and assignees without another request", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const fetch = mockIssues(() => Response.json(issueRows));
  const logs = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const page = await data(await listIssues(target));
  const output = logs.mock.calls.map(([line]) => String(line)).join("");
  logs.mockRestore();
  expect(page).toEqual(issuePage("TestOwner/TestRepo"));
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/app/installations/22",
    "/app/installations/22/access_tokens",
    "/installation/repositories",
    "/repos/TestOwner/TestRepo/issues",
    "/installation/token",
  ]);
  expect(output).toContain("github-repository/issues");
  expect(output).not.toMatch(/synthetic-private-value|reader|Sample|label-/);
});

it("filters pull requests without changing provider page boundaries or reading ahead", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const before = await db.projectGitHubRepository.findFirstOrThrow({
    where: { projectId: target.projectId },
  });

  const pages: number[] = [];
  const pullRow = { ...issue, number: 41, pull_request: { html_url: pull.html_url } };
  const fetch = mockIssues((url) => {
    expect(url.pathname).toBe("/repos/TestOwner/TestRepo/issues");
    const page = Number(url.searchParams.get("page"));
    pages.push(page);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      state: "all",
      sort: "created",
      direction: "desc",
      per_page: "20",
      page: String(page),
    });
    const next = new URL(url);
    next.searchParams.set("page", String(page + 1));
    const link = `<${next}>; rel="next"`;
    if (page === 1) return Response.json([pullRow], { headers: { link } });
    if (page === 2)
      return Response.json([pullRow, issue, { ...issue, number: 43, state: "closed" }]);
    expect(page).toBe(50);
    return Response.json([pullRow], { headers: { link } });
  });
  mockGitHub();
  await listError(await listIssues(target), 409, "CONFLICT", "github_issue_permission");
  vi.stubGlobal("fetch", fetch);
  expect(await data(await listIssues(target))).toEqual({
    items: [],
    filteredPullRequests: 1,
    hasNext: true,
    limitReached: false,
  });
  expect(pages).toEqual([1]);
  expect(await data(await listIssues(target, "revision=1&page=2"))).toEqual({
    items: [
      {
        number: 42,
        title: issue.title,
        state: "open",
        url: `${repositoryUrl}/issues/42`,
        ...noDetails,
      },
      {
        number: 43,
        title: issue.title,
        state: "closed",
        url: `${repositoryUrl}/issues/43`,
        ...noDetails,
      },
    ],
    filteredPullRequests: 1,
    hasNext: false,
    limitReached: false,
  });
  expect(await data(await listIssues(target, "revision=1&page=50"))).toEqual({
    items: [],
    filteredPullRequests: 1,
    hasNext: false,
    limitReached: true,
  });
  expect(pages).toEqual([1, 2, 50]);
  const issuanceCalls = fetch.mock.calls.filter(([url]) => url.endsWith("/access_tokens"));
  expect(issuanceCalls).toHaveLength(3);
  for (const [, init] of issuanceCalls) {
    expect(JSON.parse(String(init?.body))).toEqual({
      repository_ids: [44],
      permissions: issueTokenPermissions,
    });
  }
  expect(
    await db.projectGitHubRepository.findFirstOrThrow({ where: { projectId: target.projectId } }),
  ).toEqual(before);
});

const listingChanges = ["disconnect", "archive", "ownership loss", "binding change"] as const;
it.each(
  (["branches", "commits", "issues"] as const).flatMap((resource) =>
    listingChanges.map((change) => ({ resource, change })),
  ),
)("discards $resource in flight at $change", async ({ resource, change }) => {
  const target = await owner();
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const entered = gate();
  const resume = gate();
  const [mock, read, responseRows] = (
    {
      branches: [mockBranches, listBranches, [{ name: "release/one" }]],
      commits: [mockCommits, listCommits, [commit]],
      issues: [mockIssues, listIssues, [issue]],
    } as const
  )[resource];
  mock(async () => {
    entered.open();
    await resume.wait;
    return Response.json(responseRows);
  });

  const pending = read(target);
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
    if (change === "binding change") configureGitHubPilot(target.id, { installationId: 99 });
  } finally {
    resume.open();
  }
  await listError(
    await pending,
    change === "ownership loss" ? 404 : 409,
    change === "ownership loss" ? "WORKSPACE_NOT_FOUND" : "CONFLICT",
    {
      disconnect: "github_connection_changed",
      archive: "github_archived",
      "ownership loss": undefined,
      "binding change": "github_binding_unavailable",
    }[change],
  );
});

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

async function taskTarget(target: Target) {
  const task = await db.task.create({
    data: {
      workspaceId: target.id,
      projectId: target.projectId,
      title: "Synthetic picker task",
      type: "FEATURE",
      creationKey: randomUUID(),
    },
  });
  return { ...target, taskId: task.id };
}

type TaskTarget = Awaited<ReturnType<typeof taskTarget>>;
function linkPath({ id, projectId, taskId }: TaskTarget) {
  return `/workspaces/${id}/projects/${projectId}/tasks/${taskId}/pull-request-links`;
}
function saveSelection(target: TaskTarget, body: object, extraHeaders = {}) {
  return apiRequest(savePullRequestLink, `${linkPath(target)}/from-github`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { ...headers, ...extraHeaders },
    cookie: target.cookie || undefined,
    params: target,
  });
}
function mockSelection(selection: () => Response | Promise<Response> = () => Response.json(pull)) {
  return mockPullRequests(() => {
    throw new Error("Unrequested PR list");
  }, selection);
}
function selection() {
  return { number: pull.number, connectionRevision: 1, creationKey: randomUUID() };
}

it("removes an edited task link with the revision from the pilot PR list", async () => {
  const target = await taskTarget(await owner());
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  mockSelection();
  const saved = await data(await saveSelection(target, selection()), 201);
  await db.taskPullRequestLink.update({
    where: { id: saved.id },
    data: { label: "Edited", revision: { increment: 1 } },
  });
  mockPullRequests(() => Response.json([pull]));
  const [task] = (await data(await list(target))).items[0].linkedWork.tasks;
  expect(task).toMatchObject({ linkId: saved.id, revision: 1, canRemove: true });
  const removed = await apiRequest(removePullRequestLink, `${linkPath(target)}/${task.linkId}`, {
    method: "DELETE",
    headers,
    cookie: target.cookie,
    params: { ...target, linkId: task.linkId },
    body: JSON.stringify({ revision: task.revision }),
  });
  expect(removed.status).toBe(200);
  expect((await data(await list(target))).items[0].linkedWork.tasks).toEqual([]);
});

it("saves the verified canonical URL and resolves exact receipts offline, including tombstones", async () => {
  const target = await taskTarget(await owner());
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);

  const provider = mockSelection();
  const input = selection();
  const concurrent = await Promise.all([
    saveSelection(target, input),
    saveSelection(target, input),
  ]);
  const [saved, duplicate] = await Promise.all(concurrent.map((r) => data(r, 201)));
  expect(saved).toEqual(duplicate);
  expect(saved.url).toBe("https://github.com/testowner/testrepo/pull/31");
  expect(saved.label).toBeNull();
  const issuance = provider.mock.calls.find(([url]) => url.endsWith("/access_tokens"));
  expect(JSON.parse(String(issuance?.[1]?.body))).toEqual({
    repository_ids: [44],
    permissions: { metadata: "read", pull_requests: "read" },
  });
  await listError(
    await saveSelection(target, { ...input, creationKey: randomUUID() }),
    409,
    "CONFLICT",
    "link_duplicate",
  );
  expect((await post(target, "disconnect", 1)).status).toBe(200);
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "");
  const offline = mockGitHub();
  expect(await data(await saveSelection(target, input), 201)).toEqual(saved);
  await listError(
    await saveSelection(target, { ...input, number: 32 }),
    409,
    "CONFLICT",
    "link_creation_key_reused",
  );

  const other = await owner("second@example.com");
  await listError(
    await saveSelection({ ...target, cookie: other.cookie }, input),
    404,
    "WORKSPACE_NOT_FOUND",
  );
  const removed = await apiRequest(removePullRequestLink, `${linkPath(target)}/${saved.id}`, {
    method: "DELETE",
    headers,
    cookie: target.cookie,
    params: { ...target, linkId: saved.id },
    body: JSON.stringify({ revision: saved.revision }),
  });
  expect(removed.status).toBe(200);
  await listError(await saveSelection(target, input), 409, "CONFLICT", "link_create_removed");
  expect(offline).not.toHaveBeenCalled();
  expect(
    await db.taskPullRequestLink.count({ where: { taskId: target.taskId, removedAt: null } }),
  ).toBe(0);
});

it("checks session, Origin, task scope and PR identity before saving", async () => {
  const target = await taskTarget(await owner());
  const other = await taskTarget({ ...target, projectId: (await createProject(target.id)).id });
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const offline = mockGitHub();
  await listError(
    await saveSelection({ ...target, cookie: "" }, selection()),
    401,
    "UNAUTHENTICATED",
  );
  expect(
    (await saveSelection(target, selection(), { origin: "https://invalid.example" })).status,
  ).toBe(403);
  await listError(
    await saveSelection({ ...target, taskId: other.taskId }, selection()),
    404,
    "NOT_FOUND",
  );
  await listError(
    await saveSelection(target, { ...selection(), connectionRevision: 0 }),
    409,
    "CONFLICT",
    "github_revision",
  );
  expect(offline).not.toHaveBeenCalled();

  for (const invalid of [
    { ...pull, number: 32 },
    { ...pull, base: { repo: { id: 45 } } },
    { ...pull, html_url: "https://example.invalid/pull/31" },
    { ...pull, html_url: `${pull.html_url}?query=1` },
  ]) {
    mockSelection(() => Response.json(invalid));
    await listError(await saveSelection(target, selection()), 503, "SERVICE_UNAVAILABLE");
  }
  mockSelection(() => Response.json({ ...pull, state: "closed" }));
  await listError(
    await saveSelection(target, selection()),
    409,
    "CONFLICT",
    "github_pr_unavailable",
  );
  mockSelection(() => new Response(null, { status: 404 }));
  await listError(
    await saveSelection(target, selection()),
    409,
    "CONFLICT",
    "github_pr_unavailable",
  );
  mockSelection(() => new Response(null, { status: 503 }));
  await listError(await saveSelection(target, selection()), 503, "SERVICE_UNAVAILABLE");
  mockGitHub();
  await listError(
    await saveSelection(target, selection()),
    409,
    "CONFLICT",
    "github_pr_permission",
  );
  expect(await db.taskPullRequestLink.count({ where: { taskId: target.taskId } })).toBe(0);
});

it.each(["disconnect", "archive", "check"] as const)(
  "rejects a selection when %s wins during provider verification",
  async (change) => {
    const target = await taskTarget(await owner());
    configureGitHubPilot(target.id);
    mockGitHub();
    await connect(target);
    let signalStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockSelection(async () => {
      signalStarted();
      await waiting;
      return Response.json(pull);
    });
    const mutation = saveSelection(target, selection());
    try {
      await started;
      mockGitHub();
      const response = change === "archive" ? await archive(target) : await post(target, change, 1);
      expect(response.status).toBe(200);
    } finally {
      // The verification request may still need its token cleanup after the competing write.
      release();
    }
    await listError(
      await mutation,
      409,
      "CONFLICT",
      change === "archive"
        ? "github_archived"
        : change === "disconnect"
          ? "github_connection_changed"
          : "github_revision",
    );
    expect(await db.taskPullRequestLink.count({ where: { taskId: target.taskId } })).toBe(0);
  },
);

it("shares the manual duplicate rule and task link limit without changing existing links", async () => {
  const target = await taskTarget(await owner());
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);

  const manualRequest = (body: object) =>
    apiRequest(saveManualPullRequestLink, linkPath(target), {
      method: "POST",
      headers,
      cookie: target.cookie,
      params: target,
      body: JSON.stringify(body),
    });
  const invalid = await manualRequest({ url: 42, creationKey: randomUUID() });
  expect(invalid.status).toBe(400);
  const { error } = ErrorResponse.parse(await invalid.json());
  expect(error.details).toEqual([{ path: ["url"], code: "invalid_type" }]);
  const manual = await data(
    await manualRequest({
      url: pull.html_url,
      label: "Existing link",
      creationKey: randomUUID(),
    }),
    201,
  );
  mockSelection();
  await listError(await saveSelection(target, selection()), 409, "CONFLICT", "link_duplicate");
  expect((await db.taskPullRequestLink.findUniqueOrThrow({ where: { id: manual.id } })).label).toBe(
    "Existing link",
  );

  const other = await taskTarget(target);
  await db.taskPullRequestLink.createMany({
    data: Array.from({ length: 20 }, (_, i) => ({
      taskId: other.taskId,
      projectId: other.projectId,
      workspaceId: other.id,
      url: `https://github.com/testowner/testrepo/pull/${i + 1}`,
      creationKey: randomUUID(),
      creationFingerprint: "a".repeat(64),
    })),
  });
  await listError(await saveSelection(other, selection()), 409, "CONFLICT", "link_limit");
  expect(await db.taskPullRequestLink.count({ where: { taskId: other.taskId } })).toBe(20);
});

it("returns a newly committed receipt even if a concurrent exact retry cannot verify the PR", async () => {
  const target = await taskTarget(await owner());
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);

  let signalStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  mockSelection(async () => {
    calls += 1;
    if (calls === 1) {
      signalStarted();
      await waiting;
      return new Response(null, { status: 503 });
    }
    return Response.json(pull);
  });
  const input = selection();
  const slow = saveSelection(target, input);
  let saved: unknown;
  try {
    await started;
    saved = await data(await saveSelection(target, input), 201);
  } finally {
    release();
  }
  expect(await data(await slow, 201)).toEqual(saved);
  expect(await db.taskPullRequestLink.count({ where: { taskId: target.taskId } })).toBe(1);
});

it("blocks saved connections before provider calls even with the same App and pilot", async () => {
  const target = await owner();
  configureGitHubPilot(target.id);
  vi.stubEnv("GITHUB_APP_ID", "11");
  const fetch = mockGitHub();
  await db.projectGitHubRepository.create({
    data: savedConnection(target.id, target.projectId, target.userId),
  });
  expect(await data(await get(target))).toMatchObject({
    status: "binding_changed",
    canVerify: false,
    url: null,
  });
  await listError(await list(target), 409, "CONFLICT", "github_binding_unavailable");
  await listError(await post(target, "check", 1), 409, "CONFLICT", "github_binding_unavailable");
  expect(await data(await post(target, "disconnect", 1))).toMatchObject({
    state: { revision: 2, status: "disconnected", canVerify: true },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses a managed owner before saving a connected task pull request", async () => {
  const target = await taskTarget(await owner());
  configureGitHubPilot(target.id);
  mockGitHub();
  await connect(target);
  const name = "owner_org/Renamed";
  const permissions = { metadata: "read", pull_requests: "read" };
  mockGitHub({
    installation: () => Response.json({ ...installation, permissions }),
    issue: () =>
      Response.json(
        { token, permissions, expires_at: new Date(Date.now() + 60000).toISOString() },
        { status: 201 },
      ),
    repositories: () => Response.json({ total_count: 1, repositories: [repository(name)] }),
    attachment: () => Response.json({ ...pull, html_url: `https://github.com/${name}/pull/31` }),
  });
  await listError(
    await saveSelection(target, selection()),
    409,
    "CONFLICT",
    "github_owner_unsupported",
  );
  expect(await db.taskPullRequestLink.count()).toBe(0);
});
