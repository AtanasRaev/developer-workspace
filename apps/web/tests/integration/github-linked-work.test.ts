import { createHash, randomUUID } from "node:crypto";
import { Client, type QueryConfig } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { readContext } from "@/modules/github-repositories/read-context";
import { workPage } from "@/modules/github-repositories/linked-work";
import { removeTeamMember, transferTeamOwnership } from "@/modules/workspaces/members";
import { operationRequest } from "../setup/authorization-fixtures";
import { detailsAnswer } from "../setup/github-app";
import { emptyWork } from "../setup/github-issues";
import { completed, prefix, teamConnection, teamProvider } from "../setup/github-team-items";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const sha = "1".repeat(40);
const branch = "Feature/ß";
const stoppedAt = new Date("2026-03-04T05:06:07.890Z");
const url = "https://github.com/testowner/testrepo/pull/42";
const receipt = () => ({ creationKey: randomUUID(), creationFingerprint: "a".repeat(64) });
const identity = {
  repositoryId: "44",
  accountId: "33",
  repositoryName: "TestOwner/BeforeRename",
  connectionRevision: 1,
};
const issue = { number: 42, title: "Example", state: "open" };
const pull = {
  ...issue,
  base: { repo: { id: 44 }, ref: "main" },
  head: { ref: branch, repo: { id: 45 } },
};
const lists = ["PullRequests", "Issues", "Branches", "Commits"] as const;
type List = (typeof lists)[number];

async function actor() {
  const person = await createSignedInUser(db, randomUUID() + "@example.com");
  const session = await db.session.findFirstOrThrow({ where: { userId: person.userId } });
  return { ...person, authMethod: "session" as const, sessionId: session.id };
}
type Actor = Awaited<ReturnType<typeof actor>>;
let owner: Actor, member: Actor, other: Actor;
let server: ReturnType<typeof teamProvider>;
let workspaceId: string, projectId: string;
const scope = () => ({ workspaceId, projectId });
async function membership(person: Actor) {
  return db.workspaceMember.findFirstOrThrow({
    where: { workspaceId, userId: person.userId },
    select: { userId: true, membershipVersion: true },
  });
}
function request(person: Actor, list: List) {
  return operationRequest(
    "listGitHub" + list,
    { cookie: person.cookie, params: { id: workspaceId, projectId }, query: "?revision=1" },
    false,
  );
}
async function items(person: Actor, list: List) {
  const res = await request(person, list);
  expect(res.status).toBe(200);
  return (await res.json()).data.items;
}
async function work(person: Actor, list: List = "PullRequests") {
  return (await items(person, list))[0].linkedWork;
}
async function task(assigned = false) {
  const row = await db.task.create({
    data: {
      ...scope(),
      title: "Local task",
      type: "FEATURE",
      status: "IN_PROGRESS",
      creationKey: randomUUID(),
      archivedAt: stoppedAt,
    },
  });
  if (assigned)
    await db.teamTaskAssignment.create({
      data: { ...scope(), taskId: row.id, userId: member.userId },
    });
  return row.id;
}
async function session(person: Actor | null) {
  return completed(workspaceId, projectId, person?.userId ?? null, stoppedAt);
}
async function taskPr(taskId: string, address = url) {
  return (
    await db.taskPullRequestLink.create({
      data: { ...scope(), ...receipt(), taskId, url: address },
    })
  ).id;
}
async function sessionPr(
  sessionId: string,
  extra: { repositoryId?: string; accountId?: string | null; number?: bigint } = {},
) {
  return (
    await db.completedTimerSessionPullRequest.create({
      data: {
        ...scope(),
        ...identity,
        creationKey: randomUUID(),
        sessionId,
        number: 42n,
        ...extra,
      },
    })
  ).id;
}
const targets = {
  Issues: { kind: "ISSUE", issueNumber: 42n, issueNodeId: "issue" },
  Branches: { kind: "BRANCH", branchName: branch, initialTipSha: sha },
  Commits: { kind: "COMMIT", commitSha: sha },
} as const;
async function attach(
  parent: { taskId: string } | { sessionId: string },
  list: keyof typeof targets,
  extra: { repositoryId?: string; accountId?: string } = {},
) {
  const value = { Issues: "42", Branches: branch, Commits: sha }[list];
  const row = await db.gitHubAttachment.create({
    data: {
      ...scope(),
      ...parent,
      ...identity,
      ...receipt(),
      ...targets[list],
      ...extra,
      createdBy: owner.userId,
      targetKey: createHash("sha256").update(value).digest("hex"),
    },
  });
  return row.id;
}
beforeAll(async () => {
  await resetTestDatabase(db);
  [owner, member, other] = await Promise.all([actor(), actor(), actor()]);
});
beforeEach(async () => {
  await db.rateLimit.deleteMany();
  workspaceId = await createTeamWorkspace(
    db,
    owner.userId,
    [member, other].map(({ userId }) => ({ userId, role: "MEMBER" })),
  );
  projectId = (
    await db.project.create({ data: { workspaceId, name: "Example", creationKey: randomUUID() } })
  ).id;
  await db.projectGitHubRepository.create({
    data: teamConnection(workspaceId, projectId, owner.userId),
  });
  server = teamProvider();
  const { handlers } = server;
  handlers["/graphql"] = (_, init) => Response.json(detailsAnswer(init));
  handlers[prefix + "pulls"] = () => Response.json([pull, { ...pull, number: 43 }]);
  handlers[prefix + "issues"] = () => Response.json([issue, { ...issue, number: 43 }]);
  handlers[prefix + "branches"] = () =>
    Response.json([{ name: branch }, { name: branch.toLowerCase() }]);
  handlers[prefix + "commits"] = () =>
    Response.json(
      [sha, "2".repeat(40)].map((sha) => ({
        sha,
        commit: { message: "Example", committer: { date: stoppedAt } },
      })),
    );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it.each(lists)(
  "returns only visible %s work and applies current assignment even on an archived task",
  async (list) => {
    const taskId = await task(true),
      sessionId = await session(member);
    const taskLink =
      list === "PullRequests" ? await taskPr(taskId) : await attach({ taskId }, list);
    const before = await items(other, list);
    const sessionLink =
      list === "PullRequests" ? await sessionPr(sessionId) : await attach({ sessionId }, list);
    const expected = {
      id: taskId,
      linkId: taskLink,
      ...(list === "PullRequests" ? { revision: 0 } : {}),
      title: "Local task",
      status: "IN_PROGRESS",
      archived: true,
      canRemove: true,
    };
    expect(await items(other, list)).toEqual(before);
    expect(before[0].linkedWork).toEqual({
      ...emptyWork,
      tasks: [{ ...expected, canRemove: false }],
    });
    for (const person of [owner, member]) {
      const page = await items(person, list);
      expect(page[0].linkedWork).toEqual({
        ...emptyWork,
        tasks: [expected],
        sessions: [
          {
            id: sessionId,
            linkId: sessionLink,
            canRemove: true,
            stoppedAt: stoppedAt.toISOString(),
            gitContext: null,
          },
        ],
      });
      expect(page[1].linkedWork).toEqual(emptyWork);
      if (list === "PullRequests")
        expect(page[0]).toMatchObject({ headBranch: branch, baseBranch: "main", isFork: true });
    }
    await db.teamTaskAssignment.deleteMany({ where: scope() });
    expect((await work(member, list)).tasks[0].canRemove).toBe(false);
    expect((await work(owner, list)).tasks[0].canRemove).toBe(true);
  },
);

it.each([
  { state: "named", branch: "old/branch" },
  { state: "detached" },
  { state: "unborn", branch: "future" },
])("returns the stored $state snapshot to the Owner", async (gitContext) => {
  const sessionId = await session(null);
  const { startRequestKey } = await db.completedTimerSession.findUniqueOrThrow({
    where: { id: sessionId },
  });
  await db.projectTimerRequest.updateMany({
    where: { workspaceId, requestKey: startRequestKey },
    data: { gitCheckoutState: gitContext.state, gitBranch: gitContext.branch ?? null },
  });
  await sessionPr(sessionId);
  expect((await work(owner)).sessions[0].gitContext).toEqual(gitContext);
  expect(await work(member)).toEqual(emptyWork);
});

it("filters hidden sessions before both limits and orders each set by descending link ID", async () => {
  const tasks = [],
    sessions = [];
  for (let i = 0; i < 6; i++) {
    tasks.push(await taskPr(await task()));
    sessions.push(await sessionPr(await session(member)));
    if (i === 4) {
      expect(await work(member)).toMatchObject({ hasMoreTasks: false, hasMoreSessions: false });
    }
  }
  for (let i = 0; i < 6; i++) await sessionPr(await session(i === 0 ? null : other));
  const page = await work(member);
  expect(page).toMatchObject({ hasMoreTasks: true, hasMoreSessions: true });
  expect(page.tasks.map((t: { linkId: string }) => t.linkId)).toEqual(
    tasks.sort().reverse().slice(0, 5),
  );
  expect(page.sessions.map((s: { linkId: string }) => s.linkId)).toEqual(
    sessions.sort().reverse().slice(0, 5),
  );
  expect(await work(other)).toMatchObject({ hasMoreTasks: true, hasMoreSessions: false });
  expect(await work(owner)).toMatchObject({ hasMoreSessions: true });
});

it("separates the canonical URL from the repository, account and number of a session or attachment", async () => {
  await taskPr(await task(), url.replace("testrepo", "beforerename"));
  await taskPr(await task(), url.replace("testrepo", "another"));
  for (const change of [{ repositoryId: "45" }, { accountId: "34" }]) {
    const sessionId = await session(member);
    await sessionPr(sessionId, change);
    await attach({ sessionId }, "Issues", change);
    await attach({ taskId: await task() }, "Issues", change);
  }
  await sessionPr(await session(member), { accountId: null });
  await sessionPr(await session(member), { number: 44n });
  const first = await sessionPr(await session(null));
  expect(await work(member)).toEqual(emptyWork);
  expect(await work(owner)).toEqual({
    ...emptyWork,
    sessions: [expect.objectContaining({ linkId: first, gitContext: null })],
  });
  expect(await work(owner, "Issues")).toEqual(emptyWork);
});

it("separates projects and workspaces with the same repository and item", async () => {
  const original = scope();
  for (const separate of [false, true]) {
    if (separate) workspaceId = await createTeamWorkspace(db, owner.userId, []);
    projectId = (
      await db.project.create({ data: { workspaceId, name: "Another", creationKey: randomUUID() } })
    ).id;
    const taskId = await task(),
      sessionId = await session(member);
    await taskPr(taskId);
    await sessionPr(sessionId);
    await attach({ taskId }, "Issues");
    await attach({ sessionId }, "Issues");
  }
  ({ workspaceId, projectId } = original);
  expect(await work(owner)).toEqual(emptyWork);
  expect(await work(owner, "Issues")).toEqual(emptyWork);
});

it("reads after token cleanup, including removals and new links", async () => {
  const old = await sessionPr(await session(member));
  const taskId = await task();
  const taskLink = await taskPr(taskId);
  let added: string | undefined;
  server.handlers["/installation/token"] = async () => {
    await db.completedTimerSessionPullRequest.update({
      where: { id: old },
      data: { removedAt: new Date() },
    });
    await db.taskPullRequestLink.update({
      where: { id: taskLink },
      data: { url: null, removedAt: new Date() },
    });
    added = await sessionPr(await session(member));
    return new Response(null, { status: 204 });
  };
  const page = await work(member);
  expect(page).toEqual({ ...emptyWork, sessions: [expect.objectContaining({ linkId: added })] });
});

it.each(["remove", "transfer", "disconnect", "archive"])(
  "discards the page on %s during cleanup",
  async (change) => {
    await sessionPr(await session(member));
    server.handlers["/installation/token"] = async () => {
      switch (change) {
        case "remove":
          await removeTeamMember(owner, workspaceId, await membership(member));
          break;
        case "transfer":
          await transferTeamOwnership(owner, workspaceId, await membership(other));
          break;
        case "disconnect":
          await db.projectGitHubRepository.deleteMany({ where: scope() });
          break;
        case "archive":
          await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
          break;
      }
      return new Response(null, { status: 204 });
    };
    const res = await request(member, "PullRequests");
    expect(res.status).toBe(change === "remove" ? 404 : 409);
    expect(await res.json()).not.toHaveProperty("data");
    if (change === "remove") expect((await request(member, "Issues")).status).toBe(404);
    if (change === "transfer") {
      await db.projectGitHubRepository.deleteMany({ where: scope() });
      await db.projectGitHubRepository.create({
        data: teamConnection(workspaceId, projectId, other.userId),
      });
      delete server.handlers["/installation/token"];
      expect((await work(other)).sessions).toHaveLength(1);
      expect(await work(owner)).toEqual(emptyWork);
    }
  },
);

it("reports a local read failure as a server error", async () => {
  server.handlers["/installation/token"] = () => {
    vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("synthetic read failure"));
    return new Response(null, { status: 204 });
  };
  const res = await request(member, "Issues");
  expect(res.status).toBe(500);
  expect(await res.json()).not.toHaveProperty("data");
});

it("requires the Owner ID as well as the role and grants assignment rights only to a Member", async () => {
  await taskPr(await task(true));
  await sessionPr(await session(other));
  for (const role of ["VIEWER", "OWNER"] as const) {
    await db.workspaceMember.updateMany({
      where: { workspaceId, userId: member.userId },
      data: { role },
    });
    expect(await work(member)).toMatchObject({ tasks: [{ canRemove: false }], sessions: [] });
  }
});

it("distinguishes issue numbers from branch names with the same digest", async () => {
  const taskId = await task();
  const linkId = await attach({ taskId }, "Issues");
  server.handlers[prefix + "branches"] = () => Response.json([{ name: "42" }]);
  expect(await work(owner, "Branches")).toEqual(emptyWork);
  await db.gitHubAttachment.update({
    where: { id: linkId },
    data: {
      removedAt: new Date(),
      removedBy: owner.userId,
      issueNumber: null,
      issueNodeId: null,
      repositoryId: null,
      accountId: null,
      repositoryName: null,
      targetKey: null,
    },
  });
  expect(await work(owner, "Issues")).toEqual(emptyWork);
});

it("uses the same final authorization statement for one issue and a full page", async () => {
  const queries = vi.spyOn(Client.prototype, "query");
  for (const size of [1, 20]) {
    server.handlers[prefix + "issues"] = () =>
      Response.json(Array.from({ length: size }, (_, i) => ({ ...issue, number: 42 + i })));
    server.handlers["/installation/token"] = () => {
      queries.mockClear();
      return new Response(null, { status: 204 });
    };
    const page = await items(member, "Issues");
    expect(page).toHaveLength(size);
    const statements = queries.mock.calls.map((args) => (args[0] as unknown as QueryConfig).text);
    const links = statements.filter((sql) => sql?.includes('"GitHubAttachment"'));
    expect(links).toHaveLength(1);
    expect(links[0]).toContain('"WorkspaceMember"');
    expect(links[0]).toContain('"Session"');
    expect(links[0]).toContain('"ProjectGitHubRepository"');
    expect(links[0]).toContain('"targetKey"');
    expect(links[0]).toContain('"issueNumber"');
    // Keep the workspace and project prefixes of the lookup indexes.
    expect(links[0]).toContain('l."workspaceId" = p."workspaceId"');
    expect(links[0]).toContain('a."workspaceId" = t."workspaceId"');
    expect(links[0]).toContain('a."projectId" = t."projectId"');
    expect(server.calls).toHaveBeenCalledTimes(5);
    server.calls.mockClear();
  }
});

it("checks each assignment separately when two tasks link to the same issue", async () => {
  const assigned = await task(true);
  const unassigned = await task();
  for (const taskId of [assigned, unassigned]) await attach({ taskId }, "Issues");
  const result = await work(member, "Issues");
  expect(result.tasks).toHaveLength(2);
  expect(result.tasks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: assigned, canRemove: true }),
      expect.objectContaining({ id: unassigned, canRemove: false }),
    ]),
  );
});

it("checks both ownership fields in the snapshot before the connector check", async () => {
  await taskPr(await task());
  await sessionPr(await session(other));
  await db.workspaceMember.updateMany({
    where: { workspaceId, userId: owner.userId },
    data: { role: "MEMBER" },
  });
  const result = await readContext(owner, workspaceId, projectId, {
    page: workPage([{ number: 42, url, draft: false }], 33),
  });
  expect(result.work).toMatchObject([{ tasks: [{ canRemove: false }], sessions: [] }]);
});

it("uses the start receipt only in its own workspace", async () => {
  const sessionId = await session(other);
  const { startRequestKey } = await db.completedTimerSession.findUniqueOrThrow({
    where: { id: sessionId },
  });
  await sessionPr(sessionId);
  const second = await createTeamWorkspace(db, member.userId, []);
  const project = await db.project.create({
    data: { workspaceId: second, name: "Second", creationKey: randomUUID() },
  });
  await db.projectTimerRequest.create({
    data: {
      workspaceId: second,
      projectId: project.id,
      action: "start",
      inputRevision: 0,
      requestKey: startRequestKey,
      timerUserId: member.userId,
      memberRequestKey: randomUUID(),
    },
  });
  expect(await work(member)).toEqual(emptyWork);
});
