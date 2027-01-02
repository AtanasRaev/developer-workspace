import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { BASE_URL, sessionCookie } from "../setup/auth-request";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import {
  createTeamResources,
  date,
  operationRequest,
  writeHeaders,
  type WorkspaceFixture,
} from "../setup/authorization-fixtures";
import { publishedOperations, sessionDenialCode } from "../setup/authorization-matrix";
import { commitSha, configureRepositoryProvider, prepareApp } from "../setup/authorization-github";
import { checkoutUrl, configureBillingTest, portalUrl } from "../setup/billing";
import { exportFiles } from "../setup/export-zip";
import { code, detailsAnswer, fakeApp } from "../setup/github-app";
import { ciAnswer, ciCommit, rollup } from "../setup/github-ci";
import { repositoryUrl } from "../setup/github-pilot";
import { completed, teamConnection, teamProvider } from "../setup/github-team-items";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace, PASSWORD, type TestUser } from "../setup/users";

const db = getDb();
const person = (name: string) => createSignedInUser(db, name.toLowerCase() + "@example.com", name);
let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser;
let team: WorkspaceFixture;
let sessionId: string, otherSession: string, freeTask: string, membershipVersion: string;
let attachmentId: string, associationId: string, linkId: string;
let otherAttachment: string, otherAssociation: string;
let forbidden: string[];
const range = { from: date, to: date };
const selection = () => ({ creationKey: uuidv7(), connectionRevision: 1, number: 31 });
const attachment = () => ({ ...selection(), kind: "ISSUE", number: 42 });
const start = () => ({
  action: "start",
  revision: 0,
  projectId: team.projectId,
  requestKey: uuidv7(),
});

function call(op: string, user: TestUser, body?: object, params = {}, query?: string) {
  return operationRequest(op, {
    cookie: user.cookie,
    headers: { ...writeHeaders, "x-forwarded-for": "192.0.2.3" },
    params: { ...team, sessionId, ...params },
    body: JSON.stringify(body),
    query,
  });
}

async function data(
  op: string,
  user: TestUser,
  body?: object,
  params = {},
  status = body ? 201 : 200,
) {
  const response = await call(op, user, body, params);
  expect(response.status, op + (response.ok ? "" : await response.text())).toBe(status);
  return (await response.json()).data;
}

beforeEach(async () => {
  forbidden = ["Private client", "74291.35", "85326.47"];
  await resetTestDatabase(db);
  owner = await person("Owner");
  admin = await person("Admin");
  member = await person("Member");
  viewer = await person("Viewer");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: admin.userId, role: "ADMIN" },
    { userId: member.userId, role: "MEMBER" },
    { userId: viewer.userId, role: "VIEWER" },
  ]);
  const clientId = (await db.client.create({ data: { workspaceId: id, name: "Private client" } }))
    .id;
  const projectId = (
    await db.project.create({
      data: {
        workspaceId: id,
        name: "Bridge",
        creationKey: uuidv7(),
        clientId,
        budgetAmount: "74291.35",
        budgetCurrency: "EUR",
        revision: 1,
      },
    })
  ).id;
  const scope = { workspaceId: id, projectId };
  await db.projectRate.create({
    data: {
      ...scope,
      revision: 1,
      amount: "85326.47",
      currency: "EUR",
      effectiveAt: new Date("2026-01-01"),
    },
  });
  const task = async (title: string) => {
    const row = await db.task.create({
      data: { ...scope, title, type: "FEATURE", creationKey: uuidv7() },
    });
    return row.id;
  };
  const taskId = await task("Bridge task");
  team = { id, projectId, taskId, clientId, projectName: "Bridge", entryId: "", invoiceId: "" };
  team.entryId = (
    await data("createTimeEntry", owner, {
      creationKey: uuidv7(),
      startsAt: date + "T09:00:00Z",
      endsAt: date + "T11:00:00Z",
      description: "Owner invoice work",
      billable: true,
    })
  ).id;
  team.invoiceId = (await data("createInvoice", owner, { clientId, entryIds: [team.entryId] })).id;
  forbidden.push(clientId, team.invoiceId, team.entryId, "Owner invoice work", "170652.94");
  for (const row of await db.workspaceMember.findMany({ where: { workspaceId: id } })) {
    if (row.userId === viewer.userId) membershipVersion = row.membershipVersion!;
    else forbidden.push(row.membershipVersion!);
  }
  forbidden.push(owner.email, admin.email, member.email);
  freeTask = await task("Unassigned");
  await db.teamTaskAssignment.createMany({
    data: [
      { ...scope, taskId, userId: member.userId },
      { ...scope, taskId: await task("Owner task"), userId: owner.userId },
    ],
  });
  for (const [user, label, hour] of [
    [owner, "Owner", 11],
    [member, "Member", 13],
    [viewer, "Viewer", 15],
  ] as const) {
    const startsAt = new Date(date + "T" + hour + ":00:00Z");
    const endsAt = new Date(date + "T" + (hour + 1) + ":00:00Z");
    const sid = await completed(id, projectId, user.userId, endsAt);
    await db.completedTimerSession.update({
      where: { id: sid },
      data: { description: label + " session 42X" },
    });
    const entry = await db.timeEntry.create({
      data: {
        ...scope,
        timerUserId: user.userId,
        completedSessionId: sid,
        ...(user === viewer
          ? {
              billable: true,
              priceSegments: {
                create: {
                  startsAt,
                  endsAt,
                  rateAmount: "85326.47",
                  currency: "EUR",
                  rateRevision: 1,
                },
              },
            }
          : {}),
        creationKey: uuidv7(),
        startsAt,
        endsAt,
      },
    });
    if (user === viewer) {
      sessionId = sid;
      const draft = await data("createInvoice", owner, { clientId, entryIds: [entry.id] });
      const invoice = await data(
        "finalizeInvoice",
        owner,
        { action: "finalize" },
        { invoiceId: draft.id },
        200,
      );
      expect(invoice.number).toBe("1");
      forbidden.push(draft.id, '"number":' + JSON.stringify(invoice.number));
      continue;
    }
    otherSession = sid;
    const timer = await call("updateProjectTimer", user, {
      ...start(),
      description: label + " timer",
    });
    expect(timer.status).toBe(200);
    const runningSince = new Date(date + "T" + (hour + 1) + ":30:00Z");
    await db.teamProjectTimer.update({
      where: { workspaceId_userId: { workspaceId: id, userId: user.userId } },
      data: { runningSince, lastTransitionAt: runningSince },
    });
    forbidden.push(
      sid,
      entry.id,
      label + " session 42X",
      label + " timer",
      startsAt.toISOString(),
      endsAt.toISOString(),
      runningSince.toISOString().slice(0, 19),
    );
  }
  await db.projectGitHubRepository.create({
    data: { ...teamConnection(id, projectId, owner.userId), listPermissions: 31 },
  });

  teamProvider();
  configureBillingTest();
  linkId = (await data("createConnectedPullRequestLink", owner, selection())).id;
  attachmentId = (await data("createTaskGitHubAttachment", owner, attachment())).id;
  associationId = (await data("createCompletedSessionAssociation", viewer, selection())).id;
  const params = { sessionId: otherSession };
  otherAttachment = (
    await data("createCompletedSessionGitHubAttachment", member, attachment(), params)
  ).id;
  otherAssociation = (await data("createCompletedSessionAssociation", member, selection(), params))
    .id;
  forbidden.push(otherAttachment, otherAssociation);
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => db.$disconnect());

function checkText(op: string, text: string) {
  for (const value of forbidden) expect(text.includes(value), op + " exposed " + value).toBe(false);
}

function check(op: string, response: [string | Record<string, string>, string | null]) {
  const [answer] = response;
  if (typeof answer === "string") {
    checkText(op, answer);
  } else {
    for (const [file, text] of Object.entries(answer)) checkText(op + " " + file, text);
  }
  checkText(op, JSON.stringify(response));
}

it("shows only the Team roster until a member shares presence and work status", async () => {
  const overview = () => data("listTeamOverview", viewer);
  const row = (user: TestUser, name: string) => ({
    userId: user.userId,
    name,
    role: name.toUpperCase(),
    isYou: user === viewer,
    online: null,
    lastActive: null,
    workStatus: null,
    project: null,
  });
  const roster = [
    row(admin, "Admin"),
    row(member, "Member"),
    row(owner, "Owner"),
    row(viewer, "Viewer"),
  ];
  expect(await overview()).toEqual(roster);
  expect(await data("listSharedWorkStatuses", viewer)).toEqual([]);
  expect(await data("listOnlineTeamMembers", viewer)).toEqual([]);
  await sharePresence();
  expect(await overview()).toEqual(
    roster.map((item) =>
      item.userId === member.userId ? { ...item, online: true, workStatus: "Working" } : item,
    ),
  );
  expect(await data("listOnlineTeamMembers", viewer)).toEqual([
    { userId: member.userId, name: "Member" },
  ]);
  expect(await data("listSharedWorkStatuses", viewer)).toEqual([
    { userId: member.userId, name: "Member", state: "Working", project: null },
  ]);
});

async function sharePresence() {
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: team.id, userId: member.userId } },
    data: {
      shareOnlinePresence: true,
      onlineUntil: new Date(Date.now() + 3600000),
      shareWorkStatus: true,
    },
  });
}

it("checks every permitted response for private Team data", async () => {
  await sharePresence();
  const self = { membershipVersion };
  const git = { query: "?revision=1" };
  const project = { contains: team.projectId, compare: true };
  const task = { contains: team.taskId, compare: true };
  const session = { contains: "Viewer session 42X" };
  const preference = { contains: membershipVersion };
  const otherTeam = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const { invitationId } = await createTeamResources(
    { ...team, id: otherTeam },
    owner,
    member,
    viewer,
  );
  const issues = repositoryUrl + "/issues/42";
  const pulls = repositoryUrl + "/pull/31";
  const cases: Record<
    string,
    {
      body?: object;
      query?: string;
      params?: Record<string, string>;
      status?: number;
      contains?: string;
      compare?: boolean;
      location?: string;
      empty?: boolean;
      fields?: object;
    }
  > = {
    getHealth: { fields: { status: "ok" } },
    getReady: { fields: { status: "ready" } },
    getOpenApiDocument: { contains: '"openapi"' },
    getMe: { contains: viewer.email },
    listWorkspaces: { contains: team.id },
    getWorkspace: { contains: "VIEWER" },
    listTeamOverview: { contains: member.userId, compare: true },
    getWorkStatusSharing: preference,
    getTeamPresencePreference: preference,
    getTeamLastActivePreference: preference,
    listSharedWorkStatuses: { contains: member.userId, compare: true },
    listOnlineTeamMembers: { contains: member.userId, compare: true },
    setWorkStatusSharing: {
      body: { ...self, shareWorkStatus: false },
      fields: { shareWorkStatus: false },
    },
    setTeamLastActivePreference: {
      body: { ...self, shareLastActive: false },
      fields: { shareLastActive: false },
    },
    setTeamPresencePreference: {
      body: { ...self, shareOnlinePresence: false },
      fields: { shareOnlinePresence: false },
    },
    recordTeamPresence: { body: self, status: 204, empty: true },
    searchProjects: { ...project, body: {}, fields: { total: 1 } },
    listProjects: project,
    getProject: project,
    listTasks: task,
    getTask: task,
    searchTasks: {
      ...task,
      body: { workspaceId: team.id },
      fields: { countsByStatus: { TODO: 3, IN_PROGRESS: 0, DONE: 0 } },
    },
    getConnectionStatus: {
      compare: true,
      fields: {
        github: {
          total: 1,
          problems: 0,
          connections: [{ projectId: team.projectId, name: "Bridge" }],
        },
        herdr: { total: 0, online: 0, devices: [] },
      },
    },
    getGitHubRepositoryConnection: { contains: "TestOwner/TestRepo" },
    listGitHubPullRequests: {
      ...git,
      fields: {
        items: [
          { number: 31, linkedWork: { sessions: [{ id: sessionId }], hasMoreSessions: false } },
        ],
      },
    },
    listGitHubBranches: {
      ...git,
      fields: { items: [{ name: "main", linkedWork: { sessions: [], hasMoreSessions: false } }] },
    },
    listGitHubCommits: {
      ...git,
      fields: { items: [{ sha: commitSha, linkedWork: { sessions: [], hasMoreSessions: false } }] },
    },
    listGitHubIssues: {
      ...git,
      fields: { items: [{ number: 42, linkedWork: { sessions: [], hasMoreSessions: false } }] },
    },
    getGitHubCiStatus: {
      query: git.query + "&sha=" + commitSha,
      fields: {
        status: "available",
        items: [{ sha: commitSha, ci: { state: "success", counts: { passed: 2, total: 2 } } }],
      },
    },
    listPullRequestLinks: { contains: linkId },
    listTaskGitHubAttachments: { contains: attachmentId },
    openTaskGitHubAttachment: { params: { attachmentId }, status: 303, location: issues },
    getCompletedTimerSession: session,
    listCompletedTimerSessions: { contains: sessionId },
    searchWorkHistory: { ...session, body: range },
    searchAllWorkHistory: { ...session, body: { ...range, workspaceId: team.id } },
    getDailyWork: { contains: team.projectId, query: "?" + new URLSearchParams(range) },
    updateCompletedTimerSession: { body: { revision: 0, description: "My edit" } },
    getProjectTimer: { fields: { state: "idle", recordedSeconds: 0 } },
    updateProjectTimer: { body: start(), fields: { state: "running", recordedSeconds: 0 } },
    setTimerDetails: { body: { taskId: team.taskId, revision: 1, description: "My timer" } },
    createCompletedSessionGitHubAttachment: { body: attachment(), status: 201, contains: "id" },
    listCompletedSessionGitHubAttachments: { contains: "ISSUE" },
    openCompletedSessionGitHubAttachment: { status: 303, location: issues },
    removeCompletedSessionGitHubAttachment: { contains: "id" },
    resolveCompletedSessionPullRequest: { params: { associationId }, status: 303, location: pulls },
    removeCompletedSessionAssociation: { body: { associationId }, contains: associationId },
    createCompletedSessionAssociation: { body: selection(), status: 201, contains: "id" },
    exportPersonalData: {},
    getHerdrAlertPreferences: { fields: { finished: false } },
    changeHerdrAlertPreferences: { body: { finished: true }, fields: { finished: true } },
    setOnboardingPreference: { body: { hidden: true }, fields: { hidden: true } },
    changePreferences: { body: { currency: "USD" }, fields: { currency: "USD" } },
    changeDisplayName: { body: { name: "Viewer" }, contains: viewer.userId },
    submitFeedback: {
      body: { category: "BUG", message: "Example" },
      status: 201,
      contains: "Example",
    },
    createBillingCheckoutSession: { body: {}, fields: { url: checkoutUrl } },
    createBillingPortalSession: { body: {}, fields: { url: portalUrl } },
    listIncomingTeamInvitations: { contains: invitationId },
    acceptTeamInvitation: { body: { invitationId }, fields: { id: invitationId } },
    createTeamWorkspace: {
      body: { name: "New Team", creationKey: uuidv7() },
      status: 201,
      contains: "New Team",
    },
    finishGitHubAuthorization: { status: 303 },
    returnFromGitHubSetup: { status: 303, location: BASE_URL + "/app" },
    verifyAccountEmail: { body: { action: "request" }, fields: { status: "sent" } },
    revokeOtherSessions: { fields: { sessions: 0 } },
    changePassword: {
      body: { currentPassword: PASSWORD, newPassword: PASSWORD + "new", revokeDevices: false },
    },
  };
  expect(Object.keys(cases).sort()).toEqual(
    publishedOperations()
      .filter((op) => !sessionDenialCode(op, "teamViewer"))
      .map((op) => op.operationId)
      .sort(),
  );
  let ownAttachment: string;
  for (const [op, input] of Object.entries(cases)) {
    if (op.startsWith("listGitHub")) {
      configureRepositoryProvider(team.id);
      const provider = fetch;
      vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
        new URL(url).pathname === "/graphql"
          ? Response.json(detailsAnswer(init))
          : provider(url, init),
      );
    }
    if (op === "getGitHubCiStatus") {
      teamProvider().handlers["/graphql"] = () =>
        Response.json(ciAnswer([ciCommit(commitSha, rollup("SUCCESS", { SUCCESS: 2 }))]));
    }
    if (
      op === "openCompletedSessionGitHubAttachment" ||
      op === "removeCompletedSessionGitHubAttachment"
    )
      input.params = { attachmentId: ownAttachment! };
    if (
      op === "listCompletedSessionGitHubAttachments" ||
      op === "removeCompletedSessionGitHubAttachment"
    )
      input.contains = ownAttachment!;
    if (op === "verifyAccountEmail")
      await db.accountEmailVerification.deleteMany({ where: { userId: viewer.userId } });
    if (op === "returnFromGitHubSetup") input.query = await prepareApp(op, viewer);
    if (op === "finishGitHubAuthorization") {
      fakeApp();
      const personal = await db.workspace.findFirstOrThrow({
        where: { ownerId: viewer.userId, type: "PERSONAL" },
      });
      const project = await db.project.create({
        data: { workspaceId: personal.id, name: "Authorization", creationKey: uuidv7() },
      });
      const { authorizeUrl } = await data(
        "changeGitHubFlow",
        viewer,
        { action: "start" },
        { id: personal.id, projectId: project.id },
        200,
      );
      const state = new URL(authorizeUrl).searchParams.get("state");
      input.query = "?" + new URLSearchParams({ code, state: state! });
      input.location = `${BASE_URL}/app/workspaces/${personal.id}/projects/${project.id}/github?github=choose`;
    }
    const response = await call(op, viewer, input.body, input.params, input.query);
    expect(response.status, op).toBe(input.status ?? 200);
    const answer =
      op === "exportPersonalData" ? await exportFiles(response) : await response.text();
    if (op === "changePassword") viewer.cookie = sessionCookie(response)!;
    if (op === "acceptTeamInvitation") {
      const joined = await db.workspaceMember.findUniqueOrThrow({
        where: { workspaceId_userId: { workspaceId: otherTeam, userId: viewer.userId } },
      });
      expect(joined.role).toBe("MEMBER");
    }
    check(op, [answer, response.headers.get("location")]);
    if (input.location) expect(response.headers.get("location"), op).toBe(input.location);
    const result =
      typeof answer === "string" && answer.startsWith("{") ? JSON.parse(answer).data : answer;

    if (input.empty || input.location) expect(answer, op).toBe("");
    else expect(answer, op).not.toBe("");
    if (input.fields) expect(result, op).toMatchObject(input.fields);
    if (op === "exportPersonalData") {
      const files = answer as Record<string, string>;
      expect(JSON.parse(files["completedTimerSessions.json"]!)).toMatchObject([{ id: sessionId }]);
      expect(JSON.parse(files["teamTimers.json"]!)).toMatchObject([{ userId: viewer.userId }]);
      expect(JSON.parse(files["teamTimerSegments.json"]!)).toEqual([]);
    }
    if (op === "setTimerDetails") expect(result.recordedSeconds).toBe(0);
    if (op === "changePassword") expect(result).toEqual({ sessions: 0, tokens: 0, devices: 0 });
    if (op === "getDailyWork") {
      const days = [{ date, seconds: 3600 }];
      expect(result.totals).toEqual(days);
      expect(result.projects).toMatchObject([{ id: team.projectId }]);
      expect(result.projects[0].days).toEqual(days);
      expect(result.otherProjects).toEqual([]);
    }
    if (op === "searchWorkHistory" || op === "searchAllWorkHistory") {
      expect(result.totals).toEqual({ rows: 1, inRangeSeconds: 3600 });
      expect(result.items).toMatchObject([
        {
          id: sessionId,
          workedSeconds: 3600,
          pausedSeconds: 0,
          inRangeSeconds: 3600,
          intervalCount: 1,
        },
      ]);
    }
    if (op === "listCompletedTimerSessions")
      expect(result).toMatchObject([{ id: sessionId, workedSeconds: 3600, pausedSeconds: 0 }]);
    if (op === "getCompletedTimerSession" || op === "updateCompletedTimerSession") {
      expect(result).toMatchObject({ workedSeconds: 3600, pausedSeconds: 0, pauses: [] });
      expect(result.intervals).toMatchObject([{ durationSeconds: 3600 }]);
      for (const interval of result.intervals) expect(interval).not.toHaveProperty("invoice");
    }
    if (op === "createCompletedSessionGitHubAttachment") {
      ownAttachment = result.id;
      expect(ownAttachment).toBeTruthy();
    }
    if (op === "updateCompletedTimerSession") {
      expect(answer).toContain("My edit");
      expect(await data("getCompletedTimerSession", viewer)).toMatchObject({
        description: "My edit",
        workedSeconds: 3600,
      });
    }
    if (op === "setTimerDetails") {
      expect(answer).toContain("My timer");
      expect(await data("getProjectTimer", viewer)).toMatchObject({
        state: "running",
        description: "My timer",
        recordedSeconds: 0,
      });
    }
    if (input.contains) expect(answer, op).toContain(input.contains);
    if (op === "getConnectionStatus") {
      expect(result.github.connections[0]).toEqual({
        workspaceId: team.id,
        projectId: team.projectId,
        name: "Bridge",
        color: null,
        icon: null,
        state: "works",
        canCheck: false,
        reason: null,
        verifiedAt: expect.any(String),
      });
    }
    if (op === "listWorkspaces") expect(answer).not.toContain(membershipVersion);
    if (
      [
        "getProject",
        "listProjects",
        "searchProjects",
        "getDailyWork",
        "searchWorkHistory",
        "searchAllWorkHistory",
      ].includes(op)
    ) {
      expect(answer, op).not.toMatch(
        /"(clientId|clientName|budget|amounts?|rate|invoice|billable|hasMissingRate)"/,
      );
    }
    if (input.compare) {
      const other = await call(op, member, input.body);
      const normalize = (text: string) => text.replace(/"isYou":(true|false)/g, '"isYou":false');
      expect(normalize(await other.text()), op).toEqual(normalize(String(answer)));
    }
  }
}, 60_000);

it("denies Team changes and checks the database after every refusal", async () => {
  for (const op of [
    "listTeamMembers",
    "listClients",
    "listProjectRates",
    "listTimeEntries",
    "getTimeEntry",
    "getProjectBudgets",
    "getProjectFigures",
    "getInvoice",
    "exportWorkspaceData",
    "listHerdrDevices",
  ]) {
    const response = await call(op, viewer);
    expect(response.status, op).toBe(403);
    check(op, [await response.text(), null]);
  }
  const name = "Changed";
  const revision = 0;
  const userId = viewer.userId;
  const self = { membershipVersion };
  const assigned = await data("setTeamTaskAssignee", owner, { userId }, {}, 200);
  expect(assigned.assignee.userId).toBe(userId);
  const writes: [string, object | undefined, Record<string, string>?][] = [
    ["renameTeamWorkspace", { name }],
    ["createProject", { name, creationKey: uuidv7() }],
    ["updateProject", { revision: 1, name }],
    ["updateProject", { revision: 1, archive: true }],
    ["updateProject", { revision: 1, clientId: null }],
    ["updateProject", { revision: 1, budget: null }],
    ["setProjectRate", { revision: 1, amount: "20", currency: "EUR" }],
    ["createTask", { title: name, type: "FEATURE", creationKey: uuidv7() }],
    ["updateTask", { revision, title: name }],
    ["updateTask", { revision, archive: true }],
    ["setTeamTaskAssignee", { userId: admin.userId }],
    ["setTeamTaskAssignee", { userId }, { taskId: freeTask }],
    ["updateTeamTaskStatus", { revision, status: "IN_PROGRESS" }],
    ["createConnectedPullRequestLink", { ...selection(), number: 32 }],
    ["removePullRequestLink", { revision }, { linkId }],
    ["createTaskGitHubAttachment", { ...attachment(), number: 43 }],
    ["removeTaskGitHubAttachment", undefined, { attachmentId }],
    ["changeGitHubRepositoryConnection", { action: "disconnect", revision: 1 }],
    ["issueTeamInvitation", { email: "guest@example.com" }],
    ["changeGitHubFlow", { action: "start" }],
    ["transferTeamOwnership", { userId, ...self }],
  ];
  for (const [op, body, params] of writes) {
    // The request helper compares all business records on each denied write.
    expect((await call(op, viewer, body, params)).status, op).toBe(403);
  }
  // The owner has not decided whether to change these two rules.
  expect((await call("leaveTeam", viewer, self)).status).toBe(409);
  expect((await call("removeTeamMember", owner, { userId, ...self })).status).toBe(409);
}, 60_000);

it("hides another member's session and its links even with the saved IDs", async () => {
  const params = {
    sessionId: otherSession,
    attachmentId: otherAttachment,
    associationId: otherAssociation,
  };
  for (const [op, body] of [
    ["getCompletedTimerSession"],
    ["updateCompletedTimerSession", { revision: 0, description: "Changed" }],
    ["listCompletedSessionGitHubAttachments"],
    ["createCompletedSessionGitHubAttachment", attachment()],
    ["createCompletedSessionAssociation", selection()],
    ["removeCompletedSessionAssociation", { associationId: otherAssociation }],
    ["openCompletedSessionGitHubAttachment"],
    ["resolveCompletedSessionPullRequest"],
    ["removeCompletedSessionGitHubAttachment"],
  ] as const) {
    const response = await call(op, viewer, body, params);
    expect(response.status, op).toBe(404);
    expect(response.headers.get("location"), op).toBeNull();
    check(op, [await response.text(), null]);
  }
});

it("uses the current role on the next request and rejects a former member", async () => {
  const workspaceId = team.id;
  const userId = viewer.userId;
  const where = { workspaceId_userId: { workspaceId, userId } };
  const project = () => data("getProject", viewer);
  const change = async (role: "MEMBER" | "ADMIN" | "VIEWER") => {
    await db.workspaceMember.update({ where, data: { role } });
    expect(await data("getWorkspace", viewer)).toMatchObject({ role });
    checkText(role, JSON.stringify(await project()));
    const history = await data("searchWorkHistory", viewer, range, {}, 200);
    checkText(role, JSON.stringify(history));
    expect(history.items).toMatchObject([{ id: sessionId, workedSeconds: 3600, intervalCount: 1 }]);
    expect(history.totals).toEqual({ rows: 1, inRangeSeconds: 3600 });
  };
  await change("MEMBER");
  const created = await data("createTask", viewer, {
    title: "Member task",
    type: "FEATURE",
    creationKey: uuidv7(),
  });
  await change("VIEWER");
  expect(
    (await call("createTask", viewer, { title: "Blocked", type: "FEATURE", creationKey: uuidv7() }))
      .status,
  ).toBe(403);
  await change("ADMIN");
  expect((await call("exportWorkspaceData", viewer)).status).toBe(200);
  await change("VIEWER");
  expect((await call("exportWorkspaceData", viewer)).status).toBe(403);
  const transfer = (from: TestUser, to: TestUser) =>
    db.$transaction([
      db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId: from.userId } },
        data: { role: "MEMBER" },
      }),
      db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId: to.userId } },
        data: { role: "OWNER" },
      }),
      db.workspace.update({ where: { id: workspaceId }, data: { ownerId: to.userId } }),
    ]);
  await transfer(owner, viewer);
  expect(await project()).toMatchObject({
    clientId: team.clientId,
    budget: { amount: "74291.35" },
  });
  expect(
    await data("getCompletedTimerSession", viewer, undefined, { sessionId: otherSession }),
  ).toMatchObject({ description: "Member session 42X" });
  await transfer(viewer, owner);
  await change("VIEWER");
  expect(
    (await call("getCompletedTimerSession", viewer, undefined, { sessionId: otherSession })).status,
  ).toBe(404);
  expect((await call("getTask", viewer, undefined, { taskId: created.id })).status).toBe(200);
  await change("MEMBER");
  expect((await call("leaveTeam", viewer, { membershipVersion })).status).toBe(200);
  expect((await call("getProject", viewer)).status).toBe(404);
  expect((await call("getProjectTimer", viewer)).status).toBe(404);
  expect((await call("searchWorkHistory", viewer, range)).status).toBe(404);
});
