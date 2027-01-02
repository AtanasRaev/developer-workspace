import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ConnectionStatus, GitHubActivity } from "@devws/contracts";
import { GET } from "@/app/api/v1/workspaces/[id]/github-activity/route";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { transferTeamOwnership } from "@/modules/workspaces/members";
import { API_BASE_URL } from "../setup/api-request";
import { getDb } from "@/lib/db";
import { operationRequest } from "../setup/authorization-fixtures";
import { githubUser, issued, lookup, installation, role } from "../setup/github-app";
import {
  repository,
  branchInstallationPermissions,
  ciInstallationPermissions,
  configureGitHubPilot,
} from "../setup/github-pilot";
import { collaborator, teamConnection, teamProvider } from "../setup/github-team-items";
import { resetTestDatabase } from "../setup/reset-db";
import { captureLogs } from "../setup/logs";
import { createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
let owner: TestUser, member: TestUser, viewer: TestUser;
let personal: string, team: string, other: string;
let server: ReturnType<typeof teamProvider>;
const slots = db.projectGitHubRepository;
const from = "2026-10-24T22:00:00Z",
  to = "2026-10-25T23:00:00Z";
const day = "?from=" + from + "&to=" + to;
const actor = { __typename: "User", databaseId: githubUser.id };
const bot = { ...actor, __typename: "Bot" };
const stranger = { ...actor, databaseId: 99 };
const pageInfo = { hasNextPage: false };
const commit = (char: string, user: typeof actor | null = actor, committedDate = from) => ({
  oid: char.repeat(40),
  message: "First\nprivate",
  committedDate,
  author: { user },
});
const branch = { target: { history: { pageInfo, nodes: [commit("a")] } } };
const pull = {
  author: actor,
  number: 8,
  title: "Update",
  createdAt: "2026-10-25T00:01:00Z",
  mergedAt: "2026-10-25T22:59:59Z",
};
const answer = (databaseId = 44) => ({
  data: {
    repository: {
      databaseId,
      open: { totalCount: 7 },
      defaultBranchRef: branch,
      refs: { pageInfo, nodes: [branch] },
      pulls: { pageInfo, nodes: [pull] },
    },
  },
});
const rolePath = collaborator.replace("TestRepo", "Repo44");
const paths = () => server.calls.mock.calls.map(([url]) => new URL(url).pathname);
function activity(query = day, user = owner, id = personal, expected = user.userId) {
  return operationRequest(
    "getGitHubActivity",
    { params: { id }, cookie: user.cookie, query, headers: { "x-expected-user-id": expected } },
    false,
  );
}
function status(user = owner, id?: string, expected = user.userId) {
  return operationRequest(
    "getConnectionStatus",
    {
      cookie: user.cookie,
      query: id ? "?workspaceId=" + id : "",
      headers: { "x-expected-user-id": expected },
    },
    false,
  );
}
async function data(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  return body.data;
}
async function projects() {
  return GitHubActivity.parse(await data(await activity())).projects;
}
async function summary(user = owner, id?: string) {
  return ConnectionStatus.parse(await data(await status(user, id)));
}
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
async function project(workspaceId = personal, repoId = 44, age = 0) {
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: "Connected", creationKey: randomUUID(), updatedAt: ago(age) },
  });
  if (repoId) {
    const sharing =
      workspaceId === team
        ? {}
        : { sharingConfirmedBy: null, sharingConfirmedAt: null, sharingTextVersion: null };
    await slots.create({
      data: {
        ...teamConnection(workspaceId, projectId, owner.userId),
        ...sharing,
        repositoryId: String(repoId),
      },
    });
  }
  return projectId;
}
const change = (projectId: string, values: Parameters<typeof slots.updateMany>[0]["data"]) =>
  slots.updateMany({ where: { projectId }, data: values });
const lost = { accessLost: true, url: null, revision: 2, lossReason: "role_lost" };
async function device(user = owner, workspaceId = personal, age = 0, revoked = false) {
  const freshAt = ago(age);
  return db.herdrDevice.create({
    data: {
      workspaceId,
      userId: user.userId,
      name: "Synthetic",
      credentialDigest: randomBytes(32),
      createdAt: ago(age === 0 ? 600 : age + 2),
      ...(revoked
        ? { revokedAt: new Date() }
        : {
            freshAt,
            streamId: randomUUID(),
            streamStartedAt: freshAt,
            sequence: 1,
            lastReceiptAt: freshAt,
            needsBaseline: false,
          }),
    },
  });
}
beforeAll(async () => {
  await resetTestDatabase(db);
  const signIn = () => createSignedInUser(db, randomUUID() + "@example.com");
  owner = await signIn();
  member = await signIn();
  viewer = await signIn();
  const workspace = async (user: TestUser) =>
    (await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId, type: "PERSONAL" } })).id;
  personal = await workspace(owner);
  other = await workspace(member);
  team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
    { userId: viewer.userId, role: "VIEWER" },
  ]);
});
beforeEach(async () => {
  await db.rateLimit.deleteMany();
  await db.gitHubPause.deleteMany();
  await db.project.deleteMany();
  await db.herdrDevice.deleteMany();
  server = teamProvider();
  // Each token selects one repository, even when requests use different signals.
  server.installationAuth.clear();
  const selected = new Map<string, ReturnType<typeof repository>>();
  const scoped = (init: RequestInit) =>
    selected.get(new Headers(init.headers).get("authorization")!)!;
  server.handlers[lookup[1]!] = (_, init) => {
    const {
      repository_ids: [id],
      permissions,
    } = JSON.parse(String(init.body));
    const repo = repository("TestOwner/Repo" + id, { id });
    const token = randomUUID();
    server.installationAuth.add("Bearer " + token);
    selected.set("Bearer " + token, repo);
    return Response.json({ ...issued, token, permissions, repositories: [repo] }, { status: 201 });
  };
  server.handlers[lookup[2]!] = (_, init) =>
    Response.json({ total_count: 1, repositories: [scoped(init)] });
  server.handlers[rolePath] = () => Response.json(role);
  server.handlers["/graphql"] = (_, init) => Response.json(answer(scoped(init).id));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("reads the UTC day once across branches and counts scoped REST calls separately", async () => {
  const projectId = await project();
  const otherBranch = {
    target: {
      history: {
        pageInfo: { hasNextPage: true },
        nodes: [
          commit("a"),
          commit("b", stranger),
          commit("c", null),
          commit("d", bot),
          commit("e", actor, to),
          commit("f", actor, "2026-10-24T21:59:59Z"),
        ],
      },
    },
  };
  const result = answer();
  result.data.repository.refs = { pageInfo: { hasNextPage: true }, nodes: [otherBranch] };
  result.data.repository.pulls = {
    pageInfo: { hasNextPage: true },
    nodes: [pull, { ...pull, author: stranger }, { ...pull, author: bot }],
  };
  server.handlers["/graphql"] = () => Response.json(result);
  const base = "https://github.com/TestOwner/Repo44";
  expect(await projects()).toEqual([
    {
      projectId,
      status: "read",
      openPullRequests: 7,
      incomplete: ["branches", "history", "unlinked", "pull_requests"],
      events: [
        {
          type: "commit",
          shortId: "aaaaaaa",
          subject: "First",
          time: from,
          url: base + "/commit/" + "a".repeat(40),
        },
        { type: "opened", number: 8, title: "Update", time: pull.createdAt, url: base + "/pull/8" },
        { type: "merged", number: 8, title: "Update", time: pull.mergedAt, url: base + "/pull/8" },
      ],
    },
  ]);
  expect(paths()).toEqual([...lookup.slice(0, 3), "/graphql", "/installation/token"]);
  const bodies = server.calls.mock.calls.map(
    ([, init]) => init.body && JSON.parse(String(init.body)),
  );
  expect(bodies[1]).toEqual({ repository_ids: [44], permissions: branchInstallationPermissions });
  expect(bodies[3].variables).toEqual({ owner: "TestOwner", name: "Repo44", from, to });
});
it("reads the latest 20, isolates one bad answer and limits concurrent queries", async () => {
  const oldest = await project(personal, 100, 500);
  for (let i = 0; i < 20; i++) await project(personal, 44 + i, i);
  let active = 0,
    peak = 0;
  const read = server.handlers["/graphql"]!;
  server.handlers["/graphql"] = async (url, init) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active--;
    if (JSON.parse(String(init.body)).variables.name === "Repo44")
      return Response.json(answer(999));
    return read(url, init);
  };
  const rows = await projects();
  expect(rows).toHaveLength(21);
  expect(rows.at(-1)).toEqual({ projectId: oldest, status: "not_read" });
  expect(rows.filter((r) => r.status === "read")).toHaveLength(19);
  expect(rows[0]).toMatchObject({ status: "unavailable" });
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(3);
  expect(paths().filter((p) => p === "/graphql")).toHaveLength(20);
  expect(paths().filter((p) => p !== "/graphql")).toHaveLength(80);
  expect(paths().filter((p) => p === "/installation/token")).toHaveLength(20);
});
it("checks a stale role and records confirmed loss without reading activity", async () => {
  const projectId = await project();
  await change(projectId, { verifiedAt: ago(601) });
  server.handlers[rolePath] = () => Response.json({ ...role, permission: "read" });
  expect(await projects()).toEqual([{ projectId, status: "needs_attention" }]);
  expect(paths()).toEqual([...lookup.slice(0, 4), rolePath, "/installation/token"]);
  expect(await slots.findFirstOrThrow()).toMatchObject(lost);
});
it("rechecks the connector before a stale read and does not repeat an expired query", async () => {
  const projectId = await project();
  await change(projectId, { verifiedAt: ago(601) });
  server.handlers["/graphql"] = async () => {
    await change(projectId, { recheckAt: new Date() });
    return Response.json(answer());
  };
  expect(await projects()).toEqual([{ projectId, status: "unavailable" }]);
  expect(paths().filter((path) => path === "/graphql")).toHaveLength(1);
  expect(paths()).toHaveLength(11);
});
const missingContents = () =>
  Response.json({
    ...installation,
    permissions: { metadata: "read", pull_requests: "read" },
  });
const fullCheck = [...lookup.slice(0, 4), rolePath, "/installation/token"];
function branches(projectId: string) {
  return operationRequest(
    "listGitHubBranches",
    {
      params: { id: personal, projectId },
      cookie: owner.cookie,
      query: "?revision=1",
    },
    false,
  );
}
it.each(["activity", "branches"])(
  "checks a new missing grant once for %s without an event",
  async (kind) => {
    const projectId = await project();
    await change(projectId, { verifiedAt: ago(580) });
    server.handlers[lookup[0]!] = missingContents;
    async function read() {
      if (kind === "activity") {
        expect(await projects()).toEqual([{ projectId, status: "no_permission" }]);
      } else {
        const response = await branches(projectId);
        expect(response.status).toBe(409);
        expect((await response.json()).error.details[0].code).toBe("github_branch_permission");
      }
    }
    await read();
    expect((await summary()).github.connections[0]).toMatchObject({
      state: "problem",
      reason: "permission_missing",
    });
    expect(paths()).toEqual([lookup[0], ...fullCheck]);
    const saved = await slots.findFirstOrThrow();
    expect(saved).toMatchObject({
      revision: 1,
      permissionsRevision: 1,
      listPermissions: 1,
      accessLost: false,
    });
    server.calls.mockClear();
    await read();
    expect(paths()).toEqual(kind === "activity" ? [] : [lookup[0]]);
    expect(await slots.findFirstOrThrow()).toEqual(saved);
  },
);

it.each([
  ["getGitHubCiStatus", "checks", "github_ci_permission", 23],
  ["listGitHubIssues", "issues", "github_issue_permission", 27],
] as const)(
  "detects the loss of Contents after %s already lacks %s",
  async (operation, first, code, mask) => {
    const projectId = await project();
    await change(projectId, { listPermissions: 31 });
    const permissions: Record<string, string> = { ...ciInstallationPermissions };
    server.handlers[lookup[0]!] = () => Response.json({ ...installation, permissions });
    async function read() {
      server.calls.mockClear();
      const query = operation === "getGitHubCiStatus" ? "&sha=" + "a".repeat(40) : "";
      const response = await operationRequest(
        operation,
        { params: { id: personal, projectId }, cookie: owner.cookie, query: "?revision=1" + query },
        false,
      );
      expect(response.status).toBe(409);
      expect((await response.json()).error.details[0].code).toBe(code);
    }
    delete permissions[first];
    await read();
    expect(paths()).toEqual([lookup[0], ...fullCheck]);
    expect((await slots.findFirstOrThrow()).listPermissions).toBe(mask);
    expect((await summary()).github.connections[0]?.state).toBe("works");

    delete permissions.contents;
    await read();
    expect((await summary()).github.connections[0]?.state).toBe("problem");
    expect(paths()).toEqual([lookup[0], ...fullCheck]);
    const saved = await slots.findFirstOrThrow();
    expect(saved.listPermissions).toBe(mask - 2);

    await read();
    expect(paths()).toEqual([lookup[0]]);
    expect(await slots.findFirstOrThrow()).toEqual(saved);
  },
);

it("confirms a missing activity grant even if access expires during the lookup", async () => {
  const projectId = await project();
  server.handlers[lookup[0]!] = async () => {
    await change(projectId, { verifiedAt: ago(601) });
    server.handlers[lookup[0]!] = missingContents;
    return missingContents();
  };
  expect(await projects()).toEqual([{ projectId, status: "no_permission" }]);
  expect((await summary()).github.connections[0]?.state).toBe("problem");
  expect(paths()).toEqual([lookup[0], ...fullCheck]);
});

it("checks each project of one installation only when its list is read", async () => {
  const first = await project();
  const second = await project(personal, 45);
  server.handlers[lookup[0]!] = missingContents;
  server.handlers[collaborator.replace("TestRepo", "Repo45")] = () => Response.json(role);
  expect((await branches(first)).status).toBe(409);
  expect((await summary()).github.connections).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ projectId: first, state: "problem" }),
      expect.objectContaining({ projectId: second, state: "works" }),
    ]),
  );
  expect((await branches(second)).status).toBe(409);
  expect((await summary()).github.problems).toBe(2);
});

it.each(["restored", "unavailable"])(
  "withholds activity when the grant check is %s",
  async (result) => {
    const projectId = await project();
    const before = await slots.findFirstOrThrow();
    const original = server.handlers[lookup[0]!]!;
    server.handlers[lookup[0]!] = () => {
      server.handlers[lookup[0]!] =
        result === "restored" ? original : () => new Response(null, { status: 502 });
      return missingContents();
    };
    expect(await projects()).toEqual([{ projectId, status: "unavailable" }]);
    expect((await summary()).github.connections[0]?.state).toBe("works");
    if (result === "unavailable") {
      expect(await slots.findFirstOrThrow()).toEqual(before);
      expect(paths()).toEqual([lookup[0], lookup[0]]);
    } else {
      expect(paths()).toEqual([lookup[0], ...fullCheck]);
      expect(await projects()).toMatchObject([{ projectId, status: "read" }]);
    }
  },
);

it("discards earlier success after access loss or a revision change during another read", async () => {
  const first = await project(),
    second = await project(personal, 45),
    third = await project(personal, 46);
  const read = server.handlers["/graphql"]!;
  server.handlers["/graphql"] = async (url, init) => {
    if (JSON.parse(String(init.body)).variables.name === "Repo46") {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await change(first, lost);
      await change(second, { revision: 2, permissionsRevision: 2 });
    }
    return read(url, init);
  };
  expect(await projects()).toEqual(
    expect.arrayContaining([
      { projectId: first, status: "needs_attention" },
      { projectId: second, status: "needs_attention" },
      expect.objectContaining({ projectId: third, status: "read" }),
    ]),
  );
});
it("checks session, account, membership, day length and user limit before GitHub", async () => {
  await project(personal, 0);
  const archived = await project();
  await db.project.update({ where: { id: archived }, data: { archivedAt: new Date() } });
  await project(team);
  for (const op of ["getConnectionStatus", "getGitHubActivity"]) {
    expect(
      (
        await operationRequest(
          op,
          { params: { id: personal }, query: op === "getGitHubActivity" ? day : "" },
          false,
        )
      ).status,
    ).toBe(401);
  }
  expect((await activity(day, owner, personal, viewer.userId)).status).toBe(401);
  expect((await status(owner, personal, viewer.userId)).status).toBe(401);
  for (const user of [member, viewer]) {
    expect((await activity(day, user, team)).status).toBe(403);
    expect((await status(user, personal)).status).toBe(404);
  }
  expect((await activity(day, owner, team)).status).toBe(404);
  expect((await activity(day, owner, other)).status).toBe(404);
  for (const query of [
    day.replace(to, "2026-10-25T23:00:01Z"),
    day.replace(to, from),
    day + "&from=" + from,
    day.replace("Z", ""),
  ]) {
    expect((await activity(query)).status).toBe(400);
  }
  expect(await projects()).toEqual([]);
  expect(await data(await activity("?from=2026-03-28T23:00:00Z&to=2026-03-29T22:00:00Z"))).toEqual({
    projects: [],
  });
  expect(await projects()).toEqual([]);
  // The UTC minute can change during the previous calls.
  let last = 200;
  for (let i = 0; i < 4 && last === 200; i++) last = (await activity()).status;
  expect(last).toBe(429);
  expect(paths()).toEqual([]);
});
it("respects installation pauses, GraphQL exhaustion and low remaining capacity", async () => {
  const projectId = await project();
  const skipped = [{ projectId, status: "not_read" }];
  await db.gitHubPause.create({ data: { key: "11|22", deadline: ago(-120), count: 1 } });
  expect(await projects()).toEqual(skipped);
  await db.gitHubPause.deleteMany();
  await db.rateLimit.create({
    data: { key: "github|graphql|11|22", lastRequest: BigInt(Date.now() + 120000), count: 1 },
  });
  expect(await projects()).toEqual(skipped);
  expect(paths()).toEqual([]);
  await db.rateLimit.deleteMany();
  server.handlers[lookup[0]!] = () =>
    Response.json(
      { ...installation, permissions: branchInstallationPermissions },
      { headers: { "x-ratelimit-remaining": "20" } },
    );
  expect(await projects()).toEqual(skipped);
  expect(await projects()).toEqual(skipped);
  expect(paths()).toEqual([lookup[0]]);
});
it.each([
  [lookup[0]!, "token", 0],
  [lookup[2]!, "query", 1],
] as const)(
  "checks both shared stops after %s before the next %s",
  async (path, _, issuedBeforeStop) => {
    const projectId = await project();
    const original = server.handlers[path]!;
    const query = server.handlers["/graphql"]!;
    for (const stop of ["reserve", "graphql"]) {
      await db.rateLimit.deleteMany();
      server.calls.mockClear();
      let secondTab: GitHubActivity["projects"] | undefined;
      server.handlers[path] = async (url, init) => {
        server.handlers[path] = original;
        const response = await original(url, init);
        if (stop === "reserve") {
          server.handlers["/graphql"] = () =>
            Response.json(answer(), { headers: { "x-ratelimit-remaining": "1" } });
          secondTab = await projects();
          server.handlers["/graphql"] = query;
        } else {
          await db.rateLimit.create({
            data: {
              key: "github|graphql|11|22",
              lastRequest: BigInt(Date.now() + 120000),
              count: 1,
            },
          });
        }
        return response;
      };
      expect(await projects()).toEqual([{ projectId, status: "not_read" }]);
      if (stop === "reserve") expect(secondTab).toMatchObject([{ status: "read" }]);
      const completed = stop === "reserve" ? 1 : 0;
      expect(paths().filter((p) => p === lookup[1])).toHaveLength(completed + issuedBeforeStop);
      expect(paths().filter((p) => p === "/graphql")).toHaveLength(completed);
      expect(paths().filter((p) => p === "/installation/token")).toHaveLength(
        completed + issuedBeforeStop,
      );
    }
  },
);

async function requestProjects(client: AbortController) {
  const request = new Request(API_BASE_URL + "/workspaces/" + personal + "/github-activity" + day, {
    headers: { cookie: owner.cookie },
    signal: client.signal,
  });
  return GitHubActivity.parse(
    await data(await GET(request, { params: Promise.resolve({ id: personal }) })),
  ).projects;
}

it("stops new calls when the client closes and still revokes every issued token", async () => {
  for (let i = 0; i < 6; i++) await project(personal, 44 + i);
  const client = new AbortController();
  let callsAtClose = 0;
  let cancelled = false;
  server.handlers["/graphql"] = (_, init) => {
    callsAtClose = paths().length;
    client.abort();
    cancelled = init.signal!.aborted;
    init.signal!.throwIfAborted();
    return Response.json(answer());
  };
  const cleanups: AbortSignal[] = [];
  server.handlers["/installation/token"] = (_, init) => {
    cleanups.push(init.signal!);
    return new Response(null, { status: 204 });
  };
  const result = await requestProjects(client);
  expect(cancelled).toBe(true);
  expect(result.map((row) => row.status)).toEqual(Array(6).fill("not_read"));
  const issued = paths().filter((p) => p === lookup[1]).length;
  expect(issued).toBeGreaterThan(0);
  expect(paths().slice(callsAtClose)).toEqual(Array(issued).fill("/installation/token"));
  expect(cleanups).toHaveLength(issued);
  expect(cleanups.every((signal) => !signal.aborted)).toBe(true);
});

it("revokes delayed tokens when the client closes at the first query", async () => {
  for (let i = 0; i < 6; i++) await project(personal, 44 + i);
  const client = new AbortController();
  const mint = server.handlers[lookup[1]!]!;
  let releaseFirst!: () => void;
  const allIssued = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const closed = new Promise<void>((resolve) =>
    client.signal.addEventListener("abort", () => resolve()),
  );
  let count = 0;
  server.handlers[lookup[1]!] = async (url, init) => {
    const response = await mint(url, init);
    const index = ++count;
    if (index === 3) releaseFirst();
    await (index === 1 ? allIssued : closed);
    init.signal!.throwIfAborted();
    return response;
  };
  server.handlers["/graphql"] = (_, init) => {
    client.abort();
    init.signal!.throwIfAborted();
    return Response.json(answer());
  };
  expect((await requestProjects(client)).map((row) => row.status)).toEqual(
    Array(6).fill("not_read"),
  );
  expect(count).toBe(3);
  expect(paths().filter((p) => p === lookup[2])).toHaveLength(1);
  const revoked = server.calls.mock.calls
    .filter(([url]) => url.endsWith("/installation/token"))
    .map(([, init]) => new Headers(init.headers).get("authorization"));
  expect(revoked).toHaveLength(3);
  expect(revoked.every((auth) => server.installationAuth.has(auth!))).toBe(true);
  expect(new Set(revoked).size).toBe(3);
});

it.each(["body", "deadline"])(
  "revokes a token after cancellation during the token %s",
  async (stage) => {
    const projectId = await project();
    const client = new AbortController();
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 8000 ? deadline.signal : timeout(ms),
    );
    const mint = server.handlers[lookup[1]!]!;
    server.handlers[lookup[1]!] = async (url, init) => {
      const response = await mint(url, init);
      if (stage === "deadline") {
        deadline.abort();
        init.signal!.throwIfAborted();
        return response;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 1));
          },
          pull(controller) {
            client.abort();
            init.signal!.throwIfAborted();
            controller.enqueue(bytes.slice(1));
            controller.close();
          },
        }),
        { status: 201 },
      );
    };
    expect(await requestProjects(client)).toEqual([{ projectId, status: "not_read" }]);
    expect(paths()).toEqual([lookup[0], lookup[1], "/installation/token"]);
  },
);

it("keeps fast results and revokes tokens when a slow query times out", async () => {
  const slow = await project(),
    fast = await project(personal, 45);
  const original = server.handlers["/graphql"]!;
  server.handlers["/graphql"] = (url, init) => {
    if (JSON.parse(String(init.body)).variables.name === "Repo44")
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error("timeout"))),
      );
    return original(url, init);
  };
  const rows = await projects();
  expect(rows).toEqual(
    expect.arrayContaining([
      { projectId: slow, status: "unavailable" },
      expect.objectContaining({ projectId: fast, status: "read" }),
    ]),
  );
  expect(paths().filter((p) => p === "/installation/token")).toHaveLength(2);
}, 15000);
it("reports empty status, recent checks, stale checks and only the caller's devices without GitHub", async () => {
  expect(await summary()).toEqual({
    github: {
      total: 0,
      problems: 0,
      unknown: 0,
      checkableUnknown: 0,
      oldestCheckAt: null,
      connections: [],
    },
    herdr: { total: 0, online: 0, devices: [] },
  });
  const first = await project(),
    second = await project(personal, 45);
  const before = ago(70);
  await change(first, { verifiedAt: before });
  const archived = await project(personal, 46);
  await db.project.update({ where: { id: archived }, data: { archivedAt: new Date() } });
  const online = await device(),
    offline = await device(owner, personal, 91);
  const revoked = await device(owner, personal, 0, true);
  await device(member, other);
  const saved = await summary();
  expect(saved.github).toMatchObject({
    total: 2,
    problems: 0,
    unknown: 0,
    oldestCheckAt: before.toISOString(),
  });
  expect(saved.github.connections.map((c) => c.state)).toEqual(["works", "works"]);
  expect(saved.herdr.devices.map((d) => d.id)).not.toContain(revoked.id);
  expect(saved.herdr.devices).toHaveLength(2);
  expect(saved.herdr).toEqual({
    total: 2,
    online: 1,
    devices: expect.arrayContaining([
      {
        id: online.id,
        name: online.name,
        lastHeartbeatAt: online.freshAt!.toISOString(),
        online: true,
      },
      {
        id: offline.id,
        name: offline.name,
        lastHeartbeatAt: offline.freshAt!.toISOString(),
        online: false,
      },
    ]),
  });
  await change(first, { ...lost, recheckAt: new Date() });
  await change(second, { verifiedAt: ago(25 * 3600) });
  expect((await summary(owner, personal)).github).toMatchObject({
    total: 2,
    problems: 1,
    unknown: 1,
    oldestCheckAt: null,
    connections: expect.arrayContaining([
      expect.objectContaining({
        projectId: first,
        state: "problem",
        reason: "role_lost",
        verifiedAt: before.toISOString(),
      }),
      expect.objectContaining({ projectId: second, state: "unknown" }),
    ]),
  });
  expect(paths()).toEqual([]);
});
it.each([9 * 60, 23 * 3600, 25 * 3600])(
  "uses the last successful check from %i seconds ago unless invalidated",
  async (age) => {
    const verifiedAt = ago(age);
    for (const listPermissions of [3, 1, 2]) {
      const projectId = await project(personal, 44 + listPermissions);
      for (const invalidated of [false, true]) {
        await change(projectId, {
          listPermissions,
          verifiedAt,
          recheckAt: invalidated ? ago(1) : new Date(verifiedAt.getTime() - 1000),
        });
        const current = !invalidated && age <= 24 * 3600;
        const missing = listPermissions !== 3;
        const { github } = await summary();
        expect(github.connections).toMatchObject([
          {
            projectId,
            verifiedAt: verifiedAt.toISOString(),
            canCheck: true,
            state: !current ? "unknown" : missing ? "problem" : "works",
            reason: current && missing ? "permission_missing" : null,
          },
        ]);
        expect(github).toMatchObject({
          problems: current && missing ? 1 : 0,
          unknown: current ? 0 : 1,
          checkableUnknown: current ? 0 : 1,
          oldestCheckAt: current && !missing ? verifiedAt.toISOString() : null,
        });
      }
      await db.project.delete({ where: { id: projectId } });
    }
    expect(paths()).toEqual([]);
  },
);

it("uses the repository check action for the Team connector and after ownership changes", async () => {
  const projectId = await project(team);
  await change(projectId, { verifiedAt: ago(25 * 3600) });
  for (const user of [owner, member, viewer]) {
    const { github } = await summary(user, team);
    expect(github).toMatchObject({
      unknown: 1,
      checkableUnknown: user === owner ? 1 : 0,
      connections: [{ projectId, state: "unknown", canCheck: user === owner }],
    });
  }
  const transfer = async (from: TestUser, to: TestUser) => {
    const { id: sessionId } = await db.session.findFirstOrThrow({ where: { userId: from.userId } });
    const { membershipVersion } = await db.workspaceMember.findFirstOrThrow({
      where: { workspaceId: team, userId: to.userId },
    });
    await transferTeamOwnership({ userId: from.userId, authMethod: "session", sessionId }, team, {
      userId: to.userId,
      membershipVersion,
    });
  };
  await transfer(owner, member);
  try {
    for (const user of [member, owner]) {
      expect((await summary(user, team)).github.connections).toMatchObject([
        { projectId, state: "problem", reason: "owner_changed", canCheck: false },
      ]);
    }
    await change(projectId, { verifiedAt: ago(10), listPermissions: 1 });
  } finally {
    await transfer(member, owner);
  }
  expect((await summary(owner, team)).github.connections).toMatchObject([
    { projectId, state: "unknown", reason: null, canCheck: true },
  ]);
  expect(paths()).toEqual([]);
});

it("includes a checkable Personal pilot without a grant snapshot in unknown", async () => {
  configureGitHubPilot(personal);
  const projectId = await project(personal, 0);
  await slots.create({
    data: {
      workspaceId: personal,
      projectId,
      revision: 1,
      binding: getGitHubPilot(personal)!.fingerprint,
      repositoryId: "44",
      name: "TestOwner/Repo",
      url: "https://github.com/TestOwner/Repo",
      verifiedAt: ago(60),
    },
  });
  expect((await summary()).github).toMatchObject({
    unknown: 1,
    checkableUnknown: 1,
    connections: [{ projectId, state: "unknown", canCheck: true }],
  });
  expect(paths()).toEqual([]);
});

it("keeps the project repository key through checks and changes it on replacement", async () => {
  const projectId = await project();
  expect((await summary()).github.connections[0]?.repositoryKey).toBeUndefined();
  const key = async () => (await summary(owner, personal)).github.connections[0]?.repositoryKey;
  const initial = await key();
  expect(initial).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  await change(projectId, { verifiedAt: ago(10), listPermissions: 1 });
  expect(await key()).toBe(initial);
  await change(projectId, {
    binding: null,
    repositoryId: null,
    name: null,
    url: null,
    verifiedAt: null,
    revision: 2,
  });
  await change(projectId, {
    ...teamConnection(personal, projectId, owner.userId),
    sharingConfirmedBy: null,
    sharingConfirmedAt: null,
    sharingTextVersion: null,
    repositoryId: "98",
    revision: 3,
  });
  const replacement = await key();
  expect(replacement).toBeDefined();
  expect(replacement).not.toBe(initial);
  await change(projectId, { ...lost, revision: 4 });
  expect(await key()).toBeUndefined();
});

it("applies Team redaction to Members and Viewers across workspaces", async () => {
  const projectId = await project(team);
  await change(projectId, lost);
  await project();
  await device();
  for (const user of [viewer, member]) {
    for (const id of [undefined, team]) {
      const result = await summary(user, id);
      expect(result.github.connections).toEqual([
        {
          workspaceId: team,
          projectId,
          name: "Connected",
          icon: null,
          color: null,
          state: "problem",
          reason: "access_denied",
          canCheck: false,
          verifiedAt: expect.any(String),
        },
      ]);
      expect(result.herdr.total).toBe(0);
    }
  }
  expect((await summary(owner)).github.total).toBe(2);
  expect((await summary(owner, team)).github.connections[0]?.reason).toBe("role_lost");
  expect((await summary(owner, team)).herdr.total).toBe(0);
  expect(paths()).toEqual([]);
});
it("counts problems, online devices and the oldest working check outside the lists", async () => {
  const hidden = await project(personal, 120, 600);
  const before = ago(200);
  await change(hidden, { verifiedAt: before });
  await change(await project(personal, 121, 601), lost);
  await change(await project(personal, 122, 602), { verifiedAt: ago(25 * 3600) });
  const hiddenDevice = await device();
  await device(owner, personal, 1, true);
  for (let i = 0; i < 50; i++) {
    await project(personal, 44 + i, i);
    await device(owner, personal, 91);
  }
  const result = await summary();
  expect(result.github).toMatchObject({
    total: 53,
    unknown: 1,
    checkableUnknown: 1,
    problems: 1,
    oldestCheckAt: before.toISOString(),
  });
  expect(result.github.connections).toHaveLength(50);
  expect(result.github.connections.every((c) => c.state === "works")).toBe(true);
  expect(result.herdr).toMatchObject({ total: 51, online: 1 });
  expect(result.herdr.devices).toHaveLength(50);
  expect(result.herdr.devices.map((item) => item.id)).not.toContain(hiddenDevice.id);
  expect(paths()).toEqual([]);
});
it("discards private GraphQL errors and stops requests on a secondary limit", async () => {
  const projectId = await project();
  const logs = captureLogs();
  server.handlers["/graphql"] = () =>
    Response.json({ ...answer(), errors: [{ message: "secondary rate limit private-text" }] });
  expect(await projects()).toEqual([{ projectId, status: "not_read" }]);
  expect(await projects()).toEqual([{ projectId, status: "not_read" }]);
  expect(paths()).toEqual([...lookup.slice(0, 3), "/graphql", "/installation/token"]);
  expect(logs.text()).not.toContain("private-text");
  expect(logs.text()).not.toContain("TestOwner");
  logs.restore();
});
it("rejects a session that ends during the read", async () => {
  const account = await createSignedInUser(db, randomUUID() + "@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: account.userId, type: "PERSONAL" },
  });
  const projectId = await project(id, 0);
  await slots.create({
    data: {
      ...teamConnection(id, projectId, account.userId),
      sharingConfirmedBy: null,
      sharingConfirmedAt: null,
      sharingTextVersion: null,
    },
  });
  server.handlers["/graphql"] = async () => {
    await db.session.deleteMany({ where: { userId: account.userId } });
    return Response.json(answer());
  };
  expect((await activity(day, account, id)).status).toBe(401);
  expect(paths().at(-1)).toBe("/installation/token");
});
it("uses the current saved permission snapshot and reports a changed binding", async () => {
  const projectId = await project();
  await change(projectId, { listPermissions: 1 });
  expect(await projects()).toEqual([{ projectId, status: "no_permission" }]);
  expect((await summary()).github.connections[0]).toMatchObject({
    state: "problem",
    reason: "permission_missing",
  });
  await change(projectId, { verifiedAt: ago(25 * 3600) });
  vi.stubEnv("GITHUB_APP_ID", "");
  expect((await summary()).github.connections[0]).toMatchObject({
    state: "problem",
    reason: "binding_changed",
    canCheck: false,
  });
  expect(paths()).toEqual([]);
});

it("shares one deadline across repositories and skips the rest of the queue", async () => {
  for (let i = 0; i < 5; i++) await project(personal, 44 + i);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 8000 ? deadline.signal : timeout(ms),
  );
  let queries = 0;
  server.handlers["/graphql"] = (_, init) =>
    new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("timeout")));
      if (++queries === 3) deadline.abort();
    });
  const result = await projects();
  expect(result.map((row) => row.status)).toEqual(Array(5).fill("not_read"));
  expect(queries).toBe(3);
  expect(paths().filter((path) => path === "/installation/token")).toHaveLength(3);
});
