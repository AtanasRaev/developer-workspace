import { readFileSync } from "node:fs";
import { appState, savedAccess } from "@/modules/github-repositories/flow";
import { readContext } from "@/modules/github-repositories/read-context";
import { randomUUID } from "node:crypto";
import { GITHUB_TEAM_SHARING } from "@devws/contracts";
import { beforeAll, beforeEach, afterAll, afterEach, it, expect, vi } from "vitest";
import { getGitHubPilot } from "@/modules/github-repositories/provider";
import { getDb } from "@/lib/db";
import { readGitHubBranches, changeGitHubRepository } from "@/modules/github-repositories";

import { transferTeamOwnership, leaveTeam, removeTeamMember } from "@/modules/workspaces/members";
import { updateProject } from "@/modules/projects";
import { createTimeEntry } from "@/modules/time-tracking";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { operationRequest, writeHeaders } from "../setup/authorization-fixtures";
import {
  branchSha,
  branchTip,
  detailsAnswer,
  fakeApp,
  authorization,
  listing,
  repo,
  githubUser,
  role,
  installation,
  issued,
  lookup,
} from "../setup/github-app";
import { issueHidden, emptyWork, issuePage, issueRows } from "../setup/github-issues";
import { configureGitHubPilot, issueInstallationPermissions } from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const slots = db.projectGitHubRepository;
const branches = "/repos/" + repo.full_name + "/branches";
const admin = { ...role, permission: "admin" };
const sharing = { confirmed: true, version: GITHUB_TEAM_SHARING.version };
const branch = [{ name: "topic" }];
async function actor(signIn = false) {
  const email = randomUUID() + "@example.com";
  const { userId, cookie } = signIn
    ? await createSignedInUser(db, email)
    : { userId: (await db.user.create({ data: { email, name: "Test" } })).id, cookie: "" };
  const session = signIn
    ? await db.session.findFirstOrThrow({ where: { userId } })
    : await db.session.create({
        data: { userId, token: randomUUID(), expiresAt: new Date(Date.now() + 600000) },
      });
  return { userId, cookie, authMethod: "session" as const, sessionId: session.id };
}
type Actor = Awaited<ReturnType<typeof actor>>;
let owner: Actor, member: Actor;
let server: ReturnType<typeof fakeApp>;
let id: string, projectId: string;
const scope = () => ({ workspaceId: id, projectId });
const slot = () => slots.findFirstOrThrow({ where: scope() });
const paths = () => server.calls.mock.calls.map(([url]) => new URL(url).pathname);
async function project(workspaceId: string) {
  return (
    await db.project.create({ data: { workspaceId, name: "Synthetic", creationKey: randomUUID() } })
  ).id;
}
async function membership(person: Actor) {
  const { userId, membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: id, userId: person.userId } },
  });
  return { userId, membershipVersion };
}
async function add(person: Actor) {
  await db.workspaceMember.create({
    data: { userId: person.userId, workspaceId: id, role: "MEMBER" },
  });
}
const transfer = async (from = owner, to = member) =>
  transferTeamOwnership(from, id, await membership(to));
const load = (person = member) =>
  readGitHubBranches(person, id, projectId, { revision: 1, page: 1 });
function request(person: Actor, op: string, body?: object, params = { id, projectId }, query = "") {
  return operationRequest(
    op,
    { cookie: person.cookie, params, headers: writeHeaders, query, body: JSON.stringify(body) },
    false,
  );
}
async function data(res: Response) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(200);
  return body.data;
}
const state = (person: Actor) => request(person, "getGitHubRepositoryConnection").then(data);
const change = (person: Actor, action: string, revision = 1) =>
  request(person, "changeGitHubRepositoryConnection", { action, revision });
const flow = (person: Actor, body?: object) =>
  request(person, body ? "changeGitHubFlow" : "getGitHubFlow", body);
async function start(person: Actor) {
  return new URL(
    (await data(await flow(person, { action: "start" }))).authorizeUrl,
  ).searchParams.get("state")!;
}
const callback = (person: Actor, key: string) =>
  request(
    person,
    "finishGitHubAuthorization",
    undefined,
    undefined,
    "?state=" + key + "&code=synthetic",
  );
async function choice(person = owner) {
  const res = await callback(person, await start(person));
  expect(res.headers.get("location")).toContain(
    `/app/workspaces/${id}/projects/${projectId}/github?github=choose`,
  );
  const result = await data(await flow(person));
  expect(result.candidates).toMatchObject([{ role: "admin", repositoryId: 44 }]);
  return { action: "choose", repositoryId: 44, flowId: result.flowId };
}
async function seed(connected = owner, workspaceId = id, project = projectId) {
  return slots.create({
    data: {
      ...savedConnection(workspaceId, project, connected.userId),
      ...sharingConfirmation(connected.userId),
    },
  });
}
async function fresh() {
  await slots.updateMany({
    where: scope(),
    data: { verifiedAt: new Date(), listPermissions: 7, permissionsRevision: 1 },
  });
}
beforeAll(async () => {
  await resetTestDatabase(db);
  owner = await actor(true);
  member = await actor(true);
});
beforeEach(async () => {
  await db.rateLimit.deleteMany();
  id = await createTeamWorkspace(db, owner.userId, [{ userId: member.userId, role: "MEMBER" }]);
  projectId = await project(id);
  server = fakeApp();
  const candidate = { ...repo, permissions: { push: true, pull: true, admin: true } };
  server.handlers[authorization[3]!] = () =>
    Response.json({ ...listing, repositories: [candidate] });
  server.handlers[lookup[0]!] = () =>
    Response.json({ ...installation, permissions: issueInstallationPermissions });
  server.handlers[lookup[1]!] = (_, init) =>
    Response.json(
      { ...issued, permissions: JSON.parse(String(init.body)).permissions },
      { status: 201 },
    );
  server.handlers[lookup[4]!] = () => Response.json(admin);
  server.handlers[branches] = () => Response.json(branch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("binds explicit Team confirmation to the named candidate and preserves it through checks", async () => {
  const input = await choice();
  const personal = (
    await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId, type: "PERSONAL" } })
  ).id;
  server.calls.mockClear();
  for (const field of [
    undefined,
    { ...sharing, confirmed: false },
    { confirmed: true },
    { ...sharing, version: 2 },
  ]) {
    expect((await flow(owner, { ...input, sharing: field })).status).toBe(400);
  }
  expect(
    (
      await request(
        owner,
        "changeGitHubFlow",
        { ...input, sharing },
        { id: personal, projectId: await project(personal) },
      )
    ).status,
  ).toBe(400);
  expect(server.calls).not.toHaveBeenCalled();
  const confirm = () => flow(owner, { ...input, sharing });
  server.handlers[lookup[4]!] = () => Response.json(role);
  expect((await confirm()).status).toBe(409);
  server.handlers[lookup[4]!] = () => Response.json(admin);
  server.handlers[lookup[2]!] = () =>
    Response.json({ ...listing, repositories: [{ ...repo, full_name: "owner_org/Renamed" }] });
  server.handlers["/repos/owner_org/Renamed/collaborators/connector_org/permission"] = () =>
    Response.json(admin);
  expect((await (await confirm()).json()).error.details[0].code).toBe(
    "github_confirmation_changed",
  );
  expect(await slots.count({ where: scope() })).toBe(0);
  delete server.handlers[lookup[2]!];
  const clock = async () =>
    (await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now;
  const before = await clock();
  vi.useFakeTimers({ toFake: ["Date"], now: 0 });
  await data(await confirm());
  vi.useRealTimers();
  vi.restoreAllMocks();
  const { sharingConfirmedAt } = await slot();
  expect(sharingConfirmedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(sharingConfirmedAt!.getTime()).toBeLessThanOrEqual((await clock()).getTime() + 1);
  const proof = {
    sharingConfirmedAt,
    sharingConfirmedBy: owner.userId,
    sharingTextVersion: sharing.version,
  };
  expect(await slot()).toMatchObject(proof);
  await slots.updateMany({ where: scope(), data: { verifiedAt: new Date(0) } });
  expect(await load()).toMatchObject({ names: ["topic"] });
  expect(await slot()).toMatchObject(proof);
  await data(await change(owner, "check"));
  expect(await slot()).toMatchObject(proof);
  await data(await change(owner, "disconnect", 2));
  expect(await slot()).toMatchObject({
    sharingConfirmedAt: null,
    sharingConfirmedBy: null,
    sharingTextVersion: null,
  });
});

it("refuses Member controls and isolates a transfer before callback or during choice", async () => {
  const input = await choice();
  server.calls.mockClear();
  for (const res of [
    await flow(member),
    await flow(member, { action: "start" }),
    await flow(member, { ...input, sharing }),
    await change(member, "check"),
    await change(member, "disconnect"),
  ])
    expect(res.status).toBe(403);
  expect(server.calls).not.toHaveBeenCalled();
  server.handlers[lookup[4]!] = async () => {
    await transfer();
    return Response.json(admin);
  };
  expect((await flow(owner, { ...input, sharing })).status).toBe(403);
  expect(await slots.count({ where: scope() })).toBe(0);
  const key = await start(member);
  await transfer(member, owner);
  server.calls.mockClear();
  expect((await callback(member, key)).headers.get("location")).toMatch(/\/app\?github=failed$/);
  expect(server.calls).not.toHaveBeenCalled();
});

it("computes owner_changed without a write, checks again on return and accepts a new connector", async () => {
  await seed();
  await fresh();
  const old = await slot();
  await transfer();
  for (const person of [owner, member]) {
    expect(await state(person)).toMatchObject({
      status: "access_lost",
      lossReason: "owner_changed",
      url: null,
      capabilities: { canCheck: false },
    });
    await expect(load(person)).rejects.toMatchObject({ code: "CONFLICT" });
  }
  expect((await change(owner, "disconnect")).status).toBe(403);
  expect((await change(member, "check")).status).toBe(409);
  expect(await slot()).toEqual(old);
  expect(server.calls).not.toHaveBeenCalled();
  await transfer(member, owner);
  expect(await load()).toMatchObject({ names: ["topic"] });
  expect(paths()).toContain(lookup[3]);
  await transfer();
  await data(await change(member, "disconnect"));
  const user = { ...githubUser, id: 66, login: "second" };
  server.handlers["/user"] = server.handlers["/user/66"] = () => Response.json(user);
  server.handlers["/repos/" + repo.full_name + "/collaborators/second/permission"] = () =>
    Response.json({ ...admin, user });
  await data(await flow(member, { ...(await choice(member)), sharing }));
  expect(await slot()).toMatchObject({
    connectedBy: member.userId,
    sharingConfirmedBy: member.userId,
    githubUserId: "66",
  });
  await expect(load(owner)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await readGitHubBranches(owner, id, projectId, { revision: 3, page: 1 })).toMatchObject({
    names: ["topic"],
  });
});

it("limits loss details to the Owner and isolates two Teams and a Personal project", async () => {
  await seed();
  const other = await createTeamWorkspace(db, owner.userId);
  const sibling = await seed(owner, other, await project(other));
  const personal = (
    await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId, type: "PERSONAL" } })
  ).id;
  const own = await slots.create({
    data: savedConnection(personal, await project(personal), owner.userId),
  });
  server.handlers[lookup[4]!] = () => new Response(null, { status: 502 });
  await expect(load()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect((await slot()).accessLost).toBe(false);
  server.handlers[lookup[4]!] = () => Response.json({ ...admin, user: { ...githubUser, id: 88 } });
  const denied = await request(member, "listGitHubBranches", undefined, undefined, "?revision=1");
  expect(denied.status).toBe(409);
  expect(await denied.text()).not.toMatch(/role|connector|permission|installation/i);
  const visible = await state(member);
  expect(visible).toMatchObject({
    status: "access_lost",
    url: null,
    lossReason: "access_denied",
    capabilities: { canCheck: false },
  });
  expect(JSON.stringify(visible)).not.toMatch(
    /role|connector|githubUser|githubLogin|installation|sharing|connectedBy/i,
  );
  expect(await state(owner)).toMatchObject({
    lossReason: "role_lost",
    capabilities: { canCheck: true },
  });
  for (const row of [own, sibling])
    expect(await slots.findFirstOrThrow({ where: { projectId: row.projectId } })).toEqual(row);
});

function emptyLists() {
  for (const suffix of ["pulls", "branches", "issues", "commits"])
    server.handlers["/repos/" + repo.full_name + "/" + suffix] = () => Response.json([]);
  return ["PullRequests", "Branches", "Commits", "Issues"].map(
    (list) => ["listGitHub" + list, undefined, "?revision=1"] as const,
  );
}

it("scopes all four lists and controls after transfer and removal", async () => {
  const other = await createTeamWorkspace(db, owner.userId);
  const another = await project(other);
  await transfer();
  await seed(member);
  await fresh();
  const reads = emptyLists();
  const writes = [
    ["getGitHubFlow"],
    ["changeGitHubFlow", { action: "start" }],
    ["changeGitHubFlow", { action: "choose", repositoryId: 44, flowId: randomUUID(), sharing }],
    ["changeGitHubRepositoryConnection", { action: "disconnect", revision: 1 }],
    ["changeGitHubRepositoryConnection", { action: "check", revision: 1 }],
  ] as const;
  for (const [op, body, query] of reads)
    expect((await request(owner, op, body, { id, projectId }, query)).status).toBe(200);
  server.calls.mockClear();
  for (const [op, body] of writes) expect((await request(owner, op, body)).status).toBe(403);
  await removeTeamMember(member, id, await membership(owner));
  for (const [op, body, query] of [
    ...reads,
    ...writes,
    ["getGitHubRepositoryConnection"] as const,
  ]) {
    for (const [person, params, code] of [
      [owner, { id, projectId }, "WORKSPACE_NOT_FOUND"],
      [member, { id: other, projectId: another }, "WORKSPACE_NOT_FOUND"],
      [member, { id, projectId: another }, "NOT_FOUND"],
      [owner, { id: other, projectId }, "NOT_FOUND"],
    ] as const) {
      const response = await request(person, op, body, params, query);
      expect(response.status, op).toBe(404);
      expect((await response.json()).error.code, op).toBe(code);
    }
  }
  expect(server.calls).not.toHaveBeenCalled();
});

it("requires admin immediately when a public Team repository becomes private", async () => {
  await seed();
  await slots.updateMany({ where: scope(), data: { visibility: "public" } });
  server.handlers[lookup[4]!] = () => Response.json(role);
  await expect(load()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await slot()).toMatchObject({ visibility: "private", lossReason: "role_lost" });
  expect(paths()).not.toContain(branches);
});

it.each(["access", "scope", "data", "cleanup"])(
  "stops a Team list on transfer during %s",
  async (stage) => {
    await seed();
    if (stage !== "access") await fresh();
    const path = {
      access: lookup[4]!,
      scope: lookup[2]!,
      data: branches,
      cleanup: "/installation/token",
    }[stage]!;
    let moved = false;
    server.handlers[path] = async () => {
      await transfer();
      moved = true;
      if (stage === "cleanup") return new Response(null, { status: 204 });
      return Response.json(stage === "access" ? admin : stage === "scope" ? listing : branch);
    };
    await expect(load()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(moved).toBe(true);
    expect(paths().includes(branches)).toBe(stage === "data" || stage === "cleanup");
    expect((await slot()).verifiedAt).toEqual(
      stage === "access" ? new Date("2026-01-02T03:04:05.000Z") : expect.any(Date),
    );
  },
);

it.each([
  "remove",
  "leave",
  "delete",
  "sign out",
  "rejoin",
  "connector leaves",
  "connector removed",
  "connector deleted",
])("withholds a Team list during and after %s", async (change) => {
  const reader = await actor();
  await add(reader);
  const connector = change === "connector deleted" ? await actor() : owner;
  if (connector !== owner) {
    await add(connector);
    await transfer(owner, connector);
  }
  const old = await seed(connector);
  const version = await membership(reader);
  const departure = change.startsWith("connector");
  if (!departure) await fresh();
  const endpoint = departure ? lookup[4]! : branches;
  let changed = false;
  server.handlers[endpoint] = async () => {
    if (departure) {
      await transfer(connector, member);
      const oldOwner = await membership(connector);
      if (change === "connector leaves") await leaveTeam(connector, id, oldOwner);
      if (change === "connector removed") await removeTeamMember(member, id, oldOwner);
      if (change === "connector deleted") await db.user.delete({ where: { id: connector.userId } });
    } else if (change === "remove") await removeTeamMember(owner, id, version);
    else if (change === "sign out") await db.session.delete({ where: { id: reader.sessionId } });
    else if (change === "delete") await db.user.delete({ where: { id: reader.userId } });
    else {
      await leaveTeam(reader, id, version);
      if (change === "rejoin") await add(reader);
    }
    changed = true;
    return Response.json(departure ? admin : branch);
  };
  const error =
    departure || change === "rejoin"
      ? "CONFLICT"
      : change === "sign out"
        ? "UNAUTHENTICATED"
        : "WORKSPACE_NOT_FOUND";
  await expect(load(reader)).rejects.toMatchObject({ code: error });
  expect(changed).toBe(true);
  if (departure)
    expect(await slot()).toMatchObject({
      connectedBy: null,
      binding: null,
      sharingConfirmedAt: null,
      revision: old.revision + 1,
    });
  server.calls.mockClear();
  delete server.handlers[endpoint];
  if (change !== "rejoin") await expect(load(reader)).rejects.toMatchObject({ code: error });
  expect(server.calls).not.toHaveBeenCalled();
});

it.each(["removed", "signed out", "transferred", "disconnected", "rejoined"])(
  "drops a confirmed denial if the caller is %s during a check",
  async (change) => {
    const reader = await actor();
    await add(reader);
    const old = await seed();
    server.handlers[lookup[4]!] = async () => {
      if (change === "removed" || change === "rejoined")
        await removeTeamMember(owner, id, await membership(reader));
      if (change === "rejoined") await add(reader);
      if (change === "signed out") await db.session.delete({ where: { id: reader.sessionId } });
      if (change === "transferred") await transfer();
      if (change === "disconnected")
        await changeGitHubRepository(owner, id, projectId, { action: "disconnect", revision: 1 });
      return Response.json(role);
    };
    await expect(load(reader)).rejects.toMatchObject({
      code:
        change === "removed"
          ? "WORKSPACE_NOT_FOUND"
          : change === "signed out"
            ? "UNAUTHENTICATED"
            : "CONFLICT",
    });
    if (change === "disconnected") expect((await slot()).binding).toBeNull();
    else expect(await slot()).toEqual(old);
  },
);

function holdChecks() {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.handlers[lookup[4]!] = async () => {
    await barrier;
    return Response.json(admin);
  };
  return { release, count: () => paths().filter((path) => path === lookup[4]).length };
}

it("loads all four lists in parallel for one Team Member after the check expires", async () => {
  await seed();
  await slots.updateMany({
    where: scope(),
    data: { verifiedAt: new Date(0), listPermissions: 7, permissionsRevision: 1 },
  });
  const checks = holdChecks();
  const responses = Promise.all(
    emptyLists().map(([op, body, query]) => request(member, op, body, { id, projectId }, query)),
  );
  try {
    await expect.poll(checks.count, { timeout: 3000 }).toBe(4);
  } finally {
    checks.release();
    await responses;
  }
  expect((await responses).map((response) => response.status)).toEqual([200, 200, 200, 200]);
});

it("bounds simultaneous automatic checks across Team members", async () => {
  const saved = await seed();
  // Keep the test in one rate window even across a UTC minute boundary.
  await db.rateLimit.create({
    data: {
      key: "github|automatic|" + saved.connectionId,
      count: 0,
      lastRequest: BigInt(Date.now() + 60000),
    },
  });
  const readers = await Promise.all(Array.from({ length: 25 }, () => actor()));
  await Promise.all(readers.map(add));
  const checks = holdChecks();
  let limited = 0;
  const results = Promise.allSettled(
    readers.map((reader) =>
      load(reader).catch((error) => {
        if (error.code === "RATE_LIMITED") limited++;
        throw error;
      }),
    ),
  );
  try {
    await expect.poll(() => limited, { timeout: 3000 }).toBe(5);
    await expect.poll(checks.count, { timeout: 3000 }).toBe(20);
    const excess = await request(member, "listGitHubBranches", undefined, undefined, "?revision=1");
    expect(excess.status).toBe(429);
  } finally {
    checks.release();
    await results;
  }
  expect((await results).filter((r) => r.status === "fulfilled")).toHaveLength(20);
  expect(await load()).toMatchObject({ names: ["topic"] });
  expect(checks.count()).toBe(20);
});

it("serializes Team check saves with transfer, departure, removal, disconnect, archive and time writes", async () => {
  await seed();
  const readers = await Promise.all([actor(), actor(), actor()]);
  await Promise.all(readers.map(add));
  const [leaving, removed, next] = await Promise.all([
    membership(readers[0]!),
    membership(readers[1]!),
    membership(member),
  ]);
  let reads: Promise<PromiseSettledResult<unknown>[]> | undefined;
  let writes: Promise<PromiseSettledResult<unknown>[]> | undefined;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId}::uuid FOR NO KEY UPDATE`;
    reads = Promise.allSettled(readers.map(load));
    // Each save already holds SHARE on the Team and both membership rows.
    await expect
      .poll(
        async () => {
          await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
          const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted AND pid IN (
          SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND query LIKE '%FROM "Project" WHERE "workspaceId"%FOR NO KEY UPDATE%'
        )`;
          return row?.waiting;
        },
        { timeout: 3000 },
      )
      .toBe(3);
    for (const { userId } of [owner, ...readers]) {
      await tx.$executeRaw`SAVEPOINT probe`;
      await expect(
        tx.$queryRaw`SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId"=${id}::uuid AND "userId"=${userId}::uuid FOR NO KEY UPDATE NOWAIT`,
      ).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { code: "55P03" } } },
      });
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT probe`;
    }
    await tx.$queryRaw`SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId"=${id}::uuid AND "userId"=${member.userId}::uuid FOR NO KEY UPDATE NOWAIT`;
    writes = Promise.allSettled([
      transferTeamOwnership(owner, id, next!),
      leaveTeam(readers[0]!, id, leaving!),
      removeTeamMember(owner, id, removed!),
      changeGitHubRepository(owner, id, projectId, { action: "disconnect", revision: 1 }),
      updateProject(owner, id, projectId, { archive: true, revision: 0 }),
      createTimeEntry(owner, id, projectId, {
        creationKey: randomUUID(),
        startsAt: "2026-01-01T10:00:00Z",
        endsAt: "2026-01-01T10:05:00Z",
      }),
    ]);
    await expect
      .poll(
        async () => {
          await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
          const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted AND pid IN (
          SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND query LIKE '%FROM "Workspace"%FOR NO KEY UPDATE%'
        )`;
          return row?.waiting;
        },
        { timeout: 2000 },
      )
      .toBeGreaterThan(0);
  });
  const results = [...(await reads!), ...(await writes!)];
  expect(results).toHaveLength(9);
  for (const result of results)
    if (result.status === "rejected")
      expect(["FORBIDDEN", "CONFLICT", "WORKSPACE_NOT_FOUND"]).toContain(result.reason.code);
  expect((await writes!)[0]!.status).toBe("fulfilled");
  expect(paths().filter((p) => p === lookup[4])).toHaveLength(3);
});

it.each(["owner ID", "membership role", "connector ID"])(
  "requires the connector's %s in this Team",
  async (field) => {
    await seed(field === "connector ID" ? member : owner);
    await createTeamWorkspace(db, owner.userId);
    if (field === "owner ID")
      await db.workspace.update({ where: { id }, data: { ownerId: member.userId } });
    if (field === "membership role")
      await db.workspaceMember.updateMany({
        where: { workspaceId: id, userId: owner.userId },
        data: { role: "MEMBER" },
      });
    expect(await state(member)).toMatchObject({
      status: "access_lost",
      lossReason: "owner_changed",
      url: null,
    });
    await expect(load()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(server.calls).not.toHaveBeenCalled();
  },
);

it("keeps the pilot unavailable even with matching Team settings", async () => {
  configureGitHubPilot(id);
  expect(await state(owner)).toMatchObject({ status: "disconnected", canVerify: false });
  expect((await change(owner, "preview", 0)).status).toBe(404);
  await slots.create({
    data: {
      ...scope(),
      revision: 1,
      binding: getGitHubPilot(id)!.fingerprint,
      repositoryId: "44",
      name: repo.full_name,
      url: repo.html_url,
      verifiedAt: new Date(),
    },
  });
  expect((await change(owner, "check")).status).toBe(409);
  await expect(load()).rejects.toMatchObject({ details: [{ code: "github_connection_changed" }] });
  expect((await data(await change(owner, "disconnect"))).state.canVerify).toBe(false);
  await expect(load()).rejects.toMatchObject({ details: [{ code: "github_connection_changed" }] });
  expect(server.calls).not.toHaveBeenCalled();
});

it("checks ownership again after a disconnect waits for the workspace", async () => {
  const old = await seed();
  let disconnect!: Promise<Response>;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${id}::uuid FOR NO KEY UPDATE`;
    disconnect = change(owner, "disconnect");
    await expect
      .poll(async () => {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
        const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
        SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
          AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`;
        return row?.blocked;
      })
      .toBe(true);
    await tx.workspace.update({ where: { id }, data: { ownerId: member.userId } });
    await tx.workspaceMember.updateMany({
      where: { workspaceId: id, userId: owner.userId },
      data: { role: "MEMBER" },
    });
    await tx.workspaceMember.updateMany({
      where: { workspaceId: id, userId: member.userId },
      data: { role: "OWNER" },
    });
  });
  expect((await disconnect).status).toBe(403);
  expect(await slot()).toEqual(old);
});

it("discards a check if ownership changes twice during the request", async () => {
  const reader = await actor();
  await add(reader);
  const old = await seed();
  server.handlers[lookup[4]!] = async () => {
    await transfer();
    await transfer(member, owner);
    return Response.json(admin);
  };
  await expect(load(reader)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await slot()).toEqual(old);
});

it("does not give a new Member a role error after transfer during choice", async () => {
  const input = await choice();
  server.handlers[lookup[4]!] = async () => {
    await transfer();
    return Response.json(role);
  };
  const res = await flow(owner, { ...input, sharing });
  expect(res.status).toBe(403);
  expect(await res.text()).not.toContain("role_lost");
});

it("omits a private Team candidate with write access", async () => {
  delete server.handlers[authorization[3]!];
  await callback(owner, await start(owner));
  expect(await data(await flow(owner))).toMatchObject({ status: "failed", reason: "below_write" });
});

it("checks a visibility change before the Team data call and requires another check", async () => {
  await seed();
  await fresh();
  expect(await state(member)).toMatchObject({
    capabilities: { canCheck: false, branches: "available" },
    lossReason: null,
  });
  server.handlers[lookup[2]!] = () =>
    Response.json({ ...listing, repositories: [{ ...repo, visibility: "internal" }] });
  await expect(load()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(paths()).not.toContain(branches);
  expect(await slot()).toMatchObject({ lossReason: "visibility_changed", visibility: "internal" });
  expect(await state(member)).toMatchObject({ lossReason: "access_denied" });
});

it("hides a stored installation owner change from a Member", async () => {
  await seed();
  await slots.updateMany({
    where: scope(),
    data: { url: null, accessLost: true, lossReason: "owner_changed" },
  });
  expect(await state(member)).toMatchObject({
    lossReason: "access_denied",
    capabilities: { canCheck: false },
  });
});

it("keeps the manual Owner check available at the Team automatic limit", async () => {
  const { connectionId } = await seed();
  await db.rateLimit.create({
    data: {
      key: "github|automatic|" + connectionId,
      count: 20,
      lastRequest: BigInt(Date.now() + 600000),
    },
  });
  await expect(load()).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(server.calls).not.toHaveBeenCalled();
  await data(await change(owner, "check"));
  expect(paths()).toContain(lookup[4]);
});

it("excludes Personal checks from Team limits, versions and transfer state", async () => {
  id = (
    await db.workspace.findFirstOrThrow({ where: { ownerId: member.userId, type: "PERSONAL" } })
  ).id;
  projectId = await project(id);
  const saved = await slots.create({ data: savedConnection(id, projectId, member.userId) });
  const context = await readContext(member, id, projectId);
  expect(appState(saved, member.userId, { ...context, connectorOwner: false }).status).toBe(
    "verified",
  );
  const access = savedAccess(context, "github_branch_access_lost");
  await db.workspaceMember.updateMany({
    where: { workspaceId: id },
    data: { membershipVersion: randomUUID() },
  });
  await access.current();
  await access.check(access.first);
  await load(member);
  expect(await db.rateLimit.count({ where: { key: { startsWith: "github|automatic|" } } })).toBe(0);
});

it("hides list availability after transfer even with the App off", async () => {
  await seed();
  await fresh();
  await transfer();
  for (const enabled of [true, false]) {
    if (!enabled) vi.stubEnv("GITHUB_APP_ID", "12");
    expect(await state(owner)).toMatchObject({
      status: "access_lost",
      capabilities: { branches: "unknown" },
    });
  }
});

it("ignores an initial workspace clock ahead of the statement", async () => {
  await db.workspace.update({ where: { id }, data: { updatedAt: new Date(Date.now() + 600000) } });
  await seed();
  expect(await load()).toMatchObject({ names: ["topic"] });
});

it("logs the merge failure with a fixed message and SQLSTATE only", () => {
  const sql = readFileSync("prisma/webhook/merge.sql", "utf8");
  expect(sql).toContain("RAISE LOG 'github_webhook_merge failed: %', SQLSTATE;");
});

const pulls = "/repos/" + repo.full_name + "/pulls";
const graphql = "/graphql";
const hidden = "synthetic-private-value";
const privateFields = {
  email: hidden,
  name: hidden,
  avatar_url: hidden,
  html_url: hidden,
  body: hidden,
  comment: hidden,
};
const reviewer = { login: "reader", type: "User", ...privateFields };
const first = {
  number: 91,
  title: "Sample detail",
  state: "open",
  base: { repo: { id: 44 } },
  ...privateFields,
  user: reviewer,
  requested_reviewers: [reviewer, { ...reviewer, login: "bad\nlogin" }],
  requested_teams: [
    { slug: "review-group", name: hidden, privacy: "closed" },
    { slug: hidden, name: hidden, privacy: "secret" },
    { name: "Test team" },
    null,
  ],
};
const rows = [
  first,
  {
    ...first,
    number: 84,
    state: "closed",
    requested_reviewers: [],
    requested_teams: [],
    user: null,
  },
];
const nodes = [
  { state: "APPROVED", author: { ...reviewer, login: "Reader" }, ...privateFields },
  { state: "CHANGES_REQUESTED", author: { login: "check[bot]", type: "Bot" } },
  { state: "APPROVED", author: null },
];
const pr0 = {
  number: 91,
  reviewDecision: null,
  latestOpinionatedReviews: { totalCount: 3, nodes },
};
const pr1 = {
  number: 84,
  reviewDecision: "REVIEW_REQUIRED",
  latestOpinionatedReviews: { totalCount: 0, nodes: [] },
};
const repository = { databaseId: 44, pr0, pr1 };
const answer = (extra = {}) => ({ data: { repository: { ...repository, ...extra } } });
const readPulls = (person = member) =>
  request(person, "listGitHubPullRequests", undefined, undefined, "?revision=1&state=all");
async function setupPulls() {
  await seed();
  await fresh();
  server.handlers[pulls] = () => Response.json(rows);
  server.handlers[graphql] = () => Response.json(answer());
}
async function setupBranches() {
  await setupPulls();
  const list = branchNames.map((name) => ({ name, commit: { sha: "0".repeat(40) } }));
  server.handlers[branches] = () => Response.json(list);
  server.handlers[graphql] = (_, init) => Response.json(detailsAnswer(init));
}
const branchNames = ["main", "topic/one", "50%#&,ü"];
const readBranchPage = (person = member, query = "") =>
  request(person, "listGitHubBranches", undefined, undefined, "?revision=1" + query);
const branchCalls = [...lookup.slice(0, 3), branches, graphql, "/installation/token"];
const detailPages = [
  { path: pulls, setup: setupPulls, read: readPulls, calls: () => fullPageCalls },
  { path: graphql, setup: setupPulls, read: readPulls, calls: () => fullPageCalls },
  { path: branches, setup: setupBranches, read: readBranchPage, calls: () => branchCalls },
  { path: graphql, setup: setupBranches, read: readBranchPage, calls: () => branchCalls },
];
// Run a change while GitHub answers, then give the normal answer.
function during(path: string, action: () => Promise<unknown>) {
  const respond = server.handlers[path]!;
  server.handlers[path] = async (url, init) => {
    await action();
    return respond(url, init);
  };
}
const fullPageCalls = [...lookup.slice(0, 3), pulls, graphql, "/installation/token"];

it("reads Team reviews once, keeps requests and opinions separate and omits private fields", async () => {
  await setupPulls();
  const logs: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    logs.push(String(line));
    return true;
  });
  for (const person of [owner, member]) {
    server.calls.mockClear();
    const page = await data(await readPulls(person));
    expect(paths()).toEqual(fullPageCalls);
    const [, options] = server.calls.mock.calls[4]!;
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    expect(options.signal).toBe(server.calls.mock.calls[3]![1].signal);
    const { query, variables } = JSON.parse(String(options.body));
    expect(query).toContain("latestOpinionatedReviews(first:100)");
    expect(query).toContain("reviewDecision");
    expect(query).not.toMatch(/owner_org|Example|91|84|email|body|avatar/);
    expect(variables).toMatchObject({
      owner: "owner_org",
      name: "Example",
      n0: 91,
      n1: 84,
      use0: true,
      use1: true,
    });
    expect(Object.values(variables).filter((value) => value === true)).toHaveLength(2);
    expect(page.reviews).toBe("available");
    expect(page.items[0].author).toEqual({ login: "reader", type: "user" });
    expect(page.items[0].reviewers).toEqual([
      { type: "user", login: "reader", requested: true, result: "APPROVED" },
      { type: "team", login: "review-group", requested: true, result: null },
      { type: "team", login: "Test team", requested: true, result: null },
      { type: "bot", login: "check[bot]", requested: false, result: "CHANGES_REQUESTED" },
    ]);
    expect(page.items[0].reviewerCount).toBe(8);
    expect(page.items[0].review).toEqual({
      decision: null,
      approvals: 2,
      changesRequested: 1,
      totalCount: 3,
    });
    expect(page.items[1].review).toEqual({
      decision: "REVIEW_REQUIRED",
      approvals: 0,
      changesRequested: 0,
      totalCount: 0,
    });
    expect(JSON.stringify(page)).not.toMatch(
      /synthetic-private-value|connector|githubUser|role|installation|connectedBy/i,
    );
  }
  expect(logs.join("")).not.toContain(hidden);
  server.calls.mockClear();
  server.handlers[pulls] = () => Response.json([]);
  expect(await data(await readPulls())).toEqual({
    items: [],
    hasNext: false,
    limitReached: false,
    reviews: "available",
  });
  expect(paths()).toEqual(fullPageCalls.filter((path) => path !== graphql));
});

it("discards failed or incomplete Team reviews without rechecking or saving loss", async () => {
  await setupPulls();
  const previous = await slot();
  const logs: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    logs.push(String(line));
    return true;
  });
  const errors = [{ message: hidden }];
  const failures = [
    ...[401, 403, 404, 502].map((status) => () => Response.json(answer(), { status })),
    () => {
      throw new DOMException(hidden, "TimeoutError");
    },
    () => new Response("<html>" + hidden),
    () => Response.json({ ...answer(), extra: "x".repeat(512 * 1024) }),
    () => Response.json({ errors, data: null }),
    () => Response.json({ ...answer(), errors }),
    () => Response.json(answer({ databaseId: 45 })),
    () => Response.json(answer({ pr1: { ...pr1, number: 91 } })),
    () => Response.json(answer({ pr1: undefined })),
    () => Response.json(answer({ pr2: pr1 })),
    () => Response.json(answer({ pr1: undefined, pr2: pr1 })),
    () => Response.json(answer({ pr1: { ...pr1, number: undefined } })),
    () => Response.json(answer({ pr1: { ...pr1, reviewDecision: "unknown" } })),
    () =>
      Response.json(
        answer({ pr1: { ...pr1, latestOpinionatedReviews: { totalCount: 101, nodes } } }),
      ),
  ];
  for (const fail of failures) {
    server.calls.mockClear();
    server.handlers[graphql] = fail;
    const page = await data(await readPulls());
    expect(paths()).toEqual(fullPageCalls);
    expect(page).toMatchObject({
      reviews: "unavailable",
      items: [
        { number: 91, review: null, reviewerCount: 6 },
        { number: 84, review: null },
      ],
    });
    expect(page.items[0].reviewers[0]).toEqual({
      type: "user",
      login: "reader",
      requested: true,
      result: null,
    });
    expect(JSON.stringify(page)).not.toContain(hidden);
  }
  expect(logs.join("")).not.toContain(hidden);
  expect(await slot()).toEqual(previous);
});

it("pauses only Team reviews until the GraphQL reset", async () => {
  await setupPulls();
  const reset = Math.floor(Date.now() / 1000) + 120;
  const headers = {
    "x-ratelimit-resource": "graphql",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(reset),
  };
  server.handlers[graphql] = () =>
    Response.json({ errors: [{ message: "API rate limit exceeded" }] }, { headers });
  expect((await data(await readPulls())).reviews).toBe("unavailable");
  expect(paths()).toEqual(fullPageCalls);
  const where = { key: "github|graphql|11|22" };
  expect(Number((await db.rateLimit.findUniqueOrThrow({ where })).lastRequest)).toBe(reset * 1000);
  server.calls.mockClear();
  server.handlers[graphql] = () => Response.json(answer());
  expect((await data(await readPulls(owner))).reviews).toBe("unavailable");
  expect(paths()).toEqual(fullPageCalls.filter((path) => path !== graphql));
  await db.rateLimit.update({ where, data: { lastRequest: 0 } });
  expect((await data(await readPulls())).reviews).toBe("available");
});

it.each([
  [200, { errors: [{ message: "Secondary rate limit" }] }, {}],
  [403, { message: "abuse detection" }, {}],
  [429, {}, {}],
  [200, answer(), { "retry-after": "90" }],
] as const)(
  "shares a review pause after %i with the installation",
  async (status, body, headers) => {
    await setupPulls();
    try {
      server.handlers[graphql] = () => Response.json(body, { status, headers });
      expect((await data(await readPulls())).reviews).toBe("unavailable");
      expect(paths()).toEqual(fullPageCalls);
      server.calls.mockClear();
      expect((await readPulls(owner)).status).toBe(503);
      expect(server.calls).not.toHaveBeenCalled();
    } finally {
      await db.gitHubPause.deleteMany();
    }
  },
);

it.each(detailPages)("rechecks the caller and connection after $path", async (page) => {
  const { path, setup, read, calls } = page;
  const prior = (await db.session.findUniqueOrThrow({ where: { id: member.sessionId } })).expiresAt;
  const changes = [
    [404, async () => removeTeamMember(owner, id, await membership(member))],
    [409, () => transfer()],
    [409, () => change(owner, "disconnect")],
    [
      409,
      () =>
        slots.updateMany({
          where: scope(),
          data: { revision: 2, permissionsRevision: null, listPermissions: null },
        }),
    ],
    [
      401,
      () =>
        db.session.update({ where: { id: member.sessionId }, data: { expiresAt: new Date(0) } }),
    ],
    [
      409,
      () =>
        slots.updateMany({
          where: scope(),
          data: { accessLost: true, url: null, lossReason: "role_lost", revision: 2 },
        }),
    ],
    [
      503,
      () =>
        db.gitHubPause.create({
          data: { key: "11|22", deadline: new Date(Date.now() + 60000), count: 1 },
        }),
    ],
  ] as const;
  for (const [status, invalidate] of changes) {
    id = await createTeamWorkspace(db, owner.userId, [{ userId: member.userId, role: "MEMBER" }]);
    projectId = await project(id);
    await setup();
    server.calls.mockClear();
    during(path, invalidate);
    try {
      const response = await read();
      expect(response.status).toBe(status);
      expect(await response.text()).not.toMatch(
        /Sample detail|topic|reader|role|connector|installation|githubUser/i,
      );
      expect(paths()).toEqual(calls().filter((p) => p !== graphql || path === graphql));
    } finally {
      await db.session.update({ where: { id: member.sessionId }, data: { expiresAt: prior } });
      await db.gitHubPause.deleteMany();
    }
  }
});

it.each(detailPages)(
  "discards expired access after $path before it repeats the page",
  async ({ path, setup, read, calls }) => {
    await setup();
    let called = 0;
    during(path, async () => {
      if (!called++)
        await slots.updateMany({
          where: scope(),
          data: { verifiedAt: new Date(Date.now() - 600000) },
        });
    });
    const page = await data(await read());
    expect(page.reviews ?? page.details).toBe("available");
    expect(paths()).toEqual([
      ...calls().filter((p) => p !== graphql || path === graphql),
      ...lookup,
      "/installation/token",
      ...calls(),
    ]);
  },
);

function savedEvents() {
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  return () =>
    lines
      .flatMap((line) => line.split("\n"))
      .filter((line) => line.includes("github.saved_operation_failed"))
      .map((line) => JSON.parse(line));
}

it("writes the stage, outcome and status of a failed review query only", async () => {
  await setupPulls();
  const events = savedEvents();
  const failures = [
    [() => Response.json({ message: hidden }, { status: 401 }), "unexpected_http_status", 401],
    [() => new Response("<html>" + hidden), "invalid_response", 200],
    [() => Response.json({ errors: [{ message: hidden }] }), "invalid_response", 200],
    [() => Promise.reject(new Error(hidden)), "request_error", undefined],
    [
      () =>
        Response.json(
          { message: hidden },
          {
            status: 403,
            headers: { "x-ratelimit-resource": "graphql", "x-ratelimit-remaining": "0" },
          },
        ),
      "provider_limit",
      403,
    ],
    [
      () =>
        Response.json(
          { errors: [{ message: hidden }] },
          { headers: { "x-ratelimit-resource": "graphql", "x-ratelimit-remaining": "0" } },
        ),
      "provider_limit",
      200,
    ],
  ] as const;
  for (const [i, [fail, outcome, httpStatus]] of failures.entries()) {
    server.handlers[graphql] = fail;
    await db.rateLimit.deleteMany();
    expect((await data(await readPulls())).reviews).toBe("unavailable");
    expect(events()).toHaveLength(i + 1);
    // Compare all fields, so the diagnostic cannot contain anything else.
    expect(events()[i]).toEqual({
      level: "warn",
      time: expect.any(String),
      event: "github.saved_operation_failed",
      correlationId: expect.stringMatching(/^[a-f\d-]{36}$/),
      stage: "reviews",
      outcome,
      ...(httpStatus && { httpStatus }),
      msg: "GitHub saved operation failed",
    });
  }
  // A page during the GraphQL pause sends no query and has no failure.
  expect((await data(await readPulls())).reviews).toBe("unavailable");
  expect(events()).toHaveLength(failures.length);
});

const cleanup = "/installation/token";
const sharedPause = () =>
  db.gitHubPause.upsert({
    where: { key: "11|22" },
    create: { key: "11|22", deadline: new Date(Date.now() + 60000), count: 1 },
    update: {},
  });

it.each([
  [429, {}],
  [403, { "retry-after": "90" }],
  [503, { "retry-after": "90" }],
] as const)(
  "keeps a finished page after a %i on its own token cleanup",
  async (status, headers) => {
    await setupPulls();
    server.handlers[cleanup] = () => new Response(null, { status, headers });
    try {
      expect((await data(await readPulls())).reviews).toBe("available");
      expect(await db.gitHubPause.count({ where: { key: "11|22" } })).toBe(1);
      server.calls.mockClear();
      expect((await readPulls(owner)).status).toBe(503);
      expect(server.calls).not.toHaveBeenCalled();
    } finally {
      await db.gitHubPause.deleteMany();
    }
  },
);

it("blocks a page for the pause of another request after a failed query or cleanup", async () => {
  await setupPulls();
  const fail = [
    [graphql, () => Promise.reject(new DOMException("", "TimeoutError"))],
    [
      graphql,
      () =>
        Response.json(
          { errors: [{ message: "rate limit" }] },
          { headers: { "x-ratelimit-resource": "graphql", "x-ratelimit-remaining": "0" } },
        ),
    ],
    [cleanup, () => new Response(null, { status: 500 })],
    [cleanup, () => Promise.reject(new Error())],
  ] as const;
  for (const [path, answers] of fail) {
    const previous = server.handlers[path];
    server.handlers[path] = async () => {
      await sharedPause();
      return answers();
    };
    try {
      expect((await readPulls()).status).toBe(503);
    } finally {
      await db.gitHubPause.deleteMany();
      await db.rateLimit.deleteMany();
      if (previous) server.handlers[path] = previous;
      else delete server.handlers[path];
    }
  }
});

it("keeps the later GraphQL reset after an answer with an earlier one", async () => {
  await setupPulls();
  const now = Math.floor(Date.now() / 1000);
  const limited = (reset: number) => {
    server.handlers[graphql] = () =>
      Response.json(answer(), {
        headers: {
          "x-ratelimit-resource": "graphql",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      });
  };
  const where = { key: "github|graphql|11|22" };
  limited(now + 600);
  // A complete answer with the last point of the budget still counts.
  expect((await data(await readPulls())).reviews).toBe("available");
  // Two pages can pass the local check before the first answer arrives.
  await db.rateLimit.delete({ where });
  server.handlers[graphql] = async (url, init) => {
    await db.rateLimit.create({
      data: { ...where, count: 1, lastRequest: BigInt((now + 600) * 1000) },
    });
    limited(now + 60);
    return server.handlers[graphql]!(url, init);
  };
  expect((await data(await readPulls())).reviews).toBe("available");
  expect(Number((await db.rateLimit.findUniqueOrThrow({ where })).lastRequest)).toBe(
    (now + 600) * 1000,
  );
});

it("keeps a short installation pause separate from a longer review reset", async () => {
  await setupPulls();
  const reset = Math.floor(Date.now() / 1000) + 600;
  server.handlers[graphql] = () =>
    Response.json(
      { errors: [{ message: "rate limit" }] },
      {
        headers: {
          "retry-after": "90",
          "x-ratelimit-resource": "graphql",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        },
      },
    );
  try {
    expect((await data(await readPulls())).reviews).toBe("unavailable");
    const shared = await db.gitHubPause.findUniqueOrThrow({ where: { key: "11|22" } });
    expect(Math.abs(Number(shared.deadline) - Date.now() - 90000)).toBeLessThan(3000);
    expect(
      Number(
        (await db.rateLimit.findUniqueOrThrow({ where: { key: "github|graphql|11|22" } }))
          .lastRequest,
      ),
    ).toBe(reset * 1000);
  } finally {
    await db.gitHubPause.deleteMany();
  }
});

it("uses the original deadline and skips reviews when the list uses the time budget", async () => {
  await setupPulls();
  const controller = new AbortController();
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 6000 ? controller.signal : timeout(ms),
  );
  server.handlers[pulls] = () => {
    controller.abort();
    return Response.json(rows);
  };
  expect((await data(await readPulls())).reviews).toBe("unavailable");
  expect(paths()).toEqual(fullPageCalls.filter((p) => p !== graphql));
});

it("reads Team branch details with the same token and one query", async () => {
  await setupBranches();
  const previous = await slot();
  for (const person of [owner, member]) {
    server.calls.mockClear();
    const page = await data(await readBranchPage(person));
    expect(paths()).toEqual(branchCalls);
    const [, options] = server.calls.mock.calls[4]!;
    expect(options.signal).toBe(server.calls.mock.calls[3]![1].signal);
    const { query, variables } = JSON.parse(String(options.body));
    expect(query).not.toMatch(/owner_org|Example|topic|50%/);
    expect(variables).toMatchObject({
      owner: "owner_org",
      name: "Example",
      n1: "topic/one",
      ref1: "refs/heads/topic/one",
      n2: "50%#&,ü",
    });
    expect(page).toEqual({
      names: branchNames,
      items: branchNames.map((name, i) => ({
        name,
        linkedWork: emptyWork,
        isDefault: i === 0,
        lastCommit: {
          sha: branchSha(name),
          subject: "Subject of " + name,
          committedAt: "2026-01-02T03:04:05Z",
          author: { login: "reader", type: "user" },
          url: "https://github.com/owner_org/Example/commit/" + branchSha(name),
        },
        comparison: { aheadBy: i, behindBy: 0 },
      })),
      details: "available",
      hasNext: false,
      limitReached: false,
    });
  }
  expect(await slot()).toEqual(previous);
  const outsider = await actor(true);
  for (const person of [outsider, { ...member, cookie: "" }]) {
    server.calls.mockClear();
    expect((await readBranchPage(person)).status).toBe(person === outsider ? 404 : 401);
    expect(server.calls).not.toHaveBeenCalled();
  }
});

it("reads issue labels and assignees for the Team Owner and a Member without another request", async () => {
  await seed();
  await fresh();
  const previous = await slot();
  const path = "/repos/" + repo.full_name + "/issues";
  const calls = [...lookup.slice(0, 3), path, "/installation/token"];
  server.handlers[path] = () => Response.json(issueRows);
  const readIssues = (person: Actor) =>
    request(person, "listGitHubIssues", undefined, undefined, "?revision=1");
  const logs = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  for (const person of [owner, member]) {
    server.calls.mockClear();
    expect(await data(await readIssues(person))).toEqual(issuePage(repo.full_name));
    expect(paths()).toEqual(calls);
  }
  server.handlers[path] = () => Response.json([{ ...issueRows[0], labels: issueHidden }]);
  server.calls.mockClear();
  const broken = await readIssues(member);
  expect(broken.status).toBe(503);
  expect(await broken.text()).not.toContain(issueHidden);
  expect(paths()).toEqual(calls);
  const output = logs.mock.calls.map(([line]) => String(line)).join("");
  expect(output).toContain('"outcome":"invalid_response"');
  expect(output).not.toMatch(/synthetic-private-value|reader|Sample|label-/);
  expect(await slot()).toEqual(previous);
});

it("sends one branch query for one or twenty branches and none for an empty page", async () => {
  await setupBranches();
  for (const size of [1, 20]) {
    const names = Array.from({ length: size }, (_, i) => "branch-" + i);
    server.calls.mockClear();
    server.handlers[branches] = () => Response.json(names.map((name) => ({ name })));
    const page = await data(await readBranchPage());
    expect(paths()).toEqual(branchCalls);
    expect(page.details).toBe("available");
    expect(page.items.at(-1)).toMatchObject({
      name: names.at(-1),
      isDefault: false,
      lastCommit: { sha: branchSha(names.at(-1)!) },
      comparison: { aheadBy: size - 1, behindBy: 0 },
    });
  }
  server.calls.mockClear();
  server.handlers[branches] = () => Response.json([]);
  expect(await data(await readBranchPage())).toMatchObject({
    names: [],
    items: [],
    details: "available",
  });
  expect(paths()).toEqual(branchCalls.filter((path) => path !== graphql));
});

it("keeps the branch names and the connection when the details fail", async () => {
  await setupBranches();
  const previous = await slot();
  const events = savedEvents();
  type Answer = ReturnType<typeof detailsAnswer>;
  const changed = (extra: object) => (value: Answer) =>
    Response.json({ data: { repository: { ...value.data.repository, ...extra } } });
  const errors = [{ message: hidden }];
  const status = (code: number) => (value: Answer) => Response.json(value, { status: code });
  type Failure = [(value: Answer) => Response, string, number | undefined];
  const failures: Failure[] = [
    ...[401, 403, 404, 502].map((code): Failure => [status(code), "unexpected_http_status", code]),
    [
      () => {
        throw new DOMException(hidden, "TimeoutError");
      },
      "request_error",
      undefined,
    ],
    [() => new Response("<html>" + hidden), "invalid_response", 200],
    [(value) => Response.json({ ...value, x: "x".repeat(512 * 1024) }), "invalid_response", 200],
    [() => Response.json({ errors, data: null }), "invalid_response", 200],
    [(value) => Response.json({ ...value, errors }), "invalid_response", 200],
    [changed({ databaseId: 45 }), "invalid_response", 200],
    [changed({ b1: branchTip("other") }), "invalid_response", 200],
    [changed({ b1: undefined }), "invalid_response", 200],
    [
      // Each branch exists, but GitHub compares none of them.
      changed({ base: { name: "main", c0: null, c1: null, c2: null } }),
      "invalid_response",
      200,
    ],
  ];
  for (const [i, [fail, outcome, httpStatus]] of failures.entries()) {
    server.calls.mockClear();
    server.handlers[graphql] = (_, init) => fail(detailsAnswer(init));
    const page = await data(await readBranchPage());
    expect(paths()).toEqual(branchCalls);
    expect(page).toMatchObject({ names: branchNames, details: "unavailable" });
    expect(page.items).toEqual(
      branchNames.map((name) => ({
        name,
        linkedWork: emptyWork,
        isDefault: null,
        lastCommit: null,
        comparison: null,
      })),
    );
    expect(events()).toHaveLength(i + 1);
    expect(events()[i]).toMatchObject({ stage: "branch_details", outcome });
    expect(events()[i].httpStatus).toBe(httpStatus);
  }
  expect(JSON.stringify(events())).not.toMatch(/synthetic-private-value|topic|owner_org/);
  expect(await slot()).toEqual(previous);
});

it("uses one source for a moved branch and keeps the rest after a deletion", async () => {
  await setupBranches();
  server.handlers[graphql] = (_, init) => {
    const value = detailsAnswer(init);
    const moved = { ...branchTip("main").target, oid: "b".repeat(40), message: "Moved" };
    return Response.json({
      data: {
        repository: {
          ...value.data.repository,
          b0: { ...branchTip("main"), target: moved },
          b1: null,
        },
      },
      errors: [{ type: "NOT_FOUND", path: ["repository", "b1"], message: hidden }],
    });
  };
  const page = await data(await readBranchPage());
  expect(page.details).toBe("available");
  expect(page.names).toEqual(branchNames);
  expect(page.items).toMatchObject([
    { lastCommit: { sha: "b".repeat(40), subject: "Moved" }, comparison: null },
    { lastCommit: null, comparison: null },
    { lastCommit: { sha: branchSha("50%#&,ü") }, comparison: { aheadBy: 2 } },
  ]);
  expect(JSON.stringify(page)).not.toMatch(/0{40}|synthetic-private-value/);
});

it("shares the GraphQL pause between reviews and branches", async () => {
  await setupBranches();
  const reset = Math.floor(Date.now() / 1000) + 120;
  const headers = {
    "x-ratelimit-resource": "graphql",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(reset),
  };
  server.handlers[graphql] = () =>
    Response.json({ errors: [{ message: "API rate limit exceeded" }] }, { headers });
  expect((await data(await readBranchPage())).details).toBe("unavailable");
  const where = { key: "github|graphql|11|22" };
  expect(Number((await db.rateLimit.findUniqueOrThrow({ where })).lastRequest)).toBe(reset * 1000);
  expect(await db.gitHubPause.count({ where: { key: "11|22" } })).toBe(0);
  server.calls.mockClear();
  expect((await data(await readBranchPage(owner))).details).toBe("unavailable");
  expect((await data(await readPulls())).reviews).toBe("unavailable");
  expect(paths()).not.toContain(graphql);
});

it.each([
  [200, { errors: [{ message: "You have exceeded a secondary rate limit" }] }, {}],
  [403, { message: "secondary rate limit" }, {}],
  [200, {}, { "retry-after": "90" }],
] as const)(
  "pauses the installation after a branch query limit (%i)",
  async (status, body, headers) => {
    await setupBranches();
    try {
      server.handlers[graphql] = () => Response.json(body, { status, headers });
      expect(await data(await readBranchPage())).toMatchObject({
        names: branchNames,
        details: "unavailable",
      });
      expect(paths()).toEqual(branchCalls);
      server.calls.mockClear();
      expect((await readBranchPage(owner)).status).toBe(503);
      expect(server.calls).not.toHaveBeenCalled();
    } finally {
      await db.gitHubPause.deleteMany();
    }
  },
);

it("returns the branch names when the list uses the time budget", async () => {
  await setupBranches();
  const controller = new AbortController();
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 6000 ? controller.signal : timeout(ms),
  );
  during(branches, async () => controller.abort());
  expect(await data(await readBranchPage())).toMatchObject({
    names: branchNames,
    details: "unavailable",
  });
  expect(paths()).toEqual(branchCalls.filter((path) => path !== graphql));
});

const commits = "/repos/" + repo.full_name + "/commits";
const commitCalls = [...lookup.slice(0, 3), commits, "/installation/token"];
const gitPerson = { name: hidden + "@example.com", email: hidden + "@example.com" };
const gitCommit = (i: number, author?: object | null) => ({
  sha: branchSha("commit " + i),
  author: author && { ...privateFields, ...author },
  committer: { login: "web-flow", type: "User" },
  commit: {
    message: "Change " + i + "\n\nCo-authored-by: " + gitPerson.name,
    author: { ...gitPerson, date: "2026-01-02T03:04:05Z" },
    committer: { ...gitPerson, date: "2026-01-02T03:04:05Z" },
  },
});
const readCommitPage = (person = member, query: Record<string, string> = {}) =>
  request(
    person,
    "listGitHubCommits",
    undefined,
    undefined,
    "?" + new URLSearchParams({ revision: "1", ...query }),
  );
async function detailCode(response: Response, status = 409) {
  expect(response.status).toBe(status);
  const { error } = await response.json();
  return error.details?.[0]?.code;
}

it("gives the linked account of each commit and no Git name or email", async () => {
  await seed();
  await fresh();
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  server.handlers[commits] = () =>
    Response.json([
      gitCommit(1, { login: "reader", type: "User" }),
      gitCommit(2, { login: "check[bot]", type: "Bot" }),
      gitCommit(3, null),
      gitCommit(4),
      { ...gitCommit(5), author: {} },
    ]);
  for (const person of [owner, member]) {
    server.calls.mockClear();
    const page = await data(await readCommitPage(person));
    expect(paths()).toEqual(commitCalls);
    expect(new URL(server.calls.mock.calls[3]![0]).searchParams.has("sha")).toBe(false);
    expect(page.items.map(({ author }: { author: unknown }) => author)).toEqual([
      { login: "reader", type: "user" },
      { login: "check[bot]", type: "bot" },
      null,
      null,
      null,
    ]);
    expect(page.items[0].subject).toBe("Change 1");
    expect(JSON.stringify(page)).not.toMatch(/synthetic-private-value|@|web-flow/);
  }
  expect(lines.join("")).not.toContain(hidden);
});

it.each(["release/one", "50%", "a#b&c=d+e,f", "ветка/ü"])(
  "reads and pages the commits of the branch %s",
  async (branch) => {
    await seed();
    await fresh();
    let next = branch;
    server.handlers[commits] = (url) => {
      expect([...url.searchParams.keys()].sort()).toEqual(["page", "per_page", "sha"]);
      expect(url.searchParams.get("sha")).toBe(branch);
      const page = Number(url.searchParams.get("page"));
      url.searchParams.set("page", String(page + 1));
      url.searchParams.set("sha", next);
      const link = "<" + url.href + '>; rel="next"';
      return Response.json([gitCommit(page)], { headers: page === 1 ? { link } : {} });
    };
    const first = await data(await readCommitPage(member, { branch }));
    expect(first).toMatchObject({ items: [{ subject: "Change 1" }], hasNext: true });
    expect(paths()).toEqual(commitCalls);
    const second = await data(await readCommitPage(member, { branch, page: "2" }));
    expect(second).toMatchObject({ items: [{ subject: "Change 2" }], hasNext: false });
    next = "other";
    expect((await data(await readCommitPage(member, { branch }))).hasNext).toBe(false);
  },
);

it.each([401, 403, 404, 410])(
  "distinguishes a missing branch from lost access after a %i",
  async (status) => {
    await seed();
    await fresh();
    const events = savedEvents();
    server.handlers[commits] = () => new Response(null, { status });
    expect(await detailCode(await readCommitPage(member, { branch: "old" }))).toBe(
      "github_branch_unavailable",
    );
    expect(paths()).toEqual([...commitCalls, ...lookup, "/installation/token"]);
    expect(await slot()).toMatchObject({ accessLost: false, revision: 1 });
    expect(events()).toMatchObject([{ stage: "list", httpStatus: status }]);
    // Without a branch, the present answer stays.
    expect(await detailCode(await readCommitPage(), 503)).toBeUndefined();
    server.handlers[lookup[4]!] = () => new Response(null, { status: 502 });
    expect(await detailCode(await readCommitPage(member, { branch: "old" }), 503)).toBeUndefined();
    expect(await slot()).toMatchObject({ accessLost: false });
    server.handlers[lookup[4]!] = () => Response.json({ ...admin, permission: "read" });
    const denied = await readCommitPage(member, { branch: "old" });
    expect(await denied.clone().text()).not.toMatch(/role|connector|installation|old/i);
    expect(await detailCode(denied)).toBe("github_commit_access_lost");
    expect(await slot()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
  },
);

it("keeps the commit permission error and an empty repository with a branch", async () => {
  await seed();
  await fresh();
  server.handlers[commits] = () =>
    Response.json({ message: "Git Repository is empty." }, { status: 409 });
  expect(await data(await readCommitPage(member, { branch: "main" }))).toEqual({
    items: [],
    hasNext: false,
    limitReached: false,
  });
  // The snapshot can lack a permission that the installation has now.
  await slots.updateMany({ where: scope(), data: { listPermissions: 0 } });
  server.calls.mockClear();
  await data(await readCommitPage(member, { branch: "main" }));
  expect(paths()).toEqual(commitCalls);
  server.handlers[lookup[0]!] = () =>
    Response.json({ ...installation, permissions: { metadata: "read" } });
  expect(await detailCode(await readCommitPage(member, { branch: "main" }))).toBe(
    "github_commit_permission",
  );
});

it("gives no branch error for a denial before the commit request", async () => {
  await seed();
  await fresh();
  const respond = server.handlers[lookup[0]!]!;
  server.handlers[lookup[0]!] = () => {
    server.handlers[lookup[0]!] = respond;
    return Response.json({ ...installation, suspended_at: "2026-01-02T03:04:05Z" });
  };
  expect(await detailCode(await readCommitPage(member, { branch: "main" }), 503)).toBeUndefined();
  expect(paths()).toContain(lookup[3]);
  expect(paths()).not.toContain(commits);
  expect(await slot()).toMatchObject({ accessLost: false });
});

it("discards a missing branch after the caller or connection changes", async () => {
  const changes = [
    [404, async () => removeTeamMember(owner, id, await membership(member))],
    [409, () => transfer()],
    [409, () => change(owner, "disconnect")],
  ] as const;
  for (const [status, invalidate] of changes) {
    id = await createTeamWorkspace(db, owner.userId, [{ userId: member.userId, role: "MEMBER" }]);
    projectId = await project(id);
    await seed();
    await fresh();
    server.handlers[commits] = async () => {
      await invalidate();
      return new Response(null, { status: 404 });
    };
    const response = await readCommitPage(member, { branch: "old" });
    expect(await response.clone().text()).not.toContain("github_branch_unavailable");
    expect(response.status).toBe(status);
  }
});
