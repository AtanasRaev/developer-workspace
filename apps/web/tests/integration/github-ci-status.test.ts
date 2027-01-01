import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { removeTeamMember, transferTeamOwnership } from "@/modules/workspaces/members";
import { operationRequest, writeHeaders } from "../setup/authorization-fixtures";
import { connectRepository } from "../setup/authorization-github";
import { detailsAnswer, githubUser, installation, lookup } from "../setup/github-app";
import { ciAnswer, ciCommit, ciSha, counts, rollup } from "../setup/github-ci";
import { ciInstallationPermissions, issueInstallationPermissions } from "../setup/github-pilot";
import { collaborator, prefix, teamConnection, teamProvider } from "../setup/github-team-items";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const slots = db.projectGitHubRepository;
const graphql = "/graphql";
const cleanup = "/installation/token";
const calls = [...lookup.slice(0, 3), graphql, cleanup];
const fullCheck = [...lookup.slice(0, 4), collaborator, cleanup];
const hidden = "synthetic-private-value";
type Scope = { id: string; projectId: string };

async function signIn() {
  const { userId, cookie } = await createSignedInUser(db, randomUUID() + "@example.com");
  const session = await db.session.findFirstOrThrow({ where: { userId } });
  return { userId, cookie, authMethod: "session" as const, sessionId: session.id };
}
type Actor = Awaited<ReturnType<typeof signIn>>;
let owner: Actor, member: Actor, outsider: Actor;
let team: Scope, personal: Scope;
let server: ReturnType<typeof teamProvider>;

async function project(id: string) {
  const data = { workspaceId: id, name: "Synthetic", creationKey: randomUUID() };
  return { id, projectId: (await db.project.create({ data })).id };
}
async function connect({ id, projectId }: Scope, shared: boolean) {
  const data = { ...teamConnection(id, projectId, owner.userId), listPermissions: 31 };
  const sharing = { sharingConfirmedBy: null, sharingConfirmedAt: null, sharingTextVersion: null };
  await slots.create({ data: shared ? data : { ...data, ...sharing } });
}
async function newTeam(person = owner) {
  const members = [{ userId: member.userId, role: "MEMBER" as const }];
  return project(await createTeamWorkspace(db, person.userId, members));
}
const where = ({ id, projectId }: Scope) => ({ workspaceId: id, projectId });
const slot = (scope = team) => slots.findFirstOrThrow({ where: where(scope) });
const paths = () => server.calls.mock.calls.map(([url]) => new URL(url).pathname);
const update = (data: Parameters<typeof slots.updateMany>[0]["data"], scope = team) =>
  slots.updateMany({ where: where(scope), data });
const old = () => new Date(Date.now() - 600_000);

const one = "?revision=1&sha=" + ciSha(0);
function call(person: Actor | undefined, op: string, scope = team, query = "", body?: object) {
  const options = { cookie: person?.cookie, params: scope, headers: writeHeaders, query };
  return operationRequest(op, { ...options, body: body && JSON.stringify(body) }, false);
}
const read = (person: Actor | undefined = member, scope = team, query = one) =>
  call(person, "getGitHubCiStatus", scope, query);
const list = (op: string, person = member, scope = team) =>
  call(person, "listGitHub" + op, scope, "?revision=1");
async function data(response: Response) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  return body.data;
}
async function code(response: Response, status = 409) {
  expect(response.status).toBe(status);
  return (await response.json()).error.details?.[0]?.code;
}
const capabilities = async (person = member, scope = team) =>
  (await data(await call(person, "getGitHubRepositoryConnection", scope))).capabilities;
const unavailable = { status: "unavailable", items: [] };
const success = (i = 0) => ({ sha: ciSha(i), ci: { state: "success", counts: counts(2, 2) } });

// Answer each requested commit with one check and one status, as GitHub does.
function answerCommits(init: RequestInit) {
  const { variables } = JSON.parse(String(init.body));
  const shas = Array.from({ length: 20 }, (_, i) => i)
    .filter((i) => variables["use" + i])
    .map((i) => variables["n" + i] as string);
  return ciAnswer(
    shas.map((sha) => ciCommit(sha, rollup("SUCCESS", { SUCCESS: 1 }, { SUCCESS: 1 }))),
  );
}
const complete = () => ciAnswer([ciCommit(ciSha(0), rollup("SUCCESS", { SUCCESS: 2 }))]);
const grant = (permissions: object) => {
  server.handlers[lookup[0]!] = () => Response.json({ ...installation, permissions });
};
// Run a change while GitHub answers, then give the normal answer.
function during(path: string, action: () => Promise<unknown>) {
  const respond = server.handlers[path] ?? (() => new Response(null, { status: 204 }));
  server.handlers[path] = async (url, init) => {
    server.handlers[path] = respond;
    await action();
    return respond(url, init);
  };
}
function output() {
  const lines: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  return {
    text: () => lines.join(""),
    events: () =>
      lines
        .flatMap((line) => line.split("\n"))
        .filter((line) => line.includes("github.saved_operation_failed"))
        .map((line) => JSON.parse(line)),
  };
}

beforeAll(async () => {
  await resetTestDatabase(db);
  [owner, member, outsider] = [await signIn(), await signIn(), await signIn()];
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  personal = await project(id);
});
beforeEach(async () => {
  await db.rateLimit.deleteMany();
  await db.gitHubPause.deleteMany();
  server = teamProvider();
  server.handlers[graphql] = (_, init) => Response.json(answerCommits(init));
  server.handlers[prefix + "branches"] = () => Response.json([{ name: "main" }]);
  team = await newTeam();
  await connect(team, true);
  await slots.deleteMany({ where: where(personal) });
  await connect(personal, false);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("reads 1 and 20 commits with one query and four read permissions", async () => {
  const shas = Array.from({ length: 20 }, (_, i) => ciSha(19 - i));
  const logs = output();
  for (const [person, scope] of [
    [owner, team],
    [member, team],
    [owner, personal],
  ] as const) {
    const before = await slot(scope);
    for (const ids of [shas.slice(0, 1), shas]) {
      server.calls.mockClear();
      const response = await read(person, scope, "?revision=1&sha=" + ids.join(","));
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await data(response)).toEqual({
        status: "available",
        items: ids.map((sha) => ({ ...success(), sha })),
      });
      expect(paths()).toEqual(calls);
      const bodies = server.calls.mock.calls.map(([, init]) => init.body && String(init.body));
      expect(JSON.parse(bodies[1]!)).toEqual({
        repository_ids: [44],
        permissions: { metadata: "read", contents: "read", checks: "read", statuses: "read" },
      });
      expect(JSON.parse(bodies[3]!).variables).toMatchObject({
        owner: "TestOwner",
        name: "TestRepo",
        n0: ids[0],
      });
      expect(server.calls.mock.calls[3]![1]).toMatchObject({
        method: "POST",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      });
    }
    expect(await slot(scope)).toEqual(before);
  }
  expect(logs.events()).toEqual([]);
  expect(logs.text()).toContain("github-repository/ci-status");
  expect(logs.text()).not.toMatch(/TestOwner|TestRepo|connector_org|c{20}|SUCCESS/);
});

it("returns and logs no other field of a check", async () => {
  const logs = output();
  const privateFields = { name: hidden, detailsUrl: "https://example.com/" + hidden };
  const { state, contexts } = rollup("SUCCESS", { SUCCESS: 2 });
  const commit = ciCommit(ciSha(0), {
    ...privateFields,
    state,
    contexts: { ...contexts, nodes: [privateFields] },
  });
  server.handlers[graphql] = () =>
    Response.json({ ...ciAnswer([{ ...commit, ...privateFields }]), extensions: privateFields });
  const text = await (await read()).text();
  expect(JSON.parse(text)).toEqual({ data: { status: "available", items: [success()] } });
  expect(text + logs.text()).not.toContain(hidden);
});

it.each([
  ["no commit", "?revision=1"],
  ["an empty list", "?revision=1&sha="],
  ["an invalid commit", "?revision=1&sha=main"],
  ["an upper case commit", "?revision=1&sha=" + ciSha(0).toUpperCase()],
  ["the same commit twice", one + "," + ciSha(0)],
  ["a repeated parameter", one + "&sha=" + ciSha(1)],
  ["21 commits", "?revision=1&sha=" + Array.from({ length: 21 }, (_, i) => ciSha(i + 1)).join(",")],
  ["no revision", "?sha=" + ciSha(0)],
  ["another parameter", one + "&page=1"],
])("refuses %s before GitHub", async (_, query) => {
  const response = await read(member, team, query);
  expect(response.status).toBe(400);
  expect(await response.text()).not.toMatch(/c{20}/i);
  expect(server.calls).not.toHaveBeenCalled();
});

const headers = { "x-ratelimit-resource": "graphql", "x-ratelimit-remaining": "0" };
const refused = () => ({
  ...ciAnswer([ciCommit(ciSha(0), null)]),
  errors: [{ type: "FORBIDDEN", message: hidden, path: ["repository", "c0", "statusCheckRollup"] }],
});
it.each([
  [401, () => Response.json({ message: hidden }, { status: 401 }), "unexpected_http_status", 401],
  [403, () => Response.json({ message: hidden }, { status: 403 }), "unexpected_http_status", 403],
  [404, () => Response.json({ message: hidden }, { status: 404 }), "unexpected_http_status", 404],
  [502, () => new Response("<html>" + hidden, { status: 502 }), "unexpected_http_status", 502],
  ["a timeout", () => Promise.reject(new DOMException(hidden, "TimeoutError")), "request_error"],
  ["HTML", () => new Response("<html>" + hidden), "invalid_response", 200],
  [
    "an oversized answer",
    () => Response.json({ ...complete(), extra: "x".repeat(512 * 1024) }),
    "invalid_response",
    200,
  ],
  [
    "errors with null data",
    () => Response.json({ data: null, errors: [{ message: hidden }] }),
    "invalid_response",
    200,
  ],
  ["partial data", () => Response.json(ciAnswer([])), "invalid_response", 200],
  ["a refused rollup", () => Response.json(refused()), "invalid_response", 200],
  [
    "another repository",
    () => Response.json(ciAnswer([ciCommit(ciSha(0), null)], { databaseId: 45 })),
    "invalid_response",
    200,
  ],
  [
    "another commit",
    () => Response.json(ciAnswer([ciCommit(ciSha(1), null)])),
    "invalid_response",
    200,
  ],
  [
    "the hourly limit",
    () => Response.json({ errors: [{ message: hidden }] }, { headers }),
    "provider_limit",
    200,
  ],
] as const)(
  "gives unavailable after %s and keeps the connection",
  async (_, fail, outcome, httpStatus?: number) => {
    const before = await slot();
    const logs = output();
    server.handlers[graphql] = fail;
    expect(await data(await read())).toEqual(unavailable);
    // One query and no access check. The failure cannot record a loss.
    expect(paths()).toEqual(calls);
    expect(await slot()).toEqual(before);
    // Compare all fields, so the diagnostic cannot contain anything else.
    expect(logs.events()).toEqual([
      {
        level: "warn",
        time: expect.any(String),
        event: "github.saved_operation_failed",
        correlationId: expect.stringMatching(/^[a-f\d-]{36}$/),
        stage: "ci_status",
        outcome,
        ...(httpStatus && { httpStatus }),
        msg: "GitHub saved operation failed",
      },
    ]);
    expect(logs.text()).not.toContain(hidden);
  },
);

it("gives unavailable when the access requests use the time budget", async () => {
  const controller = new AbortController();
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 6000 ? controller.signal : timeout(ms),
  );
  during(lookup[2]!, async () => controller.abort());
  expect(await data(await read())).toEqual(unavailable);
  expect(paths()).toEqual(calls.filter((path) => path !== graphql));
});

it("shares the hourly GraphQL pause with the reviews and branches in both directions", async () => {
  const reset = Math.floor(Date.now() / 1000) + 120;
  const limited = () =>
    Response.json(
      { errors: [{ message: "API rate limit exceeded" }] },
      { headers: { ...headers, "x-ratelimit-reset": String(reset) } },
    );
  server.handlers[prefix + "pulls"] = () =>
    Response.json([{ number: 7, title: "Test", state: "open", base: { repo: { id: 44 } } }]);
  const key = { key: "github|graphql|11|22" };
  for (const start of ["ci", "branches"]) {
    await db.rateLimit.deleteMany();
    server.handlers[graphql] = limited;
    if (start === "ci") expect(await data(await read())).toEqual(unavailable);
    else expect((await data(await list("Branches"))).details).toBe("unavailable");
    expect(Number((await db.rateLimit.findUniqueOrThrow({ where: key })).lastRequest)).toBe(
      reset * 1000,
    );
    expect(await db.gitHubPause.count()).toBe(0);
    server.handlers[graphql] = (_, init) => Response.json(answerCommits(init));
    server.calls.mockClear();
    expect(await data(await read(owner))).toEqual(unavailable);
    expect((await data(await list("Branches"))).details).toBe("unavailable");
    expect((await data(await list("PullRequests"))).reviews).toBe("unavailable");
    expect(paths()).not.toContain(graphql);
  }
  await db.rateLimit.update({ where: key, data: { lastRequest: 0 } });
  expect(await data(await read())).toEqual({ status: "available", items: [success()] });
});

it("keeps a complete answer that uses the last point of the hourly limit", async () => {
  server.handlers[graphql] = () => Response.json(complete(), { headers });
  expect(await data(await read())).toEqual({ status: "available", items: [success()] });
  expect(await data(await read())).toEqual(unavailable);
});

it.each([
  [200, { errors: [{ message: "You have exceeded a secondary rate limit" }] }, {}],
  [403, { message: "abuse detection" }, {}],
  [429, {}, {}],
  [200, complete(), { "retry-after": "90" }],
] as const)("pauses the installation after a query limit (%i)", async (status, body, retry) => {
  server.handlers[graphql] = () => Response.json(body, { status, headers: retry });
  expect(await data(await read())).toEqual(unavailable);
  expect(paths()).toEqual(calls);
  expect(await db.gitHubPause.count({ where: { key: "11|22" } })).toBe(1);
  server.calls.mockClear();
  expect((await read(owner)).status).toBe(503);
  expect((await list("Branches")).status).toBe(503);
  expect(server.calls).not.toHaveBeenCalled();
  expect((await slot()).accessLost).toBe(false);
});

it.each([
  ["contents", 29],
  ["checks", 23],
  ["statuses", 15],
] as const)(
  "reports a missing %s permission and never a loss",
  async (missing, listPermissions) => {
    const permissions = Object.fromEntries(
      Object.entries(ciInstallationPermissions).filter(([key]) => key !== missing),
    );
    const before = await slot();
    const logs = output();
    // The last check is recent, so GitHub removed the permission later.
    expect((await capabilities()).ci).toBe("available");
    grant(permissions);
    expect(await code(await read())).toBe("github_ci_permission");
    expect(paths()).toEqual([lookup[0], ...fullCheck]);
    const checked = await slot();
    // The automatic check records the new mask and keeps the connection and revision.
    expect(checked).toEqual({
      ...before,
      listPermissions,
      githubLogin: githubUser.login,
      verifiedAt: expect.any(Date),
    });
    expect(checked.verifiedAt!.getTime()).toBeGreaterThanOrEqual(before.verifiedAt!.getTime());
    expect(logs.events()).toMatchObject([{ outcome: "permission_missing" }]);
    server.calls.mockClear();
    expect(await code(await read())).toBe("github_ci_permission");
    expect(paths()).toEqual([lookup[0]]);
    expect(await slot()).toEqual(checked);
    // Expiry still requires a full check.
    await update({ verifiedAt: old() });
    expect(await code(await read())).toBe("github_ci_permission");
    expect(await slot()).toMatchObject({ accessLost: false, revision: 1, listPermissions });
    expect(await capabilities()).toMatchObject({
      ci: "permission_missing",
      branches: missing === "contents" ? "permission_missing" : "available",
      issues: "available",
    });
    if (missing !== "contents") await data(await list("Branches"));
    // A permission that GitHub gives later works at once, before the next check.
    grant(ciInstallationPermissions);
    expect((await data(await read())).status).toBe("available");
  },
);

it("skips the full check when Checks was never granted and only Statuses was added", async () => {
  await update({ listPermissions: 7 });
  const before = await slot();
  grant({ ...issueInstallationPermissions, statuses: "read" });
  expect(await code(await read())).toBe("github_ci_permission");
  expect(paths()).toEqual([lookup[0]]);
  expect(await slot()).toEqual(before);
});

it("does not repeat the claim of an old snapshot without the CI bits", async () => {
  // The previous version saved this mask. It cannot know the new permissions.
  await update({ listPermissions: 7 });
  const lists = { pullRequests: "available", branches: "available", issues: "available" };
  expect(await capabilities()).toMatchObject({ ...lists, ci: "permission_missing" });
  expect((await data(await read())).status).toBe("available");
  await update({ verifiedAt: old() });
  for (const person of [owner, member])
    expect(await capabilities(person)).toMatchObject({ ...lists, ci: "unknown" });
  await data(await list("Branches"));
  expect((await slot()).listPermissions).toBe(31);
  expect(await capabilities()).toMatchObject({ ...lists, ci: "available" });
  // An old snapshot with the bits stays available, as for the lists.
  await update({ verifiedAt: old() });
  expect((await capabilities()).ci).toBe("available");
  // An access event also ends the claim.
  await update({ listPermissions: 7, verifiedAt: new Date() });
  expect((await capabilities()).ci).toBe("permission_missing");
  await db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "recheckAt" = clock_timestamp()
    WHERE "projectId" = ${team.projectId}::uuid`;
  expect((await capabilities()).ci).toBe("unknown");
  await update({ permissionsRevision: null, listPermissions: null });
  expect((await capabilities()).ci).toBe("unknown");
});

const loss = { accessLost: true, url: null, lossReason: "role_lost", revision: 2 };
const membership = async (person: Actor) => {
  const { userId, membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: team.id, userId: person.userId } },
  });
  return { userId, membershipVersion };
};
const changes = {
  "a removed Member": [
    404,
    undefined,
    async () => removeTeamMember(owner, team.id, await membership(member)),
  ],
  "a transfer": [
    409,
    "github_binding_unavailable",
    async () => transferTeamOwnership(owner, team.id, await membership(member)),
  ],
  "a disconnect": [
    409,
    "github_binding_unavailable",
    () =>
      call(owner, "changeGitHubRepositoryConnection", team, "", {
        action: "disconnect",
        revision: 1,
      }),
  ],
  "a new revision": [
    409,
    "github_connection_changed",
    () => update({ revision: 2, permissionsRevision: null, listPermissions: null }),
  ],
  "a sign-out": [
    401,
    undefined,
    () => db.session.update({ where: { id: member.sessionId }, data: { expiresAt: new Date(0) } }),
  ],
  "a recorded loss": [409, "github_ci_access_lost", () => update(loss)],
  "an archive": [
    409,
    "github_archived",
    () => db.project.update({ where: { id: team.projectId }, data: { archivedAt: new Date() } }),
  ],
  "a pause": [
    503,
    undefined,
    () =>
      db.gitHubPause.create({
        data: { key: "11|22", deadline: new Date(Date.now() + 60_000), count: 1 },
      }),
  ],
} as const;
for (const [moment, path] of [
  ["before the query", lookup[2]!],
  ["during the query", graphql],
  ["before the answer", cleanup],
] as const)
  it.each(Object.keys(changes) as (keyof typeof changes)[])(
    `withholds the result after %s ${moment}`,
    async (name) => {
      const [status, detail, change] = changes[name];
      const { expiresAt } = await db.session.findUniqueOrThrow({ where: { id: member.sessionId } });
      during(path, change);
      try {
        const response = await read();
        expect(await response.clone().text()).not.toMatch(
          /success|c{20}|connector|role|installation/i,
        );
        expect(await code(response, status)).toBe(detail);
        expect(paths()).toEqual(calls.filter((p) => p !== graphql || path !== lookup[2]));
      } finally {
        await db.session.update({ where: { id: member.sessionId }, data: { expiresAt } });
      }
    },
  );

it.each([lookup[2]!, graphql, cleanup])(
  "checks access again after an event during %s",
  async (path) => {
    const event = () =>
      db.$executeRaw`UPDATE "ProjectGitHubRepository" SET "recheckAt" = clock_timestamp()
        WHERE "projectId" = ${team.projectId}::uuid`;
    const first = calls.filter((p) => p !== graphql || path !== lookup[2]);
    during(path, event);
    expect(await data(await read())).toEqual({ status: "available", items: [success()] });
    expect(paths()).toEqual([...first, ...fullCheck, ...calls]);
    // The same event with a lost role gives the loss and no result.
    server.calls.mockClear();
    during(path, async () => {
      await event();
      server.handlers[collaborator] = () => new Response(null, { status: 404 });
    });
    expect(await code(await read())).toBe("github_ci_access_lost");
    expect(paths()).toEqual([...first, ...fullCheck]);
    expect(await slot()).toMatchObject({ accessLost: true, lossReason: "role_lost" });
  },
);

it("checks expired access before the query and saves a confirmed loss", async () => {
  await update({ verifiedAt: old() });
  expect((await data(await read())).status).toBe("available");
  expect(paths()).toEqual([...fullCheck, ...calls]);
  await update({ verifiedAt: old() });
  server.calls.mockClear();
  grant({ ...ciInstallationPermissions, checks: "write" });
  const response = await read();
  expect(await response.clone().text()).not.toMatch(/checks|connector|installation|role/i);
  expect(await code(response)).toBe("github_ci_access_lost");
  expect(paths()).not.toContain(graphql);
  expect(await code(await read(member, team, one.replace("=1", "=2")))).toBe(
    "github_ci_access_lost",
  );
});

it("refuses a token with another permission set", async () => {
  for (const permissions of [
    { metadata: "read", contents: "read", checks: "read" },
    { ...ciInstallationPermissions },
    { metadata: "read", contents: "read", checks: "write", statuses: "read" },
  ]) {
    const respond = server.handlers[lookup[1]!]!;
    server.handlers[lookup[1]!] = async (url, init) =>
      Response.json({ ...(await (await respond(url, init)).json()), permissions }, { status: 201 });
    server.calls.mockClear();
    expect((await read()).status).toBe(503);
    expect(paths()).toEqual([lookup[0], lookup[1], cleanup]);
    server.handlers[lookup[1]!] = respond;
  }
  expect((await slot()).accessLost).toBe(false);
});

it("separates workspaces, Teams and projects and tells a Member nothing about the connector", async () => {
  const other = await newTeam(outsider);
  await removeTeamMember(owner, team.id, await membership(member));
  const former = await read();
  expect(former.status).toBe(404);
  const absent = await read(outsider, { ...team, id: randomUUID() });
  for (const [person, scope, status] of [
    [undefined, team, 401],
    [outsider, team, 404],
    [outsider, personal, 404],
    [member, personal, 404],
    [owner, { ...personal, projectId: team.projectId }, 404],
    [owner, { ...team, projectId: personal.projectId }, 404],
    [owner, { ...team, id: other.id }, 404],
    [outsider, { ...other, projectId: team.projectId }, 404],
    [member, other, 409],
  ] as const) {
    const response = person
      ? await read(person, scope)
      : await call(undefined, "getGitHubCiStatus", scope, one);
    expect(response.status).toBe(status);
    const { error } = await response.json();
    expect(JSON.stringify(error)).not.toMatch(
      new RegExp(`connector|role|installation|TestOwner|${githubUser.login}|${owner.userId}`, "i"),
    );
  }
  // A foreign workspace and a missing one look the same.
  const text = async (response: Response) =>
    JSON.stringify({ ...(await response.json()).error, requestId: "" });
  expect(await text(former)).toBe(await text(absent));
  expect(server.calls).not.toHaveBeenCalled();
  expect(await code(await read(owner, team, one.replace("=1", "=2")))).toBe("github_revision");
});

it("counts CI requests separately from the lists", async () => {
  const use = (counter: string) =>
    db.$executeRaw`INSERT INTO "RateLimit"(id,key,count,"lastRequest")
      VALUES (gen_random_uuid(),${`github|${counter}|${member.userId}`},30,
        (extract(epoch FROM clock_timestamp())*1000)::bigint+60000)`;
  await use("list");
  expect((await read()).status).toBe(200);
  expect((await list("Branches")).status).toBe(429);
  await db.rateLimit.deleteMany();
  await use("ci");
  server.calls.mockClear();
  expect((await read()).status).toBe(429);
  expect(server.calls).not.toHaveBeenCalled();
  expect((await list("Branches")).status).toBe(200);
  expect((await read(owner)).status).toBe(200);
});

it("keeps the lists independent of a failed CI request", async () => {
  grant(issueInstallationPermissions);
  expect(await code(await read())).toBe("github_ci_permission");
  server.handlers[graphql] = (_, init) => Response.json(detailsAnswer(init));
  expect(await data(await list("Branches"))).toMatchObject({
    names: ["main"],
    details: "available",
  });
});

it("gives unavailable for the pilot without a GitHub request", async () => {
  await slots.deleteMany({ where: where(personal) });
  await connectRepository(
    { ...personal } as Parameters<typeof connectRepository>[0],
    {
      ...owner,
    } as unknown as Parameters<typeof connectRepository>[1],
  );
  const requests = vi.mocked(fetch);
  requests.mockClear();
  expect(await data(await read(owner, personal))).toEqual(unavailable);
  expect(requests).not.toHaveBeenCalled();
  expect(await code(await read(owner, personal, one.replace("=1", "=2")))).toBe("github_revision");
  await update({ accessLost: true, url: null }, personal);
  expect(await code(await read(owner, personal))).toBe("github_ci_access_lost");
  await db.project.update({ where: { id: personal.projectId }, data: { archivedAt: new Date() } });
  try {
    expect(await code(await read(owner, personal))).toBe("github_archived");
  } finally {
    await db.project.update({ where: { id: personal.projectId }, data: { archivedAt: null } });
  }
  expect(requests).not.toHaveBeenCalled();
});
