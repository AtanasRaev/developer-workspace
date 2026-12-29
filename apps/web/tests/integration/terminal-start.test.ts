import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as getProjects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { DELETE as revokeToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/[tokenId]/route";
import {
  GET as listTokens,
  POST as issueToken,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as getTimer, PATCH as patchTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb } from "@/lib/db";
import { authenticateTerminalToken } from "@/modules/terminal-tokens";
import { listPersonalTerminalTokens } from "@/modules/terminal-tokens/settings";
import { getTerminalProjectTimer } from "@/modules/time-tracking/timer";
import { readOnboardingSteps } from "@/modules/onboarding";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const sameOrigin = { origin: BASE_URL, "content-type": "application/json" };
const crossOrigin = { ...sameOrigin, origin: "https://foreign.example.com" };
const dayMs = 86_400_000;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function fixture(email = "terminal-owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const createProject = (name: string) =>
    db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
  const project = await createProject("Terminal project");
  const other = await createProject("Other project");
  return { userId, cookie, workspaceId, projectId: project.id, otherProjectId: other.id };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function tokens(
  owner: Fixture,
  method: "GET" | "POST" | "DELETE",
  options: Parameters<typeof apiRequest>[2] & { tokenId?: string } = {},
) {
  const { tokenId, ...requestOptions } = options;
  return apiRequest(
    method === "GET" ? listTokens : method === "POST" ? issueToken : revokeToken,
    `/workspaces/${owner.workspaceId}/projects/${owner.projectId}/terminal-tokens${tokenId ? `/${tokenId}` : ""}`,
    {
      params: {
        id: owner.workspaceId,
        projectId: owner.projectId,
        ...(tokenId ? { tokenId } : {}),
      },
      cookie: owner.cookie,
      method,
      headers: sameOrigin,
      body: method === "GET" ? undefined : "{}",
      ...requestOptions,
    },
  );
}

async function newToken(owner: Fixture, control = false) {
  const response = await tokens(owner, "POST", { body: JSON.stringify({ control }) });
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data as {
    id: string;
    token: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
    control: boolean;
  };
}

function readTimer(owner: Fixture, token: string, options: Parameters<typeof apiRequest>[2] = {}) {
  return apiRequest(
    getTimer,
    `/workspaces/${owner.workspaceId}/timer?projectId=${owner.projectId}`,
    {
      params: { id: owner.workspaceId },
      headers: { authorization: `Bearer ${token}` },
      ...options,
    },
  );
}

function transition(
  owner: Fixture,
  body: object,
  options: Parameters<typeof apiRequest>[2] = {},
  projectId?: string,
) {
  const query = projectId ? `?projectId=${projectId}` : "";
  return apiRequest(patchTimer, `/workspaces/${owner.workspaceId}/timer${query}`, {
    params: { id: owner.workspaceId },
    method: "PATCH",
    body: JSON.stringify(body),
    headers: sameOrigin,
    ...options,
  });
}

function bearer(token: string) {
  return {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  };
}

function start(owner: Fixture, revision = 0) {
  return { action: "start", revision, requestKey: randomUUID(), projectId: owner.projectId };
}

it("marks a CLI start in the checklist and keeps a browser stop of that timer separate", async () => {
  const owner = await fixture();
  const principal = {
    authMethod: "session",
    userId: owner.userId,
    sessionId: randomUUID(),
  } as const;
  const steps = async () => {
    const checklist = await readOnboardingSteps(principal, owner.workspaceId);
    return {
      cli: checklist.find((step) => step.id === "cli"),
      timer: checklist.find((step) => step.id === "timer"),
    };
  };

  const { token } = await newToken(owner);
  expect((await readTimer(owner, token)).status).toBe(200);
  expect(await steps()).toMatchObject({
    cli: { label: "Start a timer with the CLI", done: false },
  });

  const request = { ...start(owner), gitContext: { state: "detached" } };
  expect((await transition(owner, request, bearer(token))).status).toBe(200);
  expect(await steps()).toMatchObject({ cli: { done: true }, timer: { done: false } });

  await db.$executeRaw`
    UPDATE "ProjectTimer"
    SET "runningSince" = "runningSince" - interval '1 second',
        "lastTransitionAt" = "lastTransitionAt" - interval '1 second'
    WHERE "workspaceId" = ${owner.workspaceId}::uuid
  `;
  const stop = await transition(
    owner,
    { action: "stop", revision: 1, requestKey: randomUUID() },
    { cookie: owner.cookie },
  );
  expect(stop.status).toBe(200);
  expect(await db.completedTimerSession.count({ where: { workspaceId: owner.workspaceId } })).toBe(
    1,
  );
  expect(await steps()).toMatchObject({ cli: { done: true }, timer: { done: false } });
});

function setArchive(
  { workspaceId: id, projectId, cookie }: Fixture,
  archive: boolean,
  revision: number,
) {
  return apiRequest(patchProject, `/workspaces/${id}/projects/${projectId}`, {
    params: { id, projectId },
    method: "PATCH",
    cookie,
    headers: sameOrigin,
    body: JSON.stringify({ archive, revision }),
  });
}

it("revokes only live tokens for the restored project and permits a new timer token", async () => {
  const owner = await fixture();
  const other = { ...owner, projectId: owner.otherProjectId };
  const unrelated = await newToken(other);
  const old = await newToken(owner, true);
  const expired = await newToken(owner);
  const revoked = await newToken(owner);
  const expiry = new Date(Date.now() - dayMs);
  const revokedAt = new Date(Date.now() - 1000);
  await db.projectTerminalToken.update({
    where: { id: expired.id },
    data: { createdAt: new Date(+expiry - 30 * dayMs), expiresAt: expiry },
  });
  await db.projectTerminalToken.update({ where: { id: revoked.id }, data: { revokedAt } });
  const state = (id: string) =>
    db.projectTerminalToken.findUniqueOrThrow({
      where: { id },
      select: { expiresAt: true, revokedAt: true },
    });
  const prior = await state(revoked.id);
  expect((await setArchive(owner, true, 0)).status).toBe(200);
  expect((await setArchive(owner, false, 0)).status).toBe(409);
  expect((await state(old.id)).revokedAt).toBeNull();
  const pending = await authenticateTerminalToken(`Bearer ${old.token}`);
  expect((await setArchive(owner, false, 1)).status).toBe(200);
  await expect(
    getTerminalProjectTimer(pending, owner.workspaceId, owner.projectId),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  expect((await readTimer(owner, old.token)).status).toBe(401);
  expect((await state(old.id)).revokedAt).toBeInstanceOf(Date);
  expect(await state(expired.id)).toEqual({ expiresAt: expiry, revokedAt: null });
  expect(await state(revoked.id)).toEqual(prior);
  expect((await readTimer(other, unrelated.token)).status).toBe(200);
  const fresh = await newToken(owner);
  expect((await readTimer(owner, fresh.token)).status).toBe(200);
});

it("rejects a terminal start that passed authentication while restore waits for its token", async () => {
  const owner = await fixture();
  const { id, token } = await newToken(owner);
  expect((await setArchive(owner, true, 0)).status).toBe(200);
  let restore!: Promise<Response>;
  let request!: Promise<Response>;
  await db.$transaction(async (tx) => {
    const [holder] = await tx.$queryRaw<{ pid: number }[]>`
      SELECT pg_backend_pid() AS pid FROM "ProjectTerminalToken" WHERE id = ${id}::uuid FOR UPDATE`;
    const blockedBy = (pid: number) => db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
    restore = setArchive(owner, false, 1);
    await expect
      .poll(() => blockedBy(holder!.pid), { interval: 20, timeout: 2000 })
      .toHaveLength(1);
    const [writer] = await blockedBy(holder!.pid);
    const project = await tx.project.findUniqueOrThrow({ where: { id: owner.projectId } });
    expect(project.archivedAt).not.toBeNull();
    request = transition(
      owner,
      { ...start(owner), gitContext: { state: "detached" } },
      bearer(token),
    );
    await expect
      .poll(() => blockedBy(writer!.pid), { interval: 20, timeout: 2000 })
      .toHaveLength(1);
  });
  expect((await restore).status).toBe(200);
  expect((await request).status).toBe(401);
  expect(await db.projectTimer.count()).toBe(0);
});

it("lists only the session owner's Personal tokens and eligible projects without credentials", async () => {
  const owner = await fixture();
  const foreign = await fixture("other-settings@example.com");
  const session = { authMethod: "session", userId: owner.userId, sessionId: randomUUID() } as const;
  const { token, ...metadata } = await newToken(owner);
  const machine = await authenticateTerminalToken("Bearer " + token);
  await expect(listPersonalTerminalTokens(machine)).rejects.toMatchObject({ code: "FORBIDDEN" });
  const teamId = await createTeamWorkspace(db, owner.userId);
  const team = await db.project.create({
    data: { workspaceId: teamId, name: "Team project", creationKey: randomUUID() },
  });
  const stored = await db.projectTerminalToken.findUniqueOrThrow({ where: { id: metadata.id } });
  await db.projectTerminalToken.createMany({
    data: [
      { ...stored, id: randomUUID(), userId: foreign.userId },
      { ...stored, id: randomUUID(), workspaceId: teamId, projectId: team.id },
    ],
  });
  await db.project.update({ where: { id: owner.projectId }, data: { archivedAt: new Date() } });
  const result = await listPersonalTerminalTokens(session);
  expect(result).toEqual({
    workspaceId: owner.workspaceId,
    hasMore: false,
    projects: [{ id: owner.otherProjectId, name: "Other project" }],
    tokens: [
      {
        ...metadata,
        state: "Active",
        project: {
          id: owner.projectId,
          name: "Terminal project",
          color: null,
          icon: null,
          archived: true,
        },
      },
    ],
  });
  await db.workspaceMember.deleteMany({
    where: { workspaceId: owner.workspaceId, userId: owner.userId },
  });
  expect(await listPersonalTerminalTokens(session)).toBeNull();
});

it("reports the archive flag for each token project in Settings", async () => {
  const owner = await fixture();
  const session = { authMethod: "session", userId: owner.userId, sessionId: randomUUID() } as const;
  await newToken(owner);
  await newToken({ ...owner, projectId: owner.otherProjectId });
  await db.project.update({ where: { id: owner.projectId }, data: { archivedAt: new Date() } });

  const result = await listPersonalTerminalTokens(session);
  expect(result?.tokens.map(({ project }) => project)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: owner.projectId, archived: true }),
      expect.objectContaining({ id: owner.otherProjectId, archived: false }),
    ]),
  );
  expect(result?.projects).toEqual([{ id: owner.otherProjectId, name: "Other project" }]);
});

it("bounds the Personal token list after sorting active tokens before newer history", async () => {
  const owner = await fixture();
  const session = { authMethod: "session", userId: owner.userId, sessionId: randomUUID() } as const;
  const active = await newToken(owner);
  const expired = await newToken({ ...owner, projectId: owner.otherProjectId });
  await db.projectTerminalToken.update({
    where: { id: expired.id },
    data: {
      createdAt: new Date(Date.now() - 31 * dayMs),
      expiresAt: new Date(Date.now() - dayMs),
    },
  });
  expect((await listPersonalTerminalTokens(session))?.tokens.map((t) => t.state)).toEqual([
    "Active",
    "Expired",
  ]);
  const stored = await db.projectTerminalToken.findUniqueOrThrow({ where: { id: active.id } });
  const createdAt = new Date();
  await db.projectTerminalToken.createMany({
    data: Array.from({ length: 100 }, () => ({
      ...stored,
      projectId: owner.otherProjectId,
      id: randomUUID(),
      createdAt,
      expiresAt: new Date(+createdAt + 30 * dayMs),
      revokedAt: createdAt,
    })),
  });
  const result = await listPersonalTerminalTokens(session);
  expect(result?.hasMore).toBe(true);
  expect(result?.tokens).toHaveLength(100);
  expect(result?.tokens[0]).toMatchObject({ id: active.id, state: "Active" });
  expect(result?.tokens[1]).toMatchObject({
    state: "Revoked",
    project: { id: owner.otherProjectId },
  });
});

describe("project terminal tokens", () => {
  it("issues only to an owner for an active project, discloses once, and requires Origin to revoke", async () => {
    const owner = await fixture();
    const foreign = await fixture("foreign-terminal-owner@example.com");
    expect((await tokens(owner, "POST", { cookie: undefined })).status).toBe(401);
    expect((await tokens(owner, "POST", { headers: crossOrigin })).status).toBe(403);
    expect((await tokens({ ...owner, projectId: randomUUID() }, "POST")).status).toBe(404);
    expect((await tokens({ ...owner, projectId: foreign.projectId }, "POST")).status).toBe(404);
    expect((await tokens(owner, "POST", { cookie: foreign.cookie })).status).toBe(404);

    const { token, ...metadata } = await newToken(owner);
    expect(token).toMatch(/^dwst_[0-9a-f-]{36}_[A-Za-z0-9_-]{43}$/);
    expect(+new Date(metadata.expiresAt) - +new Date(metadata.createdAt)).toBe(30 * dayMs);
    const persisted = await db.projectTerminalToken.findUniqueOrThrow({
      where: { id: metadata.id },
    });
    expect(Buffer.from(persisted.digest)).toEqual(createHash("sha256").update(token).digest());
    const listing = await tokens(owner, "GET");
    expect(listing.headers.get("cache-control")).toBe("no-store");
    expect(await listing.json()).toEqual({ data: [metadata] });
    expect(
      (
        await tokens({ ...owner, projectId: owner.otherProjectId }, "DELETE", {
          tokenId: metadata.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (await tokens(owner, "DELETE", { tokenId: metadata.id, headers: crossOrigin })).status,
    ).toBe(403);

    await db.project.update({ where: { id: owner.projectId }, data: { archivedAt: new Date() } });
    expect((await tokens(owner, "POST")).status).toBe(409);
    expect((await readTimer(owner, token)).status).toBe(409);
    const revoked = await tokens(owner, "DELETE", { tokenId: metadata.id });
    expect(revoked.status).toBe(200);
    expect((await revoked.json()).data).toEqual({ ...metadata, revokedAt: expect.any(String) });
    expect((await readTimer(owner, token)).status).toBe(401);
    expect((await tokens(owner, "GET")).status).toBe(200);
  });

  it("rejects expired, malformed, mixed, cross-project and later unauthorized credentials", async () => {
    const owner = await fixture();
    const foreign = await fixture("foreign-terminal-owner@example.com");
    const { token } = await newToken(owner);
    const valid = await readTimer(owner, token);
    expect(await valid.json()).toEqual({
      data: { revision: 0, state: "idle", projectMatches: false, control: false },
    });
    expect(valid.headers.get("cache-control")).toBe("no-store");
    expect(valid.headers.get("set-cookie")).toBeNull();

    expect((await readTimer(owner, "bad")).status).toBe(401);
    expect((await readTimer(owner, "bad", { cookie: owner.cookie })).status).toBe(400);
    expect((await readTimer(owner, token, { cookie: owner.cookie })).status).toBe(400);
    expect((await readTimer(foreign, token)).status).toBe(404);
    expect((await readTimer({ ...owner, projectId: owner.otherProjectId }, token)).status).toBe(
      404,
    );
    expect(
      (
        await apiRequest(getProjects, `/workspaces/${owner.workspaceId}/projects`, {
          params: { id: owner.workspaceId },
          ...bearer(token),
        })
      ).status,
    ).toBe(401);
    expect((await tokens(owner, "GET", { cookie: undefined, ...bearer(token) })).status).toBe(401);

    const expired = await newToken(owner);
    const expiry = Date.now() - dayMs;
    await db.projectTerminalToken.update({
      where: { id: expired.id },
      data: {
        createdAt: new Date(expiry - 30 * dayMs),
        expiresAt: new Date(expiry),
      },
    });
    expect((await readTimer(owner, expired.token)).status).toBe(401);
    await db.workspaceMember.deleteMany({
      where: { workspaceId: owner.workspaceId, userId: owner.userId },
    });
    expect((await readTimer(owner, token)).status).toBe(404);
  });
});

describe("terminal starts", () => {
  it("keeps the original validated snapshot after a web stop and applies checks before receipt replay", async () => {
    const owner = await fixture();
    const { token } = await newToken(owner);
    const { token: wrongProjectToken } = await newToken({
      ...owner,
      projectId: owner.otherProjectId,
    });
    const request = { ...start(owner), gitContext: { state: "named", branch: "feature/é-<tag>" } };
    expect((await transition(owner, request, { cookie: owner.cookie })).status).toBe(400);
    expect((await transition(owner, start(owner), bearer(token))).status).toBe(400);
    expect(
      (await transition(owner, start(owner), { cookie: owner.cookie, headers: crossOrigin }))
        .status,
    ).toBe(403);
    for (const gitContext of [
      { state: "named", branch: "bad\u001b[33m" },
      { state: "named", branch: "before\u202eafter" },
      { state: "named", branch: "a".repeat(201) },
      { state: "unborn", branch: "one/../two" },
      { state: "detached", branch: "not-valid" },
      { state: "detached", oid: "not-valid" },
    ]) {
      expect((await transition(owner, { ...request, gitContext }, bearer(token))).status).toBe(400);
    }

    const logs = captureLogs();
    let running: Response;
    try {
      // A project token does not use browser Origin for authorization.
      running = await transition(owner, request, {
        headers: { ...bearer(token).headers, origin: crossOrigin.origin },
      });
      expect(logs.text()).not.toContain(token);
      expect(logs.text()).not.toContain(request.gitContext.branch);
    } finally {
      logs.restore();
    }
    expect(running.status).toBe(200);
    expect(running.headers.get("set-cookie")).toBeNull();
    expect(await running.json()).toEqual({
      data: {
        revision: 1,
        state: "running",
        startedRequest: true,
        replayed: false,
        projectMatches: true,
        control: false,
      },
    });

    expect((await transition(owner, request, bearer(wrongProjectToken))).status).toBe(404);
    expect(
      (
        await transition(
          owner,
          { ...request, gitContext: { state: "named", branch: "changed" } },
          bearer(token),
        )
      ).status,
    ).toBe(409);
    for (const action of ["pause", "resume", "stop"]) {
      expect(
        (await transition(owner, { action, revision: 1, requestKey: randomUUID() }, bearer(token)))
          .status,
      ).toBe(403);
    }
    const stop = await transition(
      owner,
      { action: "stop", revision: 1, requestKey: randomUUID() },
      {
        cookie: owner.cookie,
      },
    );
    expect(stop.status).toBe(200);
    const replay = await transition(owner, request, bearer(token));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({
      data: {
        revision: 2,
        state: "idle",
        startedRequest: false,
        replayed: true,
        projectMatches: false,
        control: false,
      },
    });
    expect(
      await db.projectTimerRequest.findFirstOrThrow({ where: { requestKey: request.requestKey } }),
    ).toMatchObject({ gitCheckoutState: "named", gitBranch: request.gitContext.branch });
    expect(await db.projectTimerRequest.count()).toBe(2);

    const detachedStart = { ...start(owner, 2), gitContext: { state: "detached" } };
    const detached = await transition(owner, detachedStart, bearer(token));
    expect(await detached.json()).toEqual({
      data: {
        revision: 3,
        state: "running",
        startedRequest: true,
        replayed: false,
        projectMatches: true,
        control: false,
      },
    });
    expect(
      await db.projectTimerRequest.findFirstOrThrow({
        where: { requestKey: detachedStart.requestKey },
      }),
    ).toMatchObject({ gitCheckoutState: "detached", gitBranch: null });
    const originalDuringLaterSession = await transition(owner, request, bearer(token));
    expect(await originalDuringLaterSession.json()).toEqual({
      data: {
        revision: 3,
        state: "running",
        startedRequest: false,
        replayed: true,
        projectMatches: true,
        control: false,
      },
    });
    expect(
      (
        await transition(
          owner,
          { action: "stop", revision: 3, requestKey: randomUUID() },
          { cookie: owner.cookie },
        )
      ).status,
    ).toBe(200);
    await db.project.update({ where: { id: owner.projectId }, data: { archivedAt: new Date() } });
    const originalAfterArchive = await transition(owner, request, bearer(token));
    expect(await originalAfterArchive.json()).toEqual({
      data: {
        revision: 4,
        state: "idle",
        startedRequest: false,
        replayed: true,
        projectMatches: false,
        control: false,
      },
    });
    expect(
      (await transition(owner, { ...detachedStart, ...start(owner, 4) }, bearer(token))).status,
    ).toBe(409);
    expect(await db.projectTimerRequest.count()).toBe(4);
  });

  it("does not bypass timer exclusivity or reuse a revision after a concurrent web start", async () => {
    const owner = await fixture();
    const { token } = await newToken(owner);
    const terminal = { ...start(owner), gitContext: { state: "unborn", branch: "first" } };
    const web = start({ ...owner, projectId: owner.otherProjectId });
    const concurrent = await Promise.all([
      transition(owner, terminal, bearer(token)),
      transition(owner, web, { cookie: owner.cookie }),
    ]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await db.projectTimer.count()).toBe(1);
    expect(await db.projectTimerRequest.count()).toBe(1);
    expect(
      (await transition(owner, { ...terminal, requestKey: randomUUID() }, bearer(token))).status,
    ).toBe(409);

    expect(
      (
        await transition(
          owner,
          { action: "pause", revision: 1, requestKey: randomUUID() },
          {
            cookie: owner.cookie,
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await transition(
          owner,
          { ...terminal, revision: 2, requestKey: randomUUID() },
          bearer(token),
        )
      ).status,
    ).toBe(409);
    expect(await db.projectTimerRequest.count()).toBe(2);
  });
});

describe("terminal timer control", () => {
  const request = (action: "pause" | "resume" | "stop", revision: number) => ({
    action,
    revision,
    requestKey: randomUUID(),
    ...(action === "stop" ? { billable: false } : {}),
  });

  function apply(owner: Fixture, token: string, input: object) {
    return transition(owner, input, bearer(token), owner.projectId);
  }

  it("binds permissions and replay to the authorized project and preserves browser receipts", async () => {
    const owner = await fixture();
    const other = { ...owner, projectId: owner.otherProjectId };
    const foreign = await fixture("foreign-control@example.com");
    const basic = await newToken(owner);
    const control = await newToken(owner, true);
    const otherToken = await newToken(other, true);
    expect(basic.control).toBe(false);
    expect(control.control).toBe(true);
    expect((await transition(owner, start(owner), { cookie: owner.cookie })).status).toBe(200);

    const otherStatus = await readTimer(other, otherToken.token);
    expect(await otherStatus.json()).toEqual({
      data: { revision: 1, state: "running", projectMatches: false, control: true },
    });
    const pause = request("pause", 1);
    expect((await apply(owner, basic.token, pause)).status).toBe(403);
    expect((await apply(foreign, control.token, pause)).status).toBe(404);
    expect((await apply(other, control.token, pause)).status).toBe(404);
    expect((await apply(other, otherToken.token, pause)).status).toBe(409);
    expect(
      (await apply(owner, control.token, { ...request("stop", 1), billable: true })).status,
    ).toBe(403);
    expect(
      (
        await transition(
          owner,
          pause,
          { ...bearer(control.token), cookie: owner.cookie },
          owner.projectId,
        )
      ).status,
    ).toBe(400);
    expect(
      (await transition(owner, pause, { headers: crossOrigin, cookie: owner.cookie })).status,
    ).toBe(403);
    expect(await db.projectTimerRequest.count()).toBe(1);

    expect((await transition(owner, pause, { cookie: owner.cookie })).status).toBe(200);
    expect((await apply(owner, control.token, pause)).status).toBe(409);
    const resume = request("resume", 2);
    const competing = request("stop", 2);
    const responses = await Promise.all([
      apply(owner, control.token, resume),
      transition(owner, competing, { cookie: owner.cookie }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = responses[0]!.status === 200 ? resume : competing;
    expect(
      await db.projectTimerRequest.findFirst({ where: { requestKey: winner.requestKey } }),
    ).not.toBeNull();
    expect(await db.projectTimerRequest.count()).toBe(3);
  });

  it("saves separate non-billable intervals and never replays against a later timer", async () => {
    const owner = await fixture();
    const control = await newToken(owner, true);
    const gitContext = { state: "named", branch: "original/<branch>" };
    const original = { ...start(owner), gitContext };
    expect((await apply(owner, control.token, original)).status).toBe(200);
    const ends = new Date(Math.floor(Date.now() / 1000) * 1000);
    const first = new Date(+ends - 120_000);
    await db.projectTimer.update({
      where: { workspaceId: owner.workspaceId },
      data: { runningSince: first, lastTransitionAt: first },
    });
    const pause = request("pause", 1);
    expect(await (await apply(owner, control.token, pause)).json()).toEqual({
      data: { revision: 2, state: "paused", projectMatches: true, control: true, replayed: false },
    });
    const wrongProjectToken = await newToken({ ...owner, projectId: owner.otherProjectId }, true);
    expect(
      (await apply({ ...owner, projectId: owner.otherProjectId }, wrongProjectToken.token, pause))
        .status,
    ).toBe(409);
    expect((await transition(owner, pause, { cookie: owner.cookie })).status).toBe(409);
    const segment = await db.projectTimerSegment.findFirstOrThrow({
      where: { workspaceId: owner.workspaceId },
    });
    expect(segment.startsAt).toEqual(first);
    expect(+segment.endsAt % 1000).toBe(0);
    // Give the synthetic closed interval a deterministic gap before resume.
    const firstEnd = new Date(+first + 10_000);
    await db.projectTimerSegment.update({
      where: { workspaceId_startsAt: { workspaceId: owner.workspaceId, startsAt: first } },
      data: { endsAt: firstEnd },
    });
    const resume = request("resume", 2);
    expect((await apply(owner, control.token, resume)).status).toBe(200);
    const second = new Date(+firstEnd + 10_000);
    await db.projectTimer.update({
      where: { workspaceId: owner.workspaceId },
      data: { runningSince: second, lastTransitionAt: second },
    });
    const stop = request("stop", 3);
    const stopped = await apply(owner, control.token, stop);
    expect(await stopped.json()).toEqual({
      data: { revision: 4, state: "idle", projectMatches: false, control: true, replayed: false },
    });
    const saved = () =>
      db.timeEntry.findMany({
        where: { workspaceId: owner.workspaceId },
        orderBy: { startsAt: "asc" },
      });
    const entries = await saved();
    expect(entries).toMatchObject([
      { startsAt: first, endsAt: firstEnd, billable: false },
      { startsAt: second, billable: false },
    ]);
    const seconds = entries.reduce(
      (sum, entry) => sum + (+entry.endsAt - +entry.startsAt) / 1000,
      0,
    );
    expect(seconds).toBe((+entries[1]!.endsAt - +first) / 1000 - 10);
    expect(Number.isInteger(seconds)).toBe(true);
    expect(await db.timeEntryPriceSegment.count()).toBe(0);

    const later = { ...start(owner, 4), gitContext: { state: "detached" } };
    expect((await apply(owner, control.token, later)).status).toBe(200);
    const before = await db.projectTimer.findUniqueOrThrow({
      where: { workspaceId: owner.workspaceId },
    });
    expect((await tokens(owner, "DELETE", { tokenId: control.id })).status).toBe(200);
    expect((await apply(owner, control.token, stop)).status).toBe(401);
    const replacement = await newToken(owner, true);
    for (const previous of [pause, resume, stop]) {
      expect(await (await apply(owner, replacement.token, previous)).json()).toEqual({
        data: {
          revision: 5,
          state: "running",
          projectMatches: true,
          control: true,
          replayed: true,
        },
      });
    }
    expect(
      (await apply(owner, replacement.token, { ...stop, requestKey: randomUUID() })).status,
    ).toBe(409);
    expect(await saved()).toEqual(entries);
    expect(
      await db.projectTimer.findUniqueOrThrow({ where: { workspaceId: owner.workspaceId } }),
    ).toEqual(before);
    expect(
      await db.projectTimerRequest.findUniqueOrThrow({
        where: {
          workspaceId_requestKey: {
            workspaceId: owner.workspaceId,
            requestKey: original.requestKey,
          },
        },
      }),
    ).toMatchObject({ gitCheckoutState: "named", gitBranch: gitContext.branch });
  });
});
