import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import * as github from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import {
  configureGitHubPilot,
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
async function preview(target: Target, revision = 0) {
  return (await data(await post(target, "preview", revision))).preview;
}
async function connect(target: Target, revision = 0) {
  const { confirmation } = await preview(target, revision);
  return data(await post(target, "connect", revision, { confirmation }));
}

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
