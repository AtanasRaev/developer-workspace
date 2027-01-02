import { createHmac, randomUUID } from "node:crypto";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import type { ErrorCode } from "@devws/contracts";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import { ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import {
  alertFixture,
  createPersonalResources,
  profileFixture,
  createTeamResources,
  createWorkspaceFixture,
  date,
  enrollDevice,
  expectDenied,
  expectEquivalentDenials,
  fixtureId,
  operationRequest,
  request,
  snapshotBusinessRecords,
  writeHeaders,
  type PersonalResources,
  type WorkspaceFixture,
} from "../setup/authorization-fixtures";
import { apiAuthorizationMatrix, publishedOperations } from "../setup/authorization-matrix";
import {
  prepareApp,
  expectGitHubRedirect,
  commitSha,
  connectRepository,
} from "../setup/authorization-github";
import { repositoryUrl } from "../setup/github-pilot";
import { resetTestDatabase } from "../setup/reset-db";
import { checkoutUrl, configureBillingTest, fakeCustomerId, portalUrl } from "../setup/billing";
import { parseCsv } from "../setup/parse-csv";
import { exportFiles } from "../setup/export-zip";
import { PASSWORD, createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
const operations = publishedOperations();
type Operation = (typeof operations)[number];
type Options = Parameters<typeof request>[1];
type MachineAccess = NonNullable<(typeof apiAuthorizationMatrix)[string]["machine"]>;
const reportSecret = "a".repeat(64);
const externalId = "matrix:control";
const newName = "Matrix changed name";
let owner: TestUser;
let otherOwner: TestUser;
let teamMember: TestUser;
const newUrl = "https://github.com/example/matrix-2";
const interval = { startsAt: `${date}T13:00:00Z`, endsAt: `${date}T14:00:00Z` };
const includes = (expected: object) => expect.arrayContaining([expect.objectContaining(expected)]);
const record = (expected: object) => expect.objectContaining(expected);

async function call(id: string, options: Options, status = 200) {
  const response = await operationRequest(id, options, false);
  expect(response.status, id).toBe(status);
  return (await response.json()).data;
}

async function personalWorkspace(owner: TestUser) {
  return db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId, type: "PERSONAL" } });
}

function paramsFor(fixture: WorkspaceFixture | PersonalResources, operationId: string) {
  const params: Record<string, string> = {
    id: fixture.id,
    projectId: fixture.projectId,
    taskId: fixture.taskId,
    clientId: fixture.clientId,
    entryId: fixture.entryId,
    invoiceId: fixture.invoiceId,
  };
  if ("agent" in fixture) {
    Object.assign(params, {
      entryId: fixture.eligibleEntryId,
      deviceId: fixture.agent.deviceId,
      tokenId: fixture.tokenId,
      paymentId: fixture.paymentId,
      sessionId: fixture.sessionId,
      attachmentId: operationId.includes("Task")
        ? fixture.taskAttachmentId
        : fixture.sessionAttachmentId,
      linkId: operationId.includes("RepositoryLink")
        ? fixture.repositoryLinkId
        : fixture.pullRequestLinkId,
      associationId: operationId.includes("Herdr")
        ? fixture.herdrAssociationId
        : fixture.sessionAssociationId,
    });
  }
  return params;
}

// Pin the error code for each path field. Workspace membership and nested record failures
// have different codes even though both have HTTP status 404.
function workspaceErrors(...fields: string[]): Record<string, ErrorCode> {
  return {
    id: "WORKSPACE_NOT_FOUND",
    ...Object.fromEntries(fields.map((field) => [field, "NOT_FOUND"])),
  };
}
const pathDenialCodes: Record<string, Record<string, ErrorCode>> = {
  getWorkspace: workspaceErrors(),
  renameTeamWorkspace: workspaceErrors(),
  listTeamOverview: workspaceErrors(),
  listTeamMembers: workspaceErrors(),
  removeTeamMember: workspaceErrors(),
  transferTeamOwnership: workspaceErrors(),
  leaveTeam: workspaceErrors(),
  getWorkStatusSharing: workspaceErrors(),
  setWorkStatusSharing: workspaceErrors(),
  listSharedWorkStatuses: workspaceErrors(),
  getTeamLastActivePreference: workspaceErrors(),
  getTeamPresencePreference: workspaceErrors(),
  setTeamLastActivePreference: workspaceErrors(),
  setTeamPresencePreference: workspaceErrors(),
  recordTeamPresence: workspaceErrors(),
  listOnlineTeamMembers: workspaceErrors(),
  listOutgoingTeamInvitations: workspaceErrors(),
  issueTeamInvitation: workspaceErrors(),
  revokeTeamInvitation: workspaceErrors(),
  listClients: workspaceErrors(),
  createClient: workspaceErrors(),
  renameClient: workspaceErrors("clientId"),
  listProjects: workspaceErrors(),
  searchProjects: workspaceErrors(),
  createProject: workspaceErrors(),
  getProject: workspaceErrors("projectId"),
  updateProject: workspaceErrors("projectId"),
  searchWorkspaceInvoices: workspaceErrors(),
  exportWorkspaceInvoicesCsv: workspaceErrors(),
  exportDevelopmentCostReportCsv: workspaceErrors(),
  listInvoices: workspaceErrors("projectId"),
  createInvoice: workspaceErrors("projectId"),
  listInvoiceEntries: workspaceErrors("projectId"),
  getInvoice: workspaceErrors("projectId", "invoiceId"),
  finalizeInvoice: workspaceErrors("projectId", "invoiceId"),
  discardInvoice: workspaceErrors("projectId", "invoiceId"),
  recordInvoicePayment: workspaceErrors("projectId", "invoiceId"),
  reverseInvoicePayment: workspaceErrors("projectId", "invoiceId", "paymentId"),
  listProjectRates: workspaceErrors("projectId"),
  setProjectRate: workspaceErrors("projectId"),
  listTasks: workspaceErrors("projectId"),
  createTask: workspaceErrors("projectId"),
  getTask: workspaceErrors("projectId", "taskId"),
  updateTask: workspaceErrors("projectId", "taskId"),
  setTeamTaskAssignee: workspaceErrors("projectId", "taskId"),
  updateTeamTaskStatus: workspaceErrors("projectId", "taskId"),
  getGitHubFlow: workspaceErrors("projectId"),
  changeGitHubFlow: workspaceErrors("projectId"),
  getGitHubRepositoryConnection: workspaceErrors("projectId"),
  changeGitHubRepositoryConnection: workspaceErrors("projectId"),
  listGitHubPullRequests: workspaceErrors("projectId"),
  listGitHubBranches: workspaceErrors("projectId"),
  listGitHubCommits: workspaceErrors("projectId"),
  listGitHubIssues: workspaceErrors("projectId"),
  getGitHubCiStatus: workspaceErrors("projectId"),
  createConnectedPullRequestLink: workspaceErrors("projectId", "taskId"),
  listTaskGitHubAttachments: workspaceErrors("projectId", "taskId"),
  createTaskGitHubAttachment: workspaceErrors("projectId", "taskId"),
  openTaskGitHubAttachment: workspaceErrors("projectId", "taskId", "attachmentId"),
  removeTaskGitHubAttachment: workspaceErrors("projectId", "taskId", "attachmentId"),
  listCompletedSessionGitHubAttachments: workspaceErrors("projectId", "sessionId"),
  createCompletedSessionGitHubAttachment: workspaceErrors("projectId", "sessionId"),
  openCompletedSessionGitHubAttachment: workspaceErrors("projectId", "sessionId", "attachmentId"),
  removeCompletedSessionGitHubAttachment: workspaceErrors("projectId", "sessionId", "attachmentId"),
  setTimerDetails: workspaceErrors(),
  updateCompletedTimerSession: workspaceErrors("projectId", "sessionId"),
  getCompletedTimerSession: workspaceErrors("projectId", "sessionId"),
  listCompletedTimerSessions: workspaceErrors("projectId"),
  createCompletedSessionAssociation: workspaceErrors("projectId", "sessionId"),
  removeCompletedSessionAssociation: workspaceErrors("projectId", "sessionId"),
  resolveCompletedSessionPullRequest: workspaceErrors("projectId", "sessionId", "associationId"),
  listTimeEntries: workspaceErrors("projectId"),
  createTimeEntry: workspaceErrors("projectId"),
  getTimeEntry: workspaceErrors("projectId", "entryId"),
  updateTimeEntry: workspaceErrors("projectId", "entryId"),
  listProjectTerminalTokens: workspaceErrors("projectId"),
  issueProjectTerminalToken: workspaceErrors("projectId"),
  revokeProjectTerminalToken: workspaceErrors("projectId", "tokenId"),
  getProjectTimer: workspaceErrors(),
  updateProjectTimer: workspaceErrors(),
  searchWorkHistory: workspaceErrors(),
  getDailyWork: workspaceErrors(),
  getTimeSummary: workspaceErrors(),
  exportWorkspaceData: workspaceErrors(),
  exportTimesheetCsv: workspaceErrors(),
  getUninvoicedWork: workspaceErrors(),
  getFinanceHistory: workspaceErrors(),
  getClientTotals: workspaceErrors(),
  getProjectFigures: workspaceErrors(),
  getProjectBudgets: workspaceErrors(),
  getDevelopmentCostReport: workspaceErrors(),
  listHerdrProfiles: workspaceErrors(),
  createHerdrProfile: workspaceErrors(),
  updateHerdrProfile: workspaceErrors("profileId"),
  deleteHerdrProfile: workspaceErrors("profileId"),
  listHerdrProfileSessions: workspaceErrors("profileId"),
  changeHerdrAssignments: workspaceErrors(),
  getGitHubActivity: workspaceErrors(),
  listHerdrDevices: workspaceErrors(),
  enrollHerdrDevice: workspaceErrors(),
  renameHerdrDevice: workspaceErrors("deviceId"),
  revokeHerdrDevice: workspaceErrors("deviceId"),
  listHerdrAlerts: workspaceErrors(),
  getHerdrHistory: workspaceErrors(),
  getHerdrAlertSummary: workspaceErrors(),
  readHerdrAlerts: workspaceErrors(),
  getHerdrMonitoring: workspaceErrors(),
  listHerdrTargets: workspaceErrors(),
  createHerdrAssociation: workspaceErrors(),
  removeHerdrAssociation: workspaceErrors("associationId"),
  listRepositoryLinks: workspaceErrors("projectId"),
  createRepositoryLink: workspaceErrors("projectId"),
  updateRepositoryLink: workspaceErrors("projectId", "linkId"),
  removeRepositoryLink: workspaceErrors("projectId", "linkId"),
  listPullRequestLinks: workspaceErrors("projectId", "taskId"),
  createPullRequestLink: workspaceErrors("projectId", "taskId"),
  updatePullRequestLink: workspaceErrors("projectId", "taskId", "linkId"),
  removePullRequestLink: workspaceErrors("projectId", "taskId", "linkId"),
};

const relatedBodyFields: Record<string, string[]> = {
  changeHerdrAssignments: ["id"],
  updateProject: ["id"],
  createInvoice: ["id", "projectId"],
  setTeamTaskAssignee: ["id"],
  removeCompletedSessionAssociation: ["id", "projectId", "sessionId"],
};

function pathFields(operation: Operation) {
  return [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

function pathDenialPairs(operation: Operation) {
  if (!operation.path.includes("/workspaces/{id}")) return [];
  const fields = pathFields(operation);
  return fields.flatMap((field, index) => {
    const pairs = [{ field, foreignFields: [field], relatedBody: false }];
    const relatedBody = relatedBodyFields[operation.operationId]?.includes(field) ?? false;
    if (index < fields.length - 1 || relatedBody) {
      pairs.push({ field, foreignFields: fields.slice(index), relatedBody });
    }
    return pairs;
  });
}

const extendedOperations = new Set([
  "listTaskGitHubAttachments",
  "createTaskGitHubAttachment",
  "openTaskGitHubAttachment",
  "removeTaskGitHubAttachment",
  "listCompletedSessionGitHubAttachments",
  "createCompletedSessionGitHubAttachment",
  "openCompletedSessionGitHubAttachment",
  "removeCompletedSessionGitHubAttachment",
  "createInvoice",
  "listInvoiceEntries",
  "recordInvoicePayment",
  "reverseInvoicePayment",
  "updateTimeEntry",
  "listRepositoryLinks",
  "updateRepositoryLink",
  "removeRepositoryLink",
  "listPullRequestLinks",
  "updatePullRequestLink",
  "removePullRequestLink",
  "listCompletedTimerSessions",
  "getCompletedTimerSession",
  "updateCompletedTimerSession",
  "createCompletedSessionAssociation",
  "removeCompletedSessionAssociation",
  "resolveCompletedSessionPullRequest",
  "listProjectTerminalTokens",
  "revokeProjectTerminalToken",
  "listHerdrDevices",
  "renameHerdrDevice",
  "revokeHerdrDevice",
  "listHerdrAlerts",
  "getHerdrHistory",
  "getHerdrAlertSummary",
  "readHerdrAlerts",
  "getHerdrMonitoring",
  "createHerdrAssociation",
  "removeHerdrAssociation",
]);

interface SavedEffect {
  table: Prisma.ModelName;
  fields: Record<string, unknown>;
  count?: number;
  responseId?: true | "workspaceId" | "invoiceId" | "grantId";
  nonNull?: string;
}

// Read the saved record by its scope and expected fields. Return only its count so that
// credentials and other fields in the record cannot appear in assertion output.
async function expectSavedEffect(effect: SavedEffect, responseId?: string) {
  const fields = { ...effect.fields };
  if (effect.responseId) {
    expect(typeof responseId).toBe("string");
    fields[effect.responseId === true ? "id" : effect.responseId] = responseId;
  }
  const [row] = await db.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT count(*) AS count FROM ${Prisma.raw(`"${effect.table}"`)} AS row
    WHERE to_jsonb(row) @> ${JSON.stringify(fields)}::jsonb
    ${effect.nonNull ? Prisma.sql`AND to_jsonb(row) ->> ${effect.nonNull} IS NOT NULL` : Prisma.empty}
  `);
  expect(Number(row?.count), `Saved effect: ${effect.table}`).toBe(effect.count ?? 1);
}

interface Control {
  status?: number;
  data?: unknown;
  body?: object;
  foreignBody?: object;
  query?: string;
  changes?: Prisma.ModelName[];
  effects?: SavedEffect[];
}

async function prepare(operation: Operation) {
  const operationId = operation.operationId;
  const rule = apiAuthorizationMatrix[operationId]!;
  if (["createBillingCheckoutSession", "createBillingPortalSession"].includes(operationId)) {
    configureBillingTest();
    if (operationId === "createBillingPortalSession") {
      await db.billingCustomer.create({
        data: { userId: owner.userId, stripeCustomerId: fakeCustomerId(owner.userId) },
      });
    }
  }
  const personal = await createWorkspaceFixture(
    (await personalWorkspace(owner)).id,
    owner,
    "Matrix control project",
  );
  const ownPersonal = extendedOperations.has(operationId)
    ? await createPersonalResources(personal, owner)
    : undefined;
  const isTeam = ["teamOwner", "teamMember", "leaveTeam", "teamAssignment", "assigned"].includes(
    rule.session,
  );
  const invitationAccount = ["acceptTeamInvitation", "listIncomingTeamInvitations"].includes(
    operationId,
  );
  let fixture = ownPersonal ?? personal;
  let caller = owner;
  // Each successful control changes its own password and session cookie.
  if (operationId === "changePassword") {
    caller = await createSignedInUser(db, `matrix-password-${randomUUID()}@example.com`);
  }
  let memberId = owner.userId;
  let membershipVersion: string | null = null;
  let invitationId: string | undefined;
  if (isTeam || invitationAccount) {
    const teamOwner = invitationAccount ? otherOwner : owner;
    const member = teamMember;
    const teamId = await createTeamWorkspace(db, teamOwner.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);
    const team = await createWorkspaceFixture(teamId, teamOwner, "Matrix control Team project");
    const resources = await createTeamResources(
      team,
      teamOwner,
      member,
      invitationAccount ? owner : otherOwner,
    );
    fixture = team;
    memberId = resources.memberId;
    membershipVersion = resources.membershipVersion;
    invitationId = resources.invitationId;
    if (rule.session === "teamMember" || rule.session === "leaveTeam") caller = member;
    if (operationId === "issueTeamInvitation") {
      await call("revokeTeamInvitation", {
        cookie: owner.cookie,
        params: { id: teamId },
        headers: writeHeaders,
        body: JSON.stringify({ invitationId }),
      });
    }
    if (operationId === "getWorkStatusSharing" || operationId === "listSharedWorkStatuses") {
      await db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: teamId, userId: memberId } },
        data: { shareWorkStatus: true, shareWorkProject: true },
      });
    }
    if (operationId === "listSharedWorkStatuses") {
      const timerOptions = { cookie: member.cookie, params: { id: teamId }, headers: writeHeaders };
      const timer = await call("getProjectTimer", timerOptions);
      await call("updateProjectTimer", {
        ...timerOptions,
        body: JSON.stringify({
          action: "start",
          revision: timer.revision,
          requestKey: uuidv7(),
          projectId: team.projectId,
        }),
      });
    }
    if (
      operationId === "getTeamLastActivePreference" ||
      operationId === "getTeamPresencePreference" ||
      operationId === "recordTeamPresence" ||
      operationId === "listOnlineTeamMembers"
    ) {
      await db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: teamId, userId: memberId } },
        data: {
          shareLastActive: operationId === "getTeamLastActivePreference",
          shareOnlinePresence: true,
          onlineUntil:
            operationId === "listOnlineTeamMembers" ? new Date(Date.now() + 60_000) : null,
        },
      });
    }
  }
  const otherWorkspaceId = isTeam
    ? await createTeamWorkspace(db, otherOwner.userId)
    : (await personalWorkspace(otherOwner)).id;
  const foreignBase = await createWorkspaceFixture(
    otherWorkspaceId,
    otherOwner,
    "Matrix foreign project",
  );
  const foreignFixture =
    !isTeam && extendedOperations.has(operationId)
      ? await createPersonalResources(foreignBase, otherOwner)
      : foreignBase;
  const alertId =
    ["listHerdrAlerts", "getHerdrAlertSummary", "readHerdrAlerts"].includes(operationId) &&
    ownPersonal
      ? await alertFixture(ownPersonal)
      : undefined;
  const params = paramsFor(fixture, operationId);
  const otherParams = paramsFor(foreignFixture, operationId);
  const assignment =
    rule.session === "profileOwner" ? await profileFixture(personal.id, owner) : undefined;
  const otherAssignment =
    rule.session === "profileOwner"
      ? await profileFixture(otherWorkspaceId, otherOwner)
      : undefined;
  if (assignment && otherAssignment) {
    params.profileId = assignment.profileId;
    otherParams.profileId = otherAssignment.profileId;
  }
  const headers: Record<string, string> = { ...writeHeaders, "x-request-id": randomUUID() };
  if (rule.session === "platformAdmin") {
    await db.user.update({ where: { id: owner.userId }, data: { platformRole: "ADMIN" } });
    const feedback = await db.feedback.create({
      data: { userId: otherOwner.userId, category: "BUG", message: "Matrix feedback" },
    });
    params.feedbackId = feedback.id;
    params.userId = otherOwner.userId;
    headers[EXPECTED_FEEDBACK_UPDATED_AT_HEADER] = feedback.updatedAt.toISOString();
    if (operationId === "listPlanGrants" || operationId === "revokePlanGrant") {
      const grant = await call("createPlanGrant", {
        cookie: owner.cookie,
        params,
        headers,
        body: JSON.stringify({ plan: "PRO", reason: "Matrix existing grant" }),
      });
      params.grantId = grant.id;
    }
  }

  const needsGitHub = [
    "createTaskGitHubAttachment",
    "openTaskGitHubAttachment",
    "createCompletedSessionGitHubAttachment",
    "openCompletedSessionGitHubAttachment",
    "changeGitHubRepositoryConnection",
    "getGitHubRepositoryConnection",
    "listGitHubPullRequests",
    "listGitHubBranches",
    "listGitHubCommits",
    "listGitHubIssues",
    "getGitHubCiStatus",
    "createConnectedPullRequestLink",
    "createCompletedSessionAssociation",
    "resolveCompletedSessionPullRequest",
  ].includes(operationId);
  if (needsGitHub) {
    await connectRepository(personal, owner);
    if (operationId === "createCompletedSessionAssociation") {
      await db.completedTimerSessionPullRequest.delete({ where: { id: params.associationId } });
    }
    if (operationId === "resolveCompletedSessionPullRequest") {
      await db.completedTimerSessionPullRequest.update({
        where: { id: params.associationId },
        data: { repositoryName: "TestOwner/TestRepo", number: 31n },
      });
    }
  }

  // Each machine credential has a saved binding in the test database. Sign the actual
  // operation body, so the signature is independent of the operation's input validation.
  const tokenOptions = {
    cookie: owner.cookie,
    params: { id: personal.id, projectId: personal.projectId },
    headers: writeHeaders,
  };
  const issue = async (body: object) =>
    (await call("issueProjectTerminalToken", { ...tokenOptions, body: JSON.stringify(body) }, 201))
      .token as string;
  const timer = await issue({ control: false });
  const control = await issue({ control: true });
  const task = await issue({ purpose: "TASK_READ" });
  const device = await enrollDevice(personal.id, owner);
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", personal.id);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", personal.projectId);
  vi.stubEnv("REPORT_INTAKE_SECRET", reportSecret);
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", owner.userId);
  const reportBody = { externalId, title: "Matrix report", description: "Synthetic report" };
  const signature = (body: string, purpose: string) =>
    `sha256=${createHmac("sha256", Buffer.from(reportSecret, "hex")).update(`${purpose}\n${personal.id}\n${personal.projectId}\n`).update(body).digest("hex")}`;
  if (operationId === "changePassword" || operationId === "revokeOtherSessions") {
    headers["x-forwarded-for"] = "192.0.2.41";
  }
  if (operationId === "syncReportStatus") {
    const body = JSON.stringify(reportBody);
    await call(
      "receiveReport",
      {
        body,
        headers: {
          "content-type": "application/json",
          "x-report-signature-256": signature(body, "report.v1"),
        },
      },
      202,
    );
  }

  const { id, projectId, taskId, clientId, invoiceId } = fixture;
  const membership = { membershipVersion };
  const member = { userId: memberId };
  const project = { id: projectId };
  const selectedPull = { number: 31, connectionRevision: 1, creationKey: uuidv7() };
  const newRecord = { id: expect.any(String) };
  const newId = record(newRecord);
  const range = `?start=${date}&end=${date}`;
  const currentTimer = ["getProjectTimer", "setTimerDetails", "updateProjectTimer"].includes(
    operationId,
  )
    ? await call("getProjectTimer", { cookie: owner.cookie, params: { id } })
    : undefined;
  if (operationId === "getProjectTimer" || operationId === "setTimerDetails") {
    await call("updateProjectTimer", {
      cookie: owner.cookie,
      params: { id },
      headers: writeHeaders,
      body: JSON.stringify({
        action: "start",
        revision: currentTimer.revision,
        requestKey: uuidv7(),
        projectId,
      }),
    });
  }
  const entryId = params.entryId;
  const scopedProject = { workspaceId: id, projectId };
  const memberKey = { workspaceId: id, userId: memberId };
  const callerKey = { workspaceId: id, userId: caller.userId };
  const attachmentScope = {
    ...scopedProject,
    ...(operationId.includes("Task") ? { taskId } : { sessionId: params.sessionId }),
  };
  const createAttachment: Control = {
    body: { creationKey: uuidv7(), kind: "COMMIT", sha: commitSha, connectionRevision: 1 },
    status: 201,
    data: { ...newRecord, connectionRevision: 1 },
    changes: ["GitHubAttachment"],
    effects: [
      {
        table: "GitHubAttachment",
        fields: { ...attachmentScope, kind: "COMMIT", commitSha, repositoryId: "44" },
        responseId: true,
      },
    ],
  };
  const removeAttachment: Control = {
    data: { id: params.attachmentId },
    changes: ["GitHubAttachment"],
    effects: [
      {
        table: "GitHubAttachment",
        fields: {
          ...attachmentScope,
          id: params.attachmentId,
          repositoryId: null,
          issueNodeId: null,
        },
        nonNull: "removedAt",
      },
    ],
  };
  const listAttachments = {
    data: includes({ id: params.attachmentId, number: 42, kind: "ISSUE", canOpen: false }),
  };
  // The account survives the fixture reset between the two permitted writes.
  const displayName = `Member ${uuidv7()}`;
  const bodyAndEffect: Record<string, Control> = {
    listTaskGitHubAttachments: listAttachments,
    listCompletedSessionGitHubAttachments: listAttachments,
    createTaskGitHubAttachment: createAttachment,
    createCompletedSessionGitHubAttachment: createAttachment,
    removeTaskGitHubAttachment: removeAttachment,
    removeCompletedSessionGitHubAttachment: removeAttachment,
    openTaskGitHubAttachment: { status: 303 },
    openCompletedSessionGitHubAttachment: { status: 303 },
    getHealth: { data: { status: "ok" } },
    getReady: { data: { status: "ready" } },
    getOpenApiDocument: {},
    changeDisplayName: {
      body: { name: displayName },
      data: record({ id: owner.userId, name: displayName }),
      changes: ["User"],
      effects: [{ table: "User", fields: { id: owner.userId, name: displayName } }],
    },
    getConnectionStatus: {
      data: record({
        github: record({ connections: expect.any(Array) }),
        herdr: record({ devices: expect.any(Array) }),
      }),
    },
    getGitHubActivity: {
      query: "?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z",
      data: record({ projects: expect.any(Array) }),
    },
    getMe: { data: record({ user: record({ id: owner.userId }) }) },
    listWorkspaces: { data: includes({ id: personal.id }) },
    createTeamWorkspace: {
      body: { name: newName, creationKey: uuidv7() },
      status: 201,
      data: record({ name: newName, type: "TEAM", role: "OWNER" }),
      changes: ["Workspace", "WorkspaceMember"],
      effects: [
        {
          table: "Workspace",
          fields: { ownerId: owner.userId, name: newName, type: "TEAM" },
          responseId: true,
        },
        {
          table: "WorkspaceMember",
          fields: { userId: owner.userId, role: "OWNER" },
          responseId: "workspaceId",
        },
      ],
    },
    renameTeamWorkspace: {
      body: { name: newName },
      data: record({ id, name: newName, ownerId: owner.userId }),
      changes: ["Workspace"],
      effects: [{ table: "Workspace", fields: { id, name: newName, ownerId: owner.userId } }],
    },
    getWorkspace: { data: record({ id, ownerId: owner.userId }) },
    listTeamOverview: {
      data: includes({
        ...member,
        role: "MEMBER",
        online: null,
        lastActive: null,
        workStatus: null,
        project: null,
      }),
    },
    listTeamMembers: { data: includes({ ...member, role: "MEMBER" }) },
    removeTeamMember: {
      body: { ...membership, ...member },
      data: member,
      changes: ["WorkspaceMember"],
      effects: [{ table: "WorkspaceMember", fields: memberKey, count: 0 }],
    },
    transferTeamOwnership: {
      body: { ...membership, ...member },
      data: { ownerId: memberId },
      changes: ["Workspace", "WorkspaceMember"],
      effects: [
        { table: "Workspace", fields: { id, ownerId: memberId } },
        { table: "WorkspaceMember", fields: { ...memberKey, role: "OWNER" } },
        { table: "WorkspaceMember", fields: { ...callerKey, role: "MEMBER" } },
      ],
    },
    leaveTeam: {
      body: membership,
      data: member,
      changes: ["WorkspaceMember"],
      effects: [{ table: "WorkspaceMember", fields: callerKey, count: 0 }],
    },
    getWorkStatusSharing: {
      data: { shareWorkStatus: true, shareWorkProject: true, membershipVersion },
    },
    setWorkStatusSharing: {
      body: { ...membership, shareWorkStatus: true, shareWorkProject: true },
      data: { shareWorkStatus: true },
      changes: ["WorkspaceMember"],
      effects: [
        {
          table: "WorkspaceMember",
          fields: { ...callerKey, shareWorkStatus: true, shareWorkProject: true },
        },
      ],
    },
    listSharedWorkStatuses: {
      data: includes({
        ...member,
        state: "Working",
        project: { ...project, name: fixture.projectName, color: null, icon: null },
      }),
    },
    getTeamLastActivePreference: { data: { shareLastActive: true, membershipVersion } },
    setTeamLastActivePreference: {
      body: { ...membership, shareLastActive: true },
      data: { shareLastActive: true },
      changes: ["WorkspaceMember"],
      effects: [{ table: "WorkspaceMember", fields: { ...callerKey, shareLastActive: true } }],
    },
    getTeamPresencePreference: { data: { shareOnlinePresence: true, membershipVersion } },
    setTeamPresencePreference: {
      body: { ...membership, shareOnlinePresence: true },
      data: { shareOnlinePresence: true },
      changes: ["WorkspaceMember"],
      effects: [{ table: "WorkspaceMember", fields: { ...callerKey, shareOnlinePresence: true } }],
    },
    recordTeamPresence: {
      body: membership,
      status: 204,
      changes: ["WorkspaceMember"],
      effects: [{ table: "WorkspaceMember", fields: callerKey, nonNull: "onlineUntil" }],
    },
    listOnlineTeamMembers: { data: includes(member) },
    submitFeedback: {
      body: { category: "BUG", message: newName },
      status: 201,
      data: record({ message: newName }),
      changes: ["Feedback"],
      effects: [
        { table: "Feedback", fields: { userId: owner.userId, message: newName }, responseId: true },
      ],
    },
    createBillingCheckoutSession: {
      data: { url: checkoutUrl },
      changes: ["BillingCustomer"],
      effects: [
        {
          table: "BillingCustomer",
          fields: { userId: owner.userId, stripeCustomerId: fakeCustomerId(owner.userId) },
        },
      ],
    },
    createBillingPortalSession: {
      data: { url: portalUrl },
      changes: [],
      effects: [
        {
          table: "BillingCustomer",
          fields: { userId: owner.userId, stripeCustomerId: fakeCustomerId(owner.userId) },
        },
      ],
    },
    listAdminFeedback: { data: includes({ id: params.feedbackId }) },
    getAdminFeedback: {
      data: record({ id: params.feedbackId, user: record({ id: otherOwner.userId }) }),
    },
    updateAdminFeedback: {
      body: { adminNote: newName, status: "TRIAGED" },
      data: record({ id: params.feedbackId, adminNote: newName, status: "TRIAGED" }),
      changes: ["Feedback", "PlatformAuditEvent"],
      effects: [
        {
          table: "Feedback",
          fields: { id: params.feedbackId, adminNote: newName, status: "TRIAGED" },
        },
        {
          table: "PlatformAuditEvent",
          fields: { feedbackId: params.feedbackId, actorId: owner.userId },
        },
      ],
    },
    listAdminUsers: { data: includes({ id: otherOwner.userId }) },
    listPlanGrants: {
      data: record({
        user: record({ id: otherOwner.userId }),
        grants: includes({ id: params.grantId }),
      }),
    },
    createPlanGrant: {
      body: { plan: "PRO", reason: newName },
      data: record({ plan: "PRO", reason: newName }),
      changes: ["PlanGrant", "PlatformAuditEvent"],
      effects: [
        {
          table: "PlanGrant",
          fields: { userId: otherOwner.userId, plan: "PRO", reason: newName },
          responseId: true,
        },
        {
          table: "PlatformAuditEvent",
          fields: { targetUserId: otherOwner.userId, actorId: owner.userId },
          responseId: "grantId",
        },
      ],
    },
    revokePlanGrant: {
      data: record({ id: params.grantId, revokedAt: expect.any(String) }),
      changes: ["PlanGrant", "PlatformAuditEvent"],
      effects: [
        {
          table: "PlanGrant",
          fields: { id: params.grantId, userId: otherOwner.userId },
          nonNull: "revokedAt",
        },
      ],
    },
    changePreferences: {
      body: { currency: "USD" },
      data: { timezone: "UTC", currency: "USD", appearance: "SYSTEM" },
      changes: ["UserPreferences"],
      effects: [{ table: "UserPreferences", fields: { userId: owner.userId, currency: "USD" } }],
    },
    setOnboardingPreference: {
      body: { hidden: true },
      data: { hidden: true },
      changes: ["UserPreferences"],
      effects: [
        { table: "UserPreferences", fields: { userId: owner.userId, onboardingHidden: true } },
      ],
    },
    changePassword: {
      body: { currentPassword: PASSWORD, newPassword: PASSWORD + "new", revokeDevices: false },
      data: { sessions: 0, tokens: 0, devices: 0 },
      changes: [],
      effects: [],
    },
    revokeOtherSessions: { data: { sessions: 0 }, changes: [], effects: [] },
    verifyAccountEmail: {
      body: { action: "request" },
      data: { status: "sent" },
      changes: ["AccountEmailVerification"],
      effects: [
        { table: "AccountEmailVerification", fields: { userId: owner.userId, email: owner.email } },
      ],
    },
    listIncomingTeamInvitations: { data: includes({ id: invitationId }) },
    acceptTeamInvitation: {
      body: { invitationId },
      data: { id: invitationId },
      changes: ["TeamInvitation", "WorkspaceMember"],
      effects: [
        {
          table: "TeamInvitation",
          fields: { id: invitationId, inviteeId: owner.userId },
          nonNull: "acceptedAt",
        },
        {
          table: "WorkspaceMember",
          fields: { workspaceId: id, userId: owner.userId, role: "MEMBER" },
        },
      ],
    },
    listOutgoingTeamInvitations: { data: includes({ id: invitationId }) },
    issueTeamInvitation: {
      body: { email: otherOwner.email },
      status: 201,
      data: newId,
      changes: ["TeamInvitation"],
      effects: [
        {
          table: "TeamInvitation",
          fields: {
            workspaceId: id,
            inviteeId: otherOwner.userId,
            revokedAt: null,
            acceptedAt: null,
          },
          responseId: true,
        },
      ],
    },
    revokeTeamInvitation: {
      body: { invitationId },
      data: { id: invitationId },
      changes: ["TeamInvitation"],
      effects: [
        {
          table: "TeamInvitation",
          fields: { id: invitationId, workspaceId: id },
          nonNull: "revokedAt",
        },
      ],
    },
    listClients: { data: includes({ id: clientId }) },
    createClient: {
      body: { name: newName },
      status: 201,
      data: record({ name: newName }),
      changes: ["Client"],
      effects: [{ table: "Client", fields: { workspaceId: id, name: newName }, responseId: true }],
    },
    renameClient: {
      body: { name: newName },
      data: record({ id: clientId, name: newName }),
      changes: ["Client"],
      effects: [{ table: "Client", fields: { id: clientId, workspaceId: id, name: newName } }],
    },
    searchProjects: {
      body: {},
      changes: [],
      effects: [],
      data: record({ items: includes(project) }),
    },
    listProjects: { data: includes(project) },
    createProject: {
      body: { name: newName, creationKey: uuidv7() },
      status: 201,
      data: record({ name: newName }),
      changes: ["Project"],
      effects: [{ table: "Project", fields: { workspaceId: id, name: newName }, responseId: true }],
    },
    getProject: { data: record(project) },
    updateProject: {
      body: { revision: 1, name: newName },
      foreignBody: { revision: 1, clientId: otherParams.clientId },
      data: record({ ...project, name: newName, revision: 2 }),
      changes: ["Project"],
      effects: [
        {
          table: "Project",
          fields: { workspaceId: id, id: projectId, name: newName, revision: 2 },
        },
      ],
    },
    exportWorkspaceInvoicesCsv: { body: {}, changes: [], effects: [] },
    exportDevelopmentCostReportCsv: { query: range },
    searchWorkspaceInvoices: {
      body: {},
      changes: [],
      effects: [],
      data: record({ items: includes({ id: invoiceId }) }),
    },
    listInvoices: { data: includes({ id: invoiceId }) },
    createInvoice: {
      body: { clientId, entryIds: [entryId] },
      foreignBody: { clientId: otherParams.clientId, entryIds: [otherParams.entryId] },
      status: 201,
      data: record({ clientId, projectId }),
      changes: ["Invoice", "InvoiceLine"],
      effects: [
        {
          table: "Invoice",
          fields: { ...scopedProject, clientId, finalizedAt: null },
          responseId: true,
        },
        {
          table: "InvoiceLine",
          fields: { workspaceId: id, sourceEntryId: entryId },
          responseId: "invoiceId",
        },
      ],
    },
    listInvoiceEntries: {
      data: record({ client: record({ id: clientId }), entries: includes({ id: entryId }) }),
    },
    getInvoice: { data: record({ id: invoiceId, clientId, projectId }) },
    finalizeInvoice: {
      body: { action: "finalize" },
      data: record({ id: invoiceId, finalizedAt: expect.any(String) }),
      changes: ["Invoice"],
      effects: [
        { table: "Invoice", fields: { ...scopedProject, id: invoiceId }, nonNull: "finalizedAt" },
      ],
    },
    discardInvoice: {
      body: { action: "discard" },
      data: { id: invoiceId },
      changes: ["Invoice", "InvoiceLine"],
      effects: [
        { table: "Invoice", fields: { ...scopedProject, id: invoiceId }, count: 0 },
        { table: "InvoiceLine", fields: { invoiceId, workspaceId: id }, count: 0 },
      ],
    },
    recordInvoicePayment: {
      body: { requestId: uuidv7(), amount: "1", paymentDate: date },
      status: 201,
      data: newId,
      changes: ["InvoicePayment", "InvoicePaymentRecordId"],
      effects: [
        {
          table: "InvoicePayment",
          fields: { workspaceId: id, invoiceId, amount: 1 },
          responseId: true,
        },
      ],
    },
    reverseInvoicePayment: {
      body: { action: "reverse" },
      status: 200,
      data: newId,
      changes: ["InvoicePaymentReversal", "InvoicePaymentRecordId"],
      effects: [
        {
          table: "InvoicePaymentReversal",
          fields: { workspaceId: id, invoiceId, paymentId: params.paymentId },
          responseId: true,
        },
      ],
    },
    listProjectRates: { data: includes({ revision: 1, amount: "60.0000" }) },
    setProjectRate: {
      body: { revision: 1, amount: "70", currency: "EUR" },
      data: record({ id: projectId, revision: 2 }),
      changes: ["Project", "ProjectRate"],
      effects: [
        {
          table: "ProjectRate",
          fields: { ...scopedProject, revision: 2, amount: 70, currency: "EUR" },
        },
      ],
    },
    searchTasks: {
      body: {},
      changes: [],
      effects: [],
      data: record({ items: includes({ id: taskId }) }),
    },
    listTasks: { data: includes({ id: taskId }) },
    createTask: {
      body: { title: newName, type: "FEATURE", creationKey: uuidv7() },
      status: 201,
      data: record({ title: newName }),
      changes: ["Task"],
      effects: [{ table: "Task", fields: { ...scopedProject, title: newName }, responseId: true }],
    },
    getTask: { data: record({ id: taskId }) },
    updateTask: {
      body: { revision: 0, title: newName },
      data: record({ id: taskId, title: newName, revision: 1 }),
      changes: ["Task"],
      effects: [
        { table: "Task", fields: { ...scopedProject, id: taskId, title: newName, revision: 1 } },
      ],
    },
    setTeamTaskAssignee: {
      body: member,
      foreignBody: { userId: otherOwner.userId },
      data: record({ assignee: record(member) }),
      changes: ["TeamTaskAssignment"],
      effects: [
        { table: "TeamTaskAssignment", fields: { ...scopedProject, taskId, userId: memberId } },
      ],
    },
    updateTeamTaskStatus: {
      body: { revision: 0, status: "IN_PROGRESS" },
      data: record({ id: taskId, status: "IN_PROGRESS", revision: 1 }),
      changes: ["Task"],
      effects: [
        {
          table: "Task",
          fields: { ...scopedProject, id: taskId, status: "IN_PROGRESS", revision: 1 },
        },
      ],
    },
    finishGitHubAuthorization: { status: 303, query: await prepareApp(operationId, owner) },
    returnFromGitHubSetup: { status: 303 },
    getGitHubFlow: { data: record({ status: "expired" }) },
    changeGitHubFlow: {
      body: { action: "start" },
      data: record({ authorizeUrl: expect.any(String) }),
      changes: ["GitHubConnectionFlow"],
      effects: [
        {
          table: "GitHubConnectionFlow",
          fields: { ...scopedProject, userId: owner.userId, revision: 0 },
          nonNull: "stateHash",
        },
      ],
    },
    getGitHubRepositoryConnection: {
      data: record({ status: "verified", revision: 1, name: "TestOwner/TestRepo" }),
    },
    changeGitHubRepositoryConnection: {
      body: { action: "disconnect", revision: 1 },
      data: record({ state: record({ status: "disconnected", revision: 2 }) }),
      changes: ["ProjectGitHubRepository"],
      effects: [
        {
          table: "ProjectGitHubRepository",
          fields: { ...scopedProject, revision: 2, repositoryId: null },
        },
      ],
    },
    listGitHubPullRequests: {
      query: "?revision=1",
      data: record({ items: includes({ number: 31 }) }),
    },
    listGitHubBranches: { query: "?revision=1", data: record({ names: ["main"] }) },
    listGitHubCommits: {
      query: "?revision=1",
      data: record({ items: includes({ sha: commitSha, subject: "Matrix commit" }) }),
    },
    listGitHubIssues: {
      query: "?revision=1",
      data: record({ items: includes({ number: 42, title: "Matrix issue" }) }),
    },
    getGitHubCiStatus: {
      query: "?revision=1&sha=" + commitSha,
      data: { status: "unavailable", items: [] },
    },
    listRepositoryLinks: { data: includes({ id: params.linkId }) },
    createRepositoryLink: {
      body: { url: newUrl, creationKey: uuidv7() },
      status: 201,
      data: record({ url: newUrl }),
      changes: ["ProjectRepositoryLink"],
      effects: [
        {
          table: "ProjectRepositoryLink",
          fields: { ...scopedProject, url: newUrl },
          responseId: true,
        },
      ],
    },
    updateRepositoryLink: {
      body: { url: newUrl, revision: 0 },
      data: record({ id: params.linkId, url: newUrl, revision: 1 }),
      changes: ["ProjectRepositoryLink"],
      effects: [
        {
          table: "ProjectRepositoryLink",
          fields: { ...scopedProject, id: params.linkId, url: newUrl, revision: 1 },
        },
      ],
    },
    removeRepositoryLink: {
      body: { revision: 0 },
      data: record({ id: params.linkId, revision: 1 }),
      changes: ["ProjectRepositoryLink"],
      effects: [
        {
          table: "ProjectRepositoryLink",
          fields: { ...scopedProject, id: params.linkId, revision: 1 },
          nonNull: "removedAt",
        },
      ],
    },
    listPullRequestLinks: { data: includes({ id: params.linkId }) },
    createPullRequestLink: {
      body: { url: `${newUrl}/pull/2`, creationKey: uuidv7() },
      status: 201,
      data: record({ url: `${newUrl}/pull/2` }),
      changes: ["TaskPullRequestLink"],
      effects: [
        {
          table: "TaskPullRequestLink",
          fields: { ...scopedProject, taskId, url: `${newUrl}/pull/2` },
          responseId: true,
        },
      ],
    },
    updatePullRequestLink: {
      body: { url: `${newUrl}/pull/2`, revision: 0 },
      data: record({ id: params.linkId, url: `${newUrl}/pull/2`, revision: 1 }),
      changes: ["TaskPullRequestLink"],
      effects: [
        {
          table: "TaskPullRequestLink",
          fields: {
            ...scopedProject,
            taskId,
            id: params.linkId,
            url: `${newUrl}/pull/2`,
            revision: 1,
          },
        },
      ],
    },
    removePullRequestLink: {
      body: { revision: 0 },
      data: record({ id: params.linkId, revision: 1 }),
      changes: ["TaskPullRequestLink"],
      effects: [
        {
          table: "TaskPullRequestLink",
          fields: { ...scopedProject, taskId, id: params.linkId, revision: 1 },
          nonNull: "removedAt",
        },
      ],
    },
    createConnectedPullRequestLink: {
      body: selectedPull,
      status: 201,
      data: record({ url: `${repositoryUrl.toLowerCase()}/pull/31` }),
      changes: ["TaskPullRequestLink"],
      effects: [
        {
          table: "TaskPullRequestLink",
          fields: { ...scopedProject, taskId, url: `${repositoryUrl.toLowerCase()}/pull/31` },
          responseId: true,
        },
      ],
    },
    setTimerDetails: {
      body: {
        revision: currentTimer ? currentTimer.revision + 1 : undefined,
        taskId: null,
        description: "Test",
      },
      data: record({ description: "Test", projectId }),
      changes: ["ProjectTimer"],
      effects: [{ table: "ProjectTimer", fields: { ...scopedProject, description: "Test" } }],
    },
    updateCompletedTimerSession: {
      body: { revision: 0, description: "Test" },
      data: record({
        id: params.sessionId,
        canEditDetails: true,
        revision: 1,
        description: "Test",
      }),
      changes: ["CompletedTimerSession"],
      effects: [
        {
          table: "CompletedTimerSession",
          fields: { ...scopedProject, id: params.sessionId, description: "Test", revision: 1 },
        },
      ],
    },
    getCompletedTimerSession: { data: record({ id: params.sessionId, canEditDetails: true }) },
    listCompletedTimerSessions: { data: includes({ id: params.sessionId }) },
    createCompletedSessionAssociation: {
      body: selectedPull,
      status: 201,
      data: newId,
      changes: ["CompletedTimerSessionPullRequest"],
      effects: [
        {
          table: "CompletedTimerSessionPullRequest",
          fields: { ...scopedProject, sessionId: params.sessionId, number: 31, repositoryId: "44" },
          responseId: true,
        },
      ],
    },
    removeCompletedSessionAssociation: {
      body: { associationId: params.associationId },
      foreignBody: { associationId: otherParams.associationId },
      data: record({ id: params.associationId }),
      changes: ["CompletedTimerSessionPullRequest"],
      effects: [
        {
          table: "CompletedTimerSessionPullRequest",
          fields: { ...scopedProject, sessionId: params.sessionId, id: params.associationId },
          nonNull: "removedAt",
        },
      ],
    },
    resolveCompletedSessionPullRequest: { status: 303 },
    listTimeEntries: { data: includes({ id: entryId }) },
    createTimeEntry: {
      body: { ...interval, creationKey: uuidv7(), billable: true },
      status: 201,
      data: record({ startsAt: interval.startsAt, endsAt: interval.endsAt, billable: true }),
      changes: ["TimeEntry", "TimeEntryPriceSegment"],
      effects: [
        {
          table: "TimeEntry",
          fields: {
            ...scopedProject,
            startsAt: `${date}T13:00:00+00:00`,
            endsAt: `${date}T14:00:00+00:00`,
          },
          responseId: true,
        },
      ],
    },
    getTimeEntry: { data: record({ id: entryId }) },
    updateTimeEntry: {
      body: { ...interval, revision: 0 },
      data: record({ id: entryId, revision: 1 }),
      changes: ["TimeEntry", "TimeEntryPriceSegment"],
      effects: [
        {
          table: "TimeEntry",
          fields: {
            ...scopedProject,
            id: entryId,
            revision: 1,
            startsAt: `${date}T13:00:00+00:00`,
            endsAt: `${date}T14:00:00+00:00`,
          },
        },
      ],
    },
    listProjectTerminalTokens: { data: includes({ id: params.tokenId }) },
    issueProjectTerminalToken: {
      body: { purpose: "TASK_READ" },
      status: 201,
      data: record({ purpose: "TASK_READ", token: expect.any(String) }),
      changes: ["ProjectTerminalToken"],
      effects: [
        {
          table: "ProjectTerminalToken",
          fields: { ...scopedProject, purpose: "TASK_READ", revokedAt: null },
          responseId: true,
        },
      ],
    },
    revokeProjectTerminalToken: {
      body: {},
      data: record({ id: params.tokenId, revokedAt: expect.any(String) }),
      changes: ["ProjectTerminalToken"],
      effects: [
        {
          table: "ProjectTerminalToken",
          fields: { ...scopedProject, id: params.tokenId },
          nonNull: "revokedAt",
        },
      ],
    },
    getProjectTimer: {
      data: record({
        state: "running",
        projectId,
        revision: currentTimer ? currentTimer.revision + 1 : undefined,
      }),
    },
    updateProjectTimer: {
      body: { action: "start", projectId, revision: currentTimer?.revision, requestKey: uuidv7() },
      data: record({
        state: "running",
        projectId,
        revision: currentTimer ? currentTimer.revision + 1 : undefined,
      }),
      changes: ["ProjectTimer", "ProjectTimerRequest"],
      effects: [
        {
          table: "ProjectTimer",
          fields: {
            ...scopedProject,
            revision: currentTimer ? currentTimer.revision + 1 : undefined,
          },
          nonNull: "runningSince",
        },
      ],
    },
    searchAllWorkHistory: {
      body: { from: date, to: date, workspaceId: id },
      changes: [],
      effects: [],
      data: record({ items: includes({ id: entryId }), totals: record({ inRangeSeconds: 3600 }) }),
    },
    searchWorkHistory: {
      body: { from: date, to: date },
      changes: [],
      effects: [],
      data: record({ items: includes({ id: entryId }), totals: record({ inRangeSeconds: 3600 }) }),
    },
    getDailyWork: {
      query: `?from=${date}&to=${date}`,
      data: record({
        projects: includes({ id: projectId }),
        totals: includes({ date, seconds: 3600 }),
      }),
    },
    getTimeSummary: {
      query: `?date=${date}`,
      data: record({ selectedDate: date, selectedDay: record({ durationSeconds: 3600 }) }),
    },
    exportPersonalData: {},
    exportWorkspaceData: {},
    exportTimesheetCsv: { query: range },
    getUninvoicedWork: { data: record({ projects: expect.any(Array) }) },
    getFinanceHistory: {
      query: `?from=${date}&to=${date}&interval=day`,
      data: record({ series: expect.any(Array) }),
    },
    getClientTotals: { data: record({ rows: expect.any(Array) }) },
    getProjectFigures: {
      data: record({
        projects: includes({ projectId, trackedSeconds: record({ allTime: 3600 }) }),
      }),
    },
    getProjectBudgets: { data: record({ projects: expect.any(Array) }) },
    getDevelopmentCostReport: { query: range, data: record({ projects: includes({ projectId }) }) },
    receiveReport: {
      body: reportBody,
      status: 202,
      data: { outcome: "accepted" },
      changes: ["ExternalReport", "OutboxEvent"],
      effects: [
        {
          table: "ExternalReport",
          fields: { workspaceId: personal.id, projectId: personal.projectId, externalId },
        },
        { table: "OutboxEvent", fields: { workspaceId: personal.id }, nonNull: "reportId" },
      ],
    },
    syncReportStatus: {
      body: { externalId, sentAt: Math.floor(Date.now() / 1000) },
      data: { outcome: "waiting", processingStatus: "Pending" },
      changes: [],
      effects: [],
    },
    receiveHerdrSubmission: {
      body: {
        version: 1,
        submissionId: randomUUID(),
        streamId: randomUUID(),
        sequence: 0,
        kind: "baseline",
        sentAt: new Date().toISOString(),
        gapBeforeBaseline: false,
        observations: [],
      },
      status: 204,
      changes: ["HerdrSubmission", "HerdrDevice", "HerdrCoverage"],
      effects: [
        { table: "HerdrSubmission", fields: { workspaceId: personal.id, deviceId: device.id } },
      ],
    },
    listHerdrProfiles: { data: includes({ id: params.profileId }) },
    listHerdrProfileSessions: { data: [] },
    createHerdrProfile: {
      body: { name: newName },
      status: 201,
      data: newId,
      changes: ["HerdrAgentProfile"],
      effects: [
        {
          table: "HerdrAgentProfile",
          fields: { workspaceId: id, name: newName },
          responseId: true,
        },
      ],
    },
    updateHerdrProfile: {
      body: { revision: 1, name: newName },
      data: record({ id: params.profileId, name: newName }),
      changes: ["HerdrAgentProfile"],
      effects: [
        {
          table: "HerdrAgentProfile",
          fields: { workspaceId: id, id: params.profileId, name: newName, revision: 2 },
        },
      ],
    },
    deleteHerdrProfile: {
      body: { revision: 1 },
      data: { id: params.profileId },
      changes: ["HerdrAgentProfile"],
      effects: [
        { table: "HerdrAgentProfile", fields: { workspaceId: id, id: params.profileId }, count: 0 },
      ],
    },
    changeHerdrAssignments: {
      body: assignment,
      foreignBody: otherAssignment,
      data: record({ items: includes({ profileId: params.profileId }) }),
      changes: ["HerdrAgentSession"],
      effects: [
        {
          table: "HerdrAgentSession",
          fields: {
            workspaceId: id,
            deviceId: assignment?.deviceId,
            agentSessionId: assignment?.agentSessionId,
            profileId: params.profileId,
          },
        },
      ],
    },
    listHerdrDevices: { data: includes({ id: params.deviceId }) },
    enrollHerdrDevice: {
      body: { enroll: true },
      status: 201,
      data: record({ credential: expect.any(String) }),
      changes: ["HerdrDevice"],
      effects: [
        {
          table: "HerdrDevice",
          fields: { workspaceId: id, userId: owner.userId, revokedAt: null },
          responseId: true,
        },
      ],
    },
    renameHerdrDevice: {
      body: { name: "Desk" },
      data: record({ id: params.deviceId, name: "Desk" }),
      changes: ["HerdrDevice"],
      effects: [
        {
          table: "HerdrDevice",
          fields: { workspaceId: id, userId: owner.userId, id: params.deviceId, name: "Desk" },
        },
      ],
    },
    revokeHerdrDevice: {
      body: {},
      data: record({ id: params.deviceId, revokedAt: expect.any(String) }),
      changes: ["HerdrDevice"],
      effects: [
        {
          table: "HerdrDevice",
          fields: { workspaceId: id, id: params.deviceId },
          nonNull: "revokedAt",
        },
      ],
    },
    listHerdrAlerts: { data: includes({ id: alertId, kind: "attention" }) },
    getHerdrHistory: {
      query: "?groupBy=device",
      data: record({ groups: includes({ key: params.deviceId }) }),
    },
    getHerdrAlertSummary: { data: { current: 1, unread: 1, newestId: alertId } },
    readHerdrAlerts: {
      body: { through: alertId },
      data: { through: alertId },
      changes: ["HerdrAlert"],
      effects: [
        {
          table: "HerdrAlert",
          fields: { workspaceId: id, deviceId: params.deviceId },
          nonNull: "readAt",
        },
      ],
    },
    getHerdrAlertPreferences: { data: { attention: true, errors: true, finished: false } },
    changeHerdrAlertPreferences: {
      body: { finished: true },
      data: { attention: true, errors: true, finished: true },
      changes: ["UserPreferences"],
      effects: [
        { table: "UserPreferences", fields: { userId: owner.userId, notifyFinished: true } },
      ],
    },
    getHerdrMonitoring: {
      data: record({
        devices: includes({ id: params.deviceId }),
        associations: includes({ id: params.associationId }),
      }),
    },
    listHerdrTargets: {
      query: "?type=project",
      data: record({ items: includes({ target: record({ type: "project", projectId }) }) }),
    },
    createHerdrAssociation: {
      body: {
        agent: "agent" in fixture ? fixture.agent : undefined,
        target: { type: "task", projectId, taskId },
      },
      status: 201,
      data: newId,
      changes: ["HerdrAssociation"],
      effects: [
        { table: "HerdrAssociation", fields: { ...scopedProject, taskId }, responseId: true },
      ],
    },
    removeHerdrAssociation: {
      body: {},
      data: record({ id: params.associationId }),
      changes: ["HerdrAssociation"],
      effects: [
        {
          table: "HerdrAssociation",
          fields: { workspaceId: id, id: params.associationId },
          count: 0,
        },
      ],
    },
  };
  const expected = bodyAndEffect[operationId];
  expect(expected, operationId).toBeDefined();
  if (operation.method !== "GET") {
    expect(expected!.changes, `${operationId}: changed tables`).toBeDefined();
    expect(expected!.effects, `${operationId}: saved effects`).toBeDefined();
  }
  const body = expected!.body === undefined ? undefined : JSON.stringify(expected!.body);
  const signedBody = body ?? "";
  const credentials: { allowed: MachineAccess[]; headers: Record<string, string> }[] = [
    { allowed: ["timer", "timerControl"], headers: { authorization: `Bearer ${timer}` } },
    { allowed: ["timer", "timerControl"], headers: { authorization: `Bearer ${control}` } },
    { allowed: ["taskRead"], headers: { authorization: `Bearer ${task}` } },
    { allowed: ["herdr"], headers: { authorization: `Bearer ${device.credential}` } },
    {
      allowed: ["report"],
      headers: { "x-report-signature-256": signature(signedBody, "report.v1") },
    },
    {
      allowed: ["reportStatus"],
      headers: {
        "x-report-signature-256": signature(signedBody, `report.status.v1\n${owner.userId}`),
      },
    },
  ];
  const machine =
    rule.session === "none"
      ? credentials.find((credential) => credential.allowed.includes(rule.machine!))
      : undefined;
  const options: Options = {
    params,
    headers: { ...headers, ...machine?.headers },
    body,
    query: expected!.query,
    cookie: rule.session === "none" || rule.session === "public" ? undefined : caller.cookie,
  };
  for (const [, field] of operation.path.matchAll(/\{([^}]+)\}/g)) {
    expect(params[field!], `${operationId}: ${field}`).toBeDefined();
  }
  return {
    options,
    account: caller.userId,
    otherParams,
    credentials,
    expected: expected!,
    fixture,
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

async function expectSuccess(operation: Operation, prepared: Prepared, options = prepared.options) {
  const { expected, fixture } = prepared;
  const before = expected.changes === undefined ? undefined : await snapshotBusinessRecords();
  const response = await request(operation, options, false);
  let responseId: string | undefined;
  expect(response.status, operation.operationId).toBe(expected.status ?? 200);
  if (operation.operationId === "getOpenApiDocument") {
    expect(await response.json()).toMatchObject({
      openapi: expect.any(String),
      paths: expect.objectContaining({ "/api/v1/health": expect.any(Object) }),
    });
  } else if (expected.status === 303) {
    await expectGitHubRedirect(response, operation.operationId);
  } else if (["exportPersonalData", "exportWorkspaceData"].includes(operation.operationId)) {
    const files = await exportFiles(response);
    if (operation.operationId === "exportPersonalData") {
      expect(JSON.parse(files["profile.json"]!)).toEqual(includes({ id: owner.userId }));
    } else {
      expect(JSON.parse(files["workspace.json"]!)).toEqual(includes({ id: fixture.id }));
      expect(JSON.parse(files["projects.json"]!)).toEqual(includes({ id: fixture.projectId }));
    }
  } else if (operation.operationId === "exportWorkspaceInvoicesCsv") {
    expect((await parseCsv(response)).some((row) => row[12] === fixture.invoiceId)).toBe(true);
  } else if (operation.operationId === "exportDevelopmentCostReportCsv") {
    expect((await parseCsv(response)).some((row) => row[1] === fixture.projectId)).toBe(true);
  } else if (operation.operationId === "exportTimesheetCsv") {
    expect(await response.text()).toContain(fixture.projectName);
  } else if (expected.status === 204) {
    expect(await response.text()).toBe("");
  } else {
    expect(expected.data, operation.operationId).toBeDefined();
    const { data } = await response.json();
    expect(data).toEqual(expected.data);
    responseId = data?.id;
  }
  if (before) {
    const after = await snapshotBusinessRecords();
    const changed = after
      .filter((row, index) => row.digest !== before[index]!.digest)
      .map((row) => row.table);
    expect(changed, operation.operationId).toEqual(expect.arrayContaining(expected.changes!));
    if (expected.changes!.length === 0) expect(changed).toEqual([]);
    for (const effect of expected.effects ?? []) await expectSavedEffect(effect, responseId);
  }
}

beforeAll(async () => {
  await resetTestDatabase(db);
  owner = await createSignedInUser(db, "matrix-control@example.com");
  otherOwner = await createSignedInUser(db, "matrix-other@example.com");
  teamMember = await createSignedInUser(db, "matrix-member@example.com");
});

// Keep the signed-in test accounts. Recreate every business record for the next operation.
// This also gives destructive controls and denied requests different saved records.
async function resetOperationRecords() {
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assertConnectedToTestDatabase(row?.name ?? "");
  await db.$executeRaw`TRUNCATE TABLE "Workspace", "UserPreferences", "Feedback", "PlanGrant", "PlatformAuditEvent", "AccountEmailVerification", "AuthEmailToken", "RateLimit", "InvoicePaymentRecordId", "BillingCustomer", "ProcessedStripeEvent" CASCADE`;
  await db.user.updateMany({ data: { platformRole: "USER" } });
  for (const person of [owner, otherOwner, teamMember])
    await ensurePersonalWorkspace(person.userId, db);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

it("keeps the single-field and parent-field denial pairs", () => {
  const pairs = operations.map(pathDenialPairs);
  const parentPairs = pairs.map((items) => items.filter((pair) => pair.foreignFields.length > 1));
  expect(parentPairs.flat()).toHaveLength(104);
  expect(parentPairs.filter((items) => items.length > 0)).toHaveLength(64);
  expect(
    pairs.flat().filter((pair) => pair.foreignFields.length === 1 && !pair.relatedBody),
  ).toHaveLength(222);
  expect(pairs.flat().filter((pair) => pair.relatedBody)).toHaveLength(8);
});

it.each(operations)(
  "$operationId: valid control, credential types and path IDs",
  async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    await resetOperationRecords();
    let prepared = await prepare(operation);
    await expectSuccess(operation, prepared);
    if (operation.method !== "GET") {
      // The control may consume an invitation, a revision, a draft invoice or another saved
      // record. Prepare a second valid request before testing denials. Verify it again after them.
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await resetOperationRecords();
      prepared = await prepare(operation);
    }
    const { options, credentials, otherParams } = prepared;
    const commonHeaders = { ...options?.headers };
    delete commonHeaders.authorization;
    delete commonHeaders["x-report-signature-256"];
    if (operation.operationId.includes("GitHubAttachment")) {
      const mixed = await request(operation, {
        ...options,
        headers: { ...commonHeaders, ...credentials[0]!.headers },
      });
      expect(mixed.status).toBe(400);
      expect((await mixed.json()).error).toMatchObject({
        code: "VALIDATION_ERROR",
        details: [{ code: "mixed_credentials" }],
      });
    }
    for (const credential of credentials) {
      if (rule.machine && credential.allowed.includes(rule.machine)) continue;
      const denied = {
        ...options,
        cookie: undefined,
        headers: { ...commonHeaders, ...credential.headers },
      };
      if (rule.anonymous === 200) await expectSuccess(operation, prepared, denied);
      else if (rule.anonymous === 303) {
        const response = await request(operation, denied);
        expect(response.status).toBe(303);
        expect(new URL(response.headers.get("location")!).pathname).toBe("/app");
        expect(new URL(response.headers.get("location")!).search).toBe("?github=failed");
      } else await expectDenied(await request(operation, denied), rule.anonymous);
    }
    if (operation.path.includes("/workspaces/{id}")) {
      for (const matching of [false, true]) {
        await expectDenied(
          await request(operation, {
            ...options,
            cookie: otherOwner.cookie,
            headers: {
              ...options.headers,
              ...(matching && { "x-expected-user-id": otherOwner.userId }),
            },
          }),
          "WORKSPACE_NOT_FOUND",
        );
        const fields = pathFields(operation);
        const codes = pathDenialCodes[operation.operationId];
        expect(codes, operation.operationId).toBeDefined();
        expect(Object.keys(codes!).sort()).toEqual([...fields].sort());
        for (const { field, foreignFields, relatedBody } of pathDenialPairs(operation)) {
          // Use the same descendant records and body in both requests.
          const foreignParams = { ...options?.params };
          for (const foreignField of foreignFields) {
            expect(
              otherParams[foreignField],
              `${operation.operationId}: ${foreignField}`,
            ).toBeDefined();
            foreignParams[foreignField] = otherParams[foreignField]!;
          }
          if (relatedBody)
            expect(prepared.expected.foreignBody, operation.operationId).toBeDefined();
          const body = relatedBody ? JSON.stringify(prepared.expected.foreignBody) : options?.body;
          const code = codes![field]!;
          const headers = {
            ...options.headers,
            ...(matching && { "x-expected-user-id": prepared.account }),
          };
          await expectEquivalentDenials(
            await request(operation, {
              ...options,
              headers,
              body,
              params: foreignParams,
            }),
            await request(operation, {
              ...options,
              headers,
              body,
              params: { ...foreignParams, [field]: fixtureId },
            }),
            code,
          );
        }
      }
    }
    if (operation.method !== "GET") await expectSuccess(operation, prepared);
  },
  30_000,
);
