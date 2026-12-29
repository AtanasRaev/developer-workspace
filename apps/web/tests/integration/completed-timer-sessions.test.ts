import { randomUUID } from "node:crypto";
import { CompletedTimerSessionItem, type UpdateTimerInput } from "@devws/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as openAssociation } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/pull-request/[associationId]/route";
import * as association from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/pull-request/route";
import { PUT as setDetails } from "@/app/api/v1/workspaces/[id]/timer/details/route";
import {
  GET as readSession,
  PATCH as editSession,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/route";
import { POST as invoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { GET as listSessions } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/route";
import { GET as listPullRequests } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/pull-requests/route";
import { POST as changeRepository } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { POST as issueToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import {
  GET as readEntry,
  PATCH as correctEntry,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { GET as readTimer, PATCH as patchTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb } from "@/lib/db";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import {
  configureGitHubPilot,
  installation,
  mockGitHub,
  repository,
  token,
} from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const headers = { origin: BASE_URL, "content-type": "application/json" };
const originalName = "TestOwner/TestRepo";
const renamed = "TestOwner/Renamed";

beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => db.$disconnect());

async function owner(email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const project = await db.project.create({
    data: { workspaceId: id, name: "Synthetic work sessions", creationKey: randomUUID() },
  });
  return { id, userId, cookie, projectId: project.id };
}

type Target = Awaited<ReturnType<typeof owner>>;

function projectRequest(
  handler: Parameters<typeof apiRequest>[0],
  target: Target,
  endpoint: string,
  options: Parameters<typeof apiRequest>[2] = {},
) {
  return apiRequest(handler, `/workspaces/${target.id}/projects/${target.projectId}${endpoint}`, {
    cookie: target.cookie || undefined,
    headers,
    params: target,
    ...options,
  });
}

function timer(target: Target, input: UpdateTimerInput, bearer?: string) {
  return apiRequest(patchTimer, `/workspaces/${target.id}/timer?projectId=${target.projectId}`, {
    cookie: bearer ? undefined : target.cookie,
    params: { id: target.id },
    method: "PATCH",
    headers: bearer ? { ...headers, authorization: `Bearer ${bearer}` } : headers,
    body: JSON.stringify(input),
  });
}

async function start(target: Target, revision = 0, bearer?: string) {
  const requestKey = randomUUID();
  await responseData(
    await timer(
      target,
      {
        action: "start",
        revision,
        projectId: target.projectId,
        requestKey,
        ...(bearer
          ? { gitContext: { state: "named" as const, branch: "feature/<safe-text>" } }
          : {}),
      },
      bearer,
    ),
  );
  return requestKey;
}

async function moveRunningTimeBack(target: Target, seconds: number) {
  await db.$executeRaw`
    UPDATE "ProjectTimer"
    SET "runningSince" = "runningSince" - (${seconds} * interval '1 second'),
        "lastTransitionAt" = "lastTransitionAt" - (${seconds} * interval '1 second')
    WHERE "workspaceId" = ${target.id}::uuid
  `;
}

function stop(target: Target, revision: number) {
  return timer(target, { action: "stop", revision, requestKey: randomUUID() });
}

async function complete(target: Target) {
  await start(target);
  await moveRunningTimeBack(target, 10);
  await responseData(await stop(target, 1));
  return db.completedTimerSession.findFirstOrThrow({ where: { workspaceId: target.id } });
}

async function responseData(response: Response, status = 200) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return body.data;
}

async function failure(response: Response, status: number, detail?: string) {
  expect(response.status).toBe(status);
  if (detail) expect((await response.json()).error.details[0].code).toBe(detail);
}

function list(target: Target, cursor?: string, extraHeaders = {}) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return projectRequest(listSessions, target, `/completed-timer-sessions${query}`, {
    headers: extraHeaders,
  });
}

function detail(target: Target, sessionId: string, bearer?: string) {
  return projectRequest(readSession, target, `/completed-timer-sessions/${sessionId}`, {
    params: { ...target, sessionId },
    ...(bearer ? { cookie: undefined, headers: { authorization: `Bearer ${bearer}` } } : {}),
  });
}

async function listed(target: Target) {
  return CompletedTimerSessionItem.array().parse(await responseData(await list(target)));
}

function associationRequest(
  target: Target,
  sessionId: string,
  method: "POST" | "DELETE",
  payload: object,
  extraHeaders = {},
) {
  return projectRequest(
    association[method],
    target,
    `/completed-timer-sessions/${sessionId}/pull-request`,
    {
      method,
      params: { ...target, sessionId },
      body: JSON.stringify(payload),
      headers: { ...headers, ...extraHeaders },
    },
  );
}

function resolve(target: Target, sessionId: string, associationId: string) {
  return projectRequest(
    openAssociation,
    target,
    `/completed-timer-sessions/${sessionId}/pull-request/${associationId}`,
    {
      params: { ...target, sessionId, associationId },
    },
  );
}

async function expectDestination(response: Response, expected: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(expected);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
}

function select(target: Target, sessionId: string, input = selection()) {
  return associationRequest(target, sessionId, "POST", input);
}

function selection(number = 31, connectionRevision = 1) {
  return { number, connectionRevision, creationKey: randomUUID() };
}

function disconnect(target: Target, revision: number) {
  return projectRequest(changeRepository, target, "/github-repository", {
    method: "POST",
    body: JSON.stringify({ action: "disconnect", revision }),
  });
}

function archive(target: Target) {
  return projectRequest(patchProject, target, "", {
    method: "PATCH",
    body: JSON.stringify({ archive: true, revision: 0 }),
  });
}

async function configureConnection(target: Target) {
  configureGitHubPilot(target.id);
  const fingerprint = getGitHubPilot(target.id)!.fingerprint;
  await db.projectGitHubRepository.create({
    data: {
      workspaceId: target.id,
      projectId: target.projectId,
      binding: fingerprint,
      revision: 1,
      repositoryId: "44",
      name: originalName,
      url: `https://github.com/${originalName}`,
      verifiedAt: new Date(),
    },
  });
}

function provider({
  name = originalName,
  respond = (number: number) =>
    Response.json({
      number,
      state: "open",
      html_url: `https://github.com/${name}/pull/${number}`,
      base: { repo: { id: 44 } },
    }),
}: { name?: string; respond?: (number: number) => Response | Promise<Response> } = {}) {
  const permissions = { metadata: "read", pull_requests: "read" };
  const fetch = mockGitHub({
    installation: () => Response.json({ ...installation, permissions }),
    issue: () =>
      Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions,
        },
        { status: 201 },
      ),
    repositories: () => Response.json({ total_count: 1, repositories: [repository(name)] }),
  });
  const request = vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const prefix = `/repos/${name}/pulls/`;
    if (parsed.origin === "https://api.github.com" && parsed.pathname.startsWith(prefix)) {
      return respond(Number(parsed.pathname.slice(prefix.length)));
    }
    return fetch(url, init);
  });
  vi.stubGlobal("fetch", request);
  return request;
}

it("creates one session for concurrent browser and CLI stops, including retries, and preserves intervals and the start snapshot", async () => {
  const target = await owner();
  const issued = await projectRequest(issueToken, target, "/terminal-tokens", {
    method: "POST",
    body: JSON.stringify({ purpose: "TIMER", control: true }),
  });
  const { token: bearer } = await responseData(issued, 201);
  const requestKey = await start(target, 0, bearer);
  await moveRunningTimeBack(target, 15);
  await responseData(
    await timer(target, { action: "pause", revision: 1, requestKey: randomUUID() }),
  );
  await responseData(
    await timer(target, { action: "resume", revision: 2, requestKey: randomUUID() }),
  );
  // Use two disjoint synthetic intervals without real-time sleeps.
  await db.projectTimerSegment.updateMany({
    where: { workspaceId: target.id },
    data: { startsAt: new Date("2020-01-01T10:00:00Z"), endsAt: new Date("2020-01-01T10:01:00Z") },
  });
  await moveRunningTimeBack(target, 10);
  const browser = { action: "stop", revision: 3, requestKey: randomUUID() } as const;
  const cli = { ...browser, billable: false, requestKey: randomUUID() };
  const responses = await Promise.all([timer(target, browser), timer(target, cli, bearer)]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
  if (responses[0]!.ok) await responseData(await timer(target, browser));
  else
    expect(await responseData(await timer(target, cli, bearer))).toMatchObject({ replayed: true });

  const sessionRows = await db.completedTimerSession.findMany();
  expect(sessionRows).toHaveLength(1);
  expect(sessionRows[0]).toMatchObject({ startRequestKey: requestKey });
  const entries = await db.timeEntry.findMany({ orderBy: { startsAt: "asc" } });
  expect(entries.map((entry) => entry.completedSessionId)).toEqual([
    sessionRows[0]!.id,
    sessionRows[0]!.id,
  ]);
  await failure(await detail(target, sessionRows[0]!.id, bearer), 401);
  const workedSeconds = 60 + (+entries[1]!.endsAt - +entries[1]!.startsAt) / 1000;
  const pausedSeconds = (+entries[1]!.startsAt - +entries[0]!.endsAt) / 1000;
  const sessions = await listed(target);
  expect(sessions).toEqual([
    {
      id: sessionRows[0]!.id,
      task: null,
      description: null,
      revision: 0,
      startedAt: entries[0]!.startsAt.toISOString(),
      workedSeconds,
      pausedSeconds,
      stoppedAt: sessionRows[0]!.stoppedAt.toISOString(),
      gitContext: { state: "named", branch: "feature/<safe-text>" },
      pullRequest: null,
    },
  ]);
  expect(entries).toHaveLength(2);
  expect(entries.every((entry) => entry.billable === false)).toBe(true);
  expect(entries[0]!.endsAt.getTime()).toBeLessThan(entries[1]!.startsAt.getTime());
  const entry = entries[0]!;
  const read = await responseData(
    await projectRequest(readEntry, target, `/time-entries/${entry.id}`, {
      params: { ...target, entryId: entry.id },
    }),
  );
  expect(read.sessionId).toBe(sessionRows[0]!.id);
  const corrected = await responseData(
    await projectRequest(correctEntry, target, `/time-entries/${entry.id}`, {
      method: "PATCH",
      params: { ...target, entryId: entry.id },
      body: JSON.stringify({
        revision: 0,
        startsAt: "2020-01-01T10:00:00Z",
        endsAt: "2020-01-01T10:02:00Z",
      }),
    }),
  );
  expect(corrected.sessionId).toBe(sessionRows[0]!.id);
  expect(await listed(target)).toEqual([
    { ...sessions[0], workedSeconds: workedSeconds + 60, pausedSeconds: pausedSeconds - 60 },
  ]);
  expect(await responseData(await detail(target, sessionRows[0]!.id))).toMatchObject({
    workedSeconds: workedSeconds + 60,
    pausedSeconds: pausedSeconds - 60,
    intervals: [{ durationSeconds: 120 }, { durationSeconds: workedSeconds - 60 }],
  });
});

it("creates no session for a zero-work stop and rolls back a positive stop if session persistence fails", async () => {
  const target = await owner();
  await start(target);
  // Stop from a paused state with no segments, independent of the wall clock.
  await db.projectTimer.update({ where: { workspaceId: target.id }, data: { runningSince: null } });
  await responseData(await stop(target, 1));
  expect(await db.completedTimerSession.count()).toBe(0);
  expect(await db.timeEntry.count()).toBe(0);
  const startRequestKey = await start(target, 2);
  await moveRunningTimeBack(target, 10);
  await db.completedTimerSession.create({
    data: {
      workspaceId: target.id,
      projectId: target.projectId,
      startRequestKey,
      stoppedAt: new Date(),
    },
  });
  await failure(await stop(target, 3), 500);
  expect(await db.timeEntry.count()).toBe(0);
  expect(
    await db.projectTimer.findUniqueOrThrow({ where: { workspaceId: target.id } }),
  ).toMatchObject({ revision: 3, projectId: target.projectId });
  expect(await db.projectTimerRequest.count({ where: { action: "stop" } })).toBe(1);
});

it("bounds cursor pages by project and orders equal stop times without duplicates", async () => {
  const target = await owner();
  const other = await owner("second@example.com");
  const foreign = await complete(other);
  const at = new Date("2020-01-01T10:00:00Z");
  const receipts = Array.from({ length: 22 }, (_, inputRevision) => ({
    workspaceId: target.id,
    projectId: target.projectId,
    action: "start",
    inputRevision,
    requestKey: randomUUID(),
  }));
  await db.projectTimerRequest.createMany({ data: receipts });
  await db.completedTimerSession.createMany({
    data: receipts.map(({ requestKey }) => ({
      workspaceId: target.id,
      projectId: target.projectId,
      startRequestKey: requestKey,
      stoppedAt: at,
    })),
  });
  const first = await list(target);
  expect(first.status).toBe(200);
  const { data: page, pagination } = await first.json();
  const rest = await responseData(await list(target, pagination.nextCursor));
  expect(page).toHaveLength(20);
  const unknown = { startedAt: null, workedSeconds: null, pausedSeconds: null };
  expect(page[0]).not.toHaveProperty("workedSeconds");
  expect(await responseData(await detail(target, page[0].id))).toMatchObject({
    ...unknown,
    linked: false,
    intervals: [],
    pauses: [],
  });
  await failure(await detail(target, foreign.id), 404);
  await failure(await detail({ ...target, cookie: other.cookie }, page[0].id), 404);
  const sibling = await db.project.create({
    data: { workspaceId: target.id, creationKey: randomUUID(), name: "Other" },
  });
  await failure(await detail({ ...target, projectId: sibling.id }, page[0].id), 404);
  expect(rest).toHaveLength(2);
  const ids = [...page, ...rest].map(({ id }) => id);
  expect(ids).toEqual([...new Set(ids)].sort().reverse());
  await failure(
    await list(target, Buffer.from(foreign.id).toString("base64url")),
    400,
    "invalid_cursor",
  );
  await failure(await list({ ...target, cookie: other.cookie }), 404);
  await failure(
    await list({ ...target, cookie: "" }, undefined, { authorization: "Bearer token" }),
    401,
  );
});

it("replays creation offline after rename and disconnect, protects replacement from a stale removal, and offers history without a destination", async () => {
  const target = await owner();
  const session = await complete(target);
  await configureConnection(target);
  provider();
  const first = selection();
  const saved = await responseData(await select(target, session.id, first), 201);
  expect((await listed(target))[0]?.pullRequest).toEqual({
    id: saved.id,
    repositoryName: originalName,
    number: 31,
    canOpen: true,
    mergedAt: null,
    mergeStatus: null,
  });
  const prProvider = provider({ name: renamed });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    new URL(url).pathname === `/repos/${renamed}/pulls`
      ? Promise.resolve(
          Response.json([
            {
              number: 31,
              title: "Open before it closed",
              draft: false,
              state: "open",
              base: { repo: { id: 44 } },
            },
          ]),
        )
      : prProvider(url, init),
  );
  expect(
    (
      await responseData(
        await projectRequest(
          listPullRequests,
          target,
          "/github-repository/pull-requests?revision=1",
        ),
      )
    ).items[0].url,
  ).toBe(`https://github.com/${renamed}/pull/31`);
  expect((await db.projectGitHubRepository.findFirstOrThrow()).name).toBe(originalName);
  mockGitHub({
    repositories: () => Response.json({ total_count: 1, repositories: [repository(renamed)] }),
  });
  // The PR no longer needs to be open. Opening makes Metadata-only calls and no PR lookup.
  await expectDestination(
    await resolve(target, session.id, saved.id),
    `https://github.com/${renamed}/pull/31`,
  );
  expect((await listed(target))[0]?.pullRequest).toEqual({
    id: saved.id,
    repositoryName: originalName,
    number: 31,
    canOpen: true,
    mergedAt: null,
    mergeStatus: null,
  });
  await responseData(await disconnect(target, 1));
  expect((await listed(target))[0]?.pullRequest).toMatchObject({
    repositoryName: originalName,
    number: 31,
    canOpen: false,
  });
  const offline = vi.fn(() => {
    throw new Error("Provider must not be called");
  });
  vi.stubGlobal("fetch", offline);
  expect(await responseData(await select(target, session.id, first), 201)).toEqual(saved);
  await failure(
    await select(target, session.id, { ...first, number: 32 }),
    409,
    "link_creation_key_reused",
  );
  const removal = { associationId: saved.id };
  await responseData(await associationRequest(target, session.id, "DELETE", removal));
  await failure(await select(target, session.id, first), 409, "link_create_removed");
  await failure(await resolve(target, session.id, saved.id), 404);
  expect(offline).not.toHaveBeenCalled();

  mockGitHub();
  const { preview } = await responseData(
    await projectRequest(changeRepository, target, "/github-repository", {
      method: "POST",
      body: JSON.stringify({ action: "preview", revision: 2 }),
    }),
  );
  await responseData(
    await projectRequest(changeRepository, target, "/github-repository", {
      method: "POST",
      body: JSON.stringify({ action: "connect", revision: 2, confirmation: preview.confirmation }),
    }),
  );
  provider({ name: renamed });
  const replacement = await responseData(await select(target, session.id, selection(32, 3)), 201);
  expect((await listed(target))[0]?.pullRequest).toMatchObject({
    id: replacement.id,
    number: 32,
    repositoryName: renamed,
    canOpen: true,
  });
  expect((await db.projectGitHubRepository.findFirstOrThrow()).revision).toBe(3);
  await responseData(await associationRequest(target, session.id, "DELETE", removal));
  await responseData(await archive(target));
  await failure(
    await associationRequest(target, session.id, "DELETE", { associationId: replacement.id }),
    409,
    "github_archived",
  );
  expect((await listed(target))[0]?.pullRequest?.id).toBe(replacement.id);
  mockGitHub({
    repositories: () => Response.json({ total_count: 1, repositories: [repository(renamed)] }),
  });
  await expectDestination(
    await resolve(target, session.id, replacement.id),
    `https://github.com/${renamed}/pull/32`,
  );
});

it("keeps a merge marker on only the matching explicit link after disconnect and archive", async () => {
  const target = await owner();
  const otherOwner = await owner("other@example.com");
  const linked = await complete(target);
  const secondStart = await start(target, 2);
  await db.timeEntry.updateMany({
    where: { workspaceId: target.id },
    data: {
      startsAt: new Date("2020-01-01T10:00:00Z"),
      endsAt: new Date("2020-01-01T10:00:10Z"),
    },
  });
  await moveRunningTimeBack(target, 10);
  await responseData(await stop(target, 3));
  const unrelated = await db.completedTimerSession.findUniqueOrThrow({
    where: {
      workspaceId_startRequestKey: { workspaceId: target.id, startRequestKey: secondStart },
    },
  });
  await configureConnection(target);
  provider();
  await responseData(await select(target, linked.id, selection(31)), 201);
  await responseData(await select(target, unrelated.id, selection(32)), 201);

  const mergedAt = "2026-07-01T12:34:56.000Z";
  await db.gitHubPullRequestMerge.create({
    data: {
      workspaceId: target.id,
      projectId: target.projectId,
      repositoryId: "44",
      number: 31,
      mergedAt: new Date(mergedAt),
    },
  });
  await responseData(await disconnect(target, 1));
  await responseData(await archive(target));
  expect((await listed(target)).find((item) => item.id === linked.id)?.pullRequest).toMatchObject({
    canOpen: false,
    mergedAt: null,
    mergeStatus: "pending",
  });
  const [claim] = await db.$queryRaw<{ id: string; token: string }[]>`
    SELECT * FROM public.merge_outbox_claim()
  `;
  await db.$queryRaw`SELECT public.merge_outbox_process(${claim!.id}::uuid, ${claim!.token}::uuid)`;
  const items = await listed(target);
  expect(items.find((item) => item.id === linked.id)?.pullRequest).toMatchObject({
    canOpen: false,
    mergedAt,
    mergeStatus: "merged",
  });
  expect(items.find((item) => item.id === unrelated.id)?.pullRequest?.mergedAt).toBeNull();
  await failure(await list({ ...target, cookie: otherOwner.cookie }), 404);
  await failure(await list({ ...target, cookie: "" }), 401);
});

it("validates current authorization, provider identity and URL, and verified connection revision", async () => {
  const target = await owner();
  const other = await owner("second@example.com");
  const session = await complete(target);
  const foreign = await complete(other);
  await configureConnection(target);
  const request = provider();
  const input = selection();
  await failure(await select({ ...target, cookie: other.cookie }, session.id, input), 404);
  await failure(await select(target, foreign.id, input), 404);
  await failure(
    await associationRequest(target, session.id, "POST", input, {
      origin: "https://wrong.example",
    }),
    403,
  );
  await failure(
    await associationRequest({ ...target, cookie: "" }, session.id, "POST", input, {
      authorization: "Bearer token",
    }),
    401,
  );
  await failure(await select(target, session.id, selection(31, 0)), 409, "github_revision");
  expect(request).not.toHaveBeenCalled();

  for (const mismatch of [
    { base: { repo: { id: 45 } } },
    { html_url: "https://wrong.example" },
    { number: 32 },
  ]) {
    provider({
      respond: () =>
        Response.json({
          number: 31,
          state: "open",
          html_url: `https://github.com/${originalName}/pull/31`,
          base: { repo: { id: 44 } },
          ...mismatch,
        }),
    });
    await failure(await select(target, session.id, input), 503);
  }
  expect(await db.completedTimerSessionPullRequest.count()).toBe(0);
  provider();
  await responseData(await select(target, session.id, input), 201);
  const offline = vi.fn();
  vi.stubGlobal("fetch", offline);
  await failure(await select({ ...target, cookie: other.cookie }, session.id, input), 404);
  const savedLink = await db.completedTimerSessionPullRequest.findFirstOrThrow();
  await failure(await resolve({ ...target, cookie: other.cookie }, session.id, savedLink.id), 404);
  await failure(await resolve(target, foreign.id, savedLink.id), 404);
  expect(offline).not.toHaveBeenCalled();
});

it("does not redirect a saved link removed during verification or without verified access", async () => {
  const target = await owner();
  const session = await complete(target);
  await configureConnection(target);
  provider();
  const saved = await responseData(await select(target, session.id), 201);
  mockGitHub({ repositories: () => Response.json({ total_count: 0, repositories: [] }) });
  const accessLost = await resolve(target, session.id, saved.id);
  expect(accessLost.headers.get("location")).toBeNull();
  await failure(accessLost, 409, "github_pr_access_lost");
  mockGitHub({ repositories: () => new Response(null, { status: 503 }) });
  await failure(await resolve(target, session.id, saved.id), 503);

  let signalArrival!: () => void;
  const arrived = new Promise<void>((done) => {
    signalArrival = done;
  });
  let sendResponse!: (response: Response) => void;
  const held = new Promise<Response>((done) => {
    sendResponse = done;
  });
  mockGitHub({
    repositories: () => {
      signalArrival();
      return held;
    },
  });
  const attempt = resolve(target, session.id, saved.id);
  try {
    await arrived;
    await responseData(
      await associationRequest(target, session.id, "DELETE", { associationId: saved.id }),
    );
  } finally {
    sendResponse(Response.json({ total_count: 1, repositories: [repository(renamed)] }));
  }
  const response = await attempt;
  expect(response.headers.get("location")).toBeNull();
  await failure(response, 404);
});

it.each(["disconnect", "archive", "competing selection", "exact retry"] as const)(
  "rechecks the state after GitHub during a concurrent %s",
  async (change) => {
    const target = await owner();
    const session = await complete(target);
    await configureConnection(target);
    let signalArrival!: () => void;
    const arrived = new Promise<void>((resolve) => {
      signalArrival = resolve;
    });
    let sendResponse!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      sendResponse = resolve;
    });
    const mock = provider();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (new URL(url).pathname === `/repos/${originalName}/pulls/31` && !held) {
          held = true;
          signalArrival();
          return gate;
        }
        return mock(url, init);
      }),
    );
    let held = false;
    const input = selection();
    const attempt = select(target, session.id, input);
    let winner: unknown;
    try {
      await arrived;
      if (change === "disconnect") await responseData(await disconnect(target, 1));
      else if (change === "archive") await responseData(await archive(target));
      else
        winner = await responseData(
          await select(target, session.id, change === "exact retry" ? input : selection(32)),
          201,
        );
    } finally {
      sendResponse(
        Response.json({
          number: 31,
          state: "open",
          html_url: `https://github.com/${originalName}/pull/31`,
          base: { repo: { id: 44 } },
        }),
      );
    }
    if (change === "exact retry") expect(await responseData(await attempt, 201)).toEqual(winner);
    else
      await failure(
        await attempt,
        409,
        change === "disconnect"
          ? "github_connection_changed"
          : change === "archive"
            ? "github_archived"
            : "session_pr_exists",
      );
    expect(await db.completedTimerSessionPullRequest.count()).toBe(winner ? 1 : 0);
  },
);

it("refuses a managed owner before saving a session pull request", async () => {
  const target = await owner();
  const session = await complete(target);
  await configureConnection(target);
  provider({ name: "owner_org/Renamed" });
  await failure(await select(target, session.id), 409, "github_owner_unsupported");
  expect((await listed(target))[0]?.pullRequest).toBeNull();
});

it("links a paused CLI stop once and reads only the gaps between saved intervals", async () => {
  const target = await owner();
  const { token: bearer } = await responseData(
    await projectRequest(issueToken, target, "/terminal-tokens", {
      method: "POST",
      body: JSON.stringify({ purpose: "TIMER", control: true }),
    }),
    201,
  );
  const scope = { workspaceId: target.id, projectId: target.projectId };
  const task = await db.task.create({
    data: { ...scope, creationKey: randomUUID(), title: "Synthetic CLI task", type: "FEATURE" },
  });
  const details = { taskId: task.id, description: "Web only" };
  await failure(
    await timer(
      target,
      {
        action: "start",
        ...details,
        projectId: target.projectId,
        requestKey: randomUUID(),
        revision: 0,
        gitContext: { state: "detached" },
      },
      bearer,
    ),
    400,
  );
  const key = await start(target, 0, bearer);
  for (const token of [true, false]) {
    const response = await apiRequest(setDetails, `/workspaces/${target.id}/timer/details`, {
      params: { id: target.id },
      method: "PUT",
      cookie: token ? undefined : target.cookie,
      headers: token ? { ...headers, authorization: `Bearer ${bearer}` } : headers,
      body: JSON.stringify({ revision: 1, ...details }),
    });
    expect(response.status).toBe(token ? 401 : 200);
  }
  const current = await responseData(
    await apiRequest(readTimer, `/workspaces/${target.id}/timer?projectId=${target.projectId}`, {
      params: { id: target.id },
      headers: { authorization: `Bearer ${bearer}` },
    }),
  );
  expect(current).toMatchObject({ revision: 1, state: "running" });
  expect(JSON.stringify(current)).not.toMatch(/description|task|Web only/);
  const replay = await responseData(
    await timer(
      target,
      {
        action: "start",
        projectId: target.projectId,
        requestKey: key,
        revision: 0,
        gitContext: { state: "named", branch: "feature/<safe-text>" },
      },
      bearer,
    ),
  );
  expect(JSON.stringify(replay)).not.toMatch(/description|task|Web only/);
  const at = (minute: number) => new Date(Date.UTC(2025, 0, 1, 1, minute));
  await db.projectTimer.update({
    where: { workspaceId: target.id },
    data: { runningSince: null, lastTransitionAt: at(9), revision: 6 },
  });
  await db.projectTimerSegment.createMany({
    data: [7, 0, 3].map((minute) => ({ ...scope, startsAt: at(minute), endsAt: at(minute + 2) })),
  });
  const input = { action: "stop", revision: 6, billable: false, requestKey: randomUUID() } as const;
  for (const replayed of [false, true]) {
    const result = await responseData(await timer(target, input, bearer));
    expect(result).toMatchObject({ replayed, state: "idle" });
    expect(JSON.stringify(result)).not.toMatch(
      /serverNow|runningSince|recordedSeconds|description|task|Web only/,
    );
  }
  const [session] = await listed(target);
  const span = (start: number, end: number) => ({
    startsAt: at(start).toISOString().replace(".000Z", "Z"),
    endsAt: at(end).toISOString().replace(".000Z", "Z"),
    durationSeconds: (end - start) * 60,
  });
  const totals = { startedAt: at(0).toISOString(), workedSeconds: 360, pausedSeconds: 180 };
  const work = {
    revision: 0,
    task: { id: task.id, title: task.title, archived: false },
    description: details.description,
  };
  expect(session).toMatchObject({ ...totals, ...work });
  await failure(
    await projectRequest(
      editSession,
      { ...target, cookie: "" },
      `/completed-timer-sessions/${session!.id}`,
      {
        method: "PATCH",
        headers: { ...headers, authorization: `Bearer ${bearer}` },
        params: { ...target, sessionId: session!.id },
        body: JSON.stringify({ revision: 0, description: null }),
      },
    ),
    401,
  );
  const linkedEntries = await db.timeEntry.findMany({
    where: { completedSessionId: session!.id },
    orderBy: { startsAt: "asc" },
  });
  expect(session).not.toHaveProperty("canEditDetails");
  expect(await responseData(await detail(target, session!.id))).toEqual({
    canEditDetails: true,
    ...work,
    ...totals,
    id: session!.id,
    project: { id: target.projectId, color: null, icon: null, name: "Synthetic work sessions" },
    stoppedAt: session!.stoppedAt,
    linked: true,
    intervals: [0, 3, 7].map((start, index) => ({
      entryId: linkedEntries[index]!.id,
      ...span(start, start + 2),
      invoice: null,
      billable: false,
      amounts: [],
      hasMissingRate: false,
    })),
    pauses: [span(2, 3), span(5, 7)],
  });
  await db.project.update({
    where: { id: target.projectId },
    data: { color: "mint", icon: "orbit" },
  });
  const edited = await responseData(
    await projectRequest(editSession, target, `/completed-timer-sessions/${session!.id}`, {
      method: "PATCH",
      params: { ...target, sessionId: session!.id },
      body: JSON.stringify({ revision: 0, description: null }),
    }),
  );
  expect(edited.project).toEqual({
    id: target.projectId,
    name: "Synthetic work sessions",
    color: "mint",
    icon: "orbit",
  });
  await db.timeEntry.deleteMany({ where: { ...scope, startsAt: at(3) } });
  expect(await responseData(await detail(target, session!.id))).toMatchObject({
    workedSeconds: 240,
    project: { color: "mint", icon: "orbit" },
    pausedSeconds: 300,
    pauses: [span(2, 7)],
  });
  await db.timeEntry.deleteMany({ where: scope });
  expect(await responseData(await detail(target, session!.id))).toMatchObject({
    linked: false,
    intervals: [],
    pauses: [],
    workedSeconds: null,
  });
});

it("uses both saved prices after a rate change and preserves the invoice when billing changes", async () => {
  const target = await owner();
  const scope = { workspaceId: target.id, projectId: target.projectId };
  const { id: clientId } = await db.client.create({
    data: { workspaceId: target.id, name: "Session client" },
  });
  await db.project.update({ where: { id: target.projectId }, data: { clientId } });
  const at = (minute: number) => new Date(Date.UTC(2025, 0, 1, 1, minute));
  const rate = (revision: number, minute: number, amount: number) =>
    db.projectRate.create({
      data: { ...scope, revision, effectiveAt: at(minute), amount, currency: "EUR" },
    });
  await rate(1, 0, 20);
  await start(target);
  await rate(2, 30, 40);
  await db.projectTimer.update({
    where: { workspaceId: target.id },
    data: { runningSince: null, lastTransitionAt: at(60) },
  });
  await db.projectTimerSegment.create({ data: { ...scope, startsAt: at(0), endsAt: at(60) } });
  await responseData(
    await timer(target, { action: "stop", revision: 1, requestKey: randomUUID(), billable: true }),
  );
  const entry = await db.timeEntry.findFirstOrThrow({ where: scope });
  const sessionId = entry.completedSessionId!;
  await rate(3, 30, 100);
  const read = async () => responseData(await detail(target, sessionId));
  const saved = {
    entryId: entry.id,
    billable: true,
    hasMissingRate: false,
    amounts: [{ currency: "EUR", amount: "30.00" }],
  };
  expect((await read()).intervals).toMatchObject([saved]);
  const edit = (revision: number) =>
    projectRequest(editSession, target, `/completed-timer-sessions/${sessionId}`, {
      method: "PATCH",
      params: { ...target, sessionId },
      body: JSON.stringify({ revision, description: "Saved work" }),
    });
  const changed = await responseData(await edit(0));
  expect(changed).toMatchObject({
    canEditDetails: true,
    revision: 1,
    description: "Saved work",
    intervals: [saved],
    project: { color: null, icon: null },
  });
  await failure(
    await projectRequest(correctEntry, target, `/time-entries/${entry.id}`, {
      method: "PATCH",
      params: { ...target, entryId: entry.id },
      body: JSON.stringify({
        revision: 0,
        startsAt: "2025-01-01T01:00:00Z",
        endsAt: "2025-01-01T02:00:00Z",
        description: null,
      }),
    }),
    409,
    "session_entry_details",
  );
  await expect(
    db.timeEntry.update({ where: { id: entry.id }, data: { description: "Forbidden" } }),
  ).rejects.toThrow("TimeEntry_details_check");
  const draft = await responseData(
    await projectRequest(invoice, target, "/invoices", {
      method: "POST",
      body: JSON.stringify({ clientId, entryIds: [entry.id] }),
    }),
    201,
  );
  const lines = () => db.invoiceLine.findMany({ where: { invoiceId: draft.id } });
  const before = await lines();
  expect(before).toMatchObject([{ sourceEntryId: entry.id }]);
  for (const [revision, billable] of [false, true].entries()) {
    await responseData(
      await projectRequest(correctEntry, target, `/time-entries/${entry.id}`, {
        method: "PATCH",
        params: { ...target, entryId: entry.id },
        body: JSON.stringify({
          revision,
          billable,
          startsAt: "2025-01-01T01:00:00Z",
          endsAt: "2025-01-01T02:00:00Z",
        }),
      }),
    );
    expect((await read()).intervals).toMatchObject([
      billable ? saved : { billable: false, amounts: [] },
    ]);
    expect(await lines()).toEqual(before);
  }
  await db.project.update({ where: { id: target.projectId }, data: { archivedAt: new Date() } });
  expect((await read()).intervals).toMatchObject([saved]);
  await failure(await edit(1), 409);
});
