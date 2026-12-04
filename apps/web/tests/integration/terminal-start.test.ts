import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getProjects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { DELETE as revokeToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/[tokenId]/route";
import {
  GET as listTokens,
  POST as issueToken,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as getTimer, PATCH as patchTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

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

async function newToken(owner: Fixture) {
  const response = await tokens(owner, "POST");
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data as {
    id: string;
    token: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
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

function transition(owner: Fixture, body: object, options: Parameters<typeof apiRequest>[2] = {}) {
  return apiRequest(patchTimer, `/workspaces/${owner.workspaceId}/timer`, {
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
    expect(await valid.json()).toEqual({ data: { revision: 0, state: "idle" } });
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
      running = await transition(owner, request, bearer(token));
      expect(logs.text()).not.toContain(token);
      expect(logs.text()).not.toContain(request.gitContext.branch);
    } finally {
      logs.restore();
    }
    expect(running.status).toBe(200);
    expect(running.headers.get("set-cookie")).toBeNull();
    expect(await running.json()).toEqual({
      data: { revision: 1, state: "running", startedRequest: true },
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
      data: { revision: 2, state: "idle", startedRequest: false },
    });
    expect(
      await db.projectTimerRequest.findFirstOrThrow({ where: { requestKey: request.requestKey } }),
    ).toMatchObject({ gitCheckoutState: "named", gitBranch: request.gitContext.branch });
    expect(await db.projectTimerRequest.count()).toBe(2);

    const detachedStart = { ...start(owner, 2), gitContext: { state: "detached" } };
    const detached = await transition(owner, detachedStart, bearer(token));
    expect(await detached.json()).toEqual({
      data: { revision: 3, state: "running", startedRequest: true },
    });
    expect(
      await db.projectTimerRequest.findFirstOrThrow({
        where: { requestKey: detachedStart.requestKey },
      }),
    ).toMatchObject({ gitCheckoutState: "detached", gitBranch: null });
    const originalDuringLaterSession = await transition(owner, request, bearer(token));
    expect(await originalDuringLaterSession.json()).toEqual({
      data: { revision: 3, state: "running", startedRequest: false },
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
      data: { revision: 4, state: "idle", startedRequest: false },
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
