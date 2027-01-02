import { randomUUID } from "node:crypto";
import { buildOpenApiDocument, ERROR_STATUS, WorkspaceRole, WorkspaceType } from "@devws/contracts";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { Ajv2020 } from "ajv/dist/2020";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { teamProvider, teamConnection, completed } from "../setup/github-team-items";
import { configureApp } from "../setup/github-pilot";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import {
  alertFixture,
  createPersonalResources,
  profileFixture,
  createWorkspaceFixture,
  date,
  expectDenied,
  fixtureId,
  operationRequest,
  request,
  writeHeaders,
  type PersonalResources,
  type WorkspaceFixture,
} from "../setup/authorization-fixtures";
import {
  prepareApp,
  expectGitHubRedirect,
  commitSha,
  configureRepositoryProvider,
  connectRepository,
} from "../setup/authorization-github";
import {
  apiAuthorizationMatrix,
  publishedOperations,
  sessionAccess,
  sessionDenialCode,
  type SessionPrincipal,
} from "../setup/authorization-matrix";
import { configureBillingTest, fakeCustomerId } from "../setup/billing";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { sessionCookie } from "../setup/auth-request";
import { PASSWORD, createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
const operations = publishedOperations();
type Operation = (typeof operations)[number];
type Principal = SessionPrincipal | "anonymous";
const principals: Principal[] = [
  "anonymous",
  ...(Object.keys(sessionAccess.account) as SessionPrincipal[]),
];
const cases = operations.flatMap((operation) =>
  principals.map((principal) => ({ operation, operationId: operation.operationId, principal })),
);
const document = buildOpenApiDocument("better-auth.session_token");
const ajv = new Ajv2020({ strict: false, validateFormats: false });
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
const range = `?start=${date}&end=${date}`;
const reportSecret = "a".repeat(64);
let people: Record<SessionPrincipal, TestUser>;
let invitee: TestUser;
let personal: PersonalResources;
let team: WorkspaceFixture;
let feedbackId: string;
let grantId: string;
let personalId: string;

type Target = "personal" | "team";
interface Fixture {
  base: WorkspaceFixture | PersonalResources;
  owner: TestUser;
  invitationId?: string;
  entryDate: string;
}
const deniedWriteFixtures = new Map<string, Fixture>();
let fixtureNumber = 0;

async function call(
  operationId: string,
  person: TestUser,
  params: Record<string, string>,
  body?: object,
  status = 200,
) {
  const response = await operationRequest(
    operationId,
    {
      cookie: person.cookie,
      params,
      headers: writeHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    false,
  );
  expect(response.status, operationId).toBe(status);
  return (await response.json()).data;
}

async function newTeam(owner: TestUser) {
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: people.teamAdmin.userId, role: "ADMIN" },
    { userId: people.teamMember.userId, role: "MEMBER" },
    { userId: people.teamViewer.userId, role: "VIEWER" },
    { userId: people.removedMember.userId, role: "MEMBER" },
  ]);
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: id, userId: people.removedMember.userId } },
  });
  return id;
}

async function proveAddress(person: TestUser) {
  const user = await db.user.findUniqueOrThrow({ where: { id: person.userId } });
  const issuedAt = new Date();
  const proof = {
    email: person.email,
    addressVersion: user.addressVersion,
    digest: "b".repeat(64),
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + 15 * 60_000),
    verifiedAt: issuedAt,
  };
  await db.accountEmailVerification.upsert({
    where: { userId: person.userId },
    create: { userId: person.userId, ...proof },
    update: proof,
  });
}

async function invitation(workspaceId: string, owner: TestUser, recipient: TestUser) {
  await proveAddress(recipient);
  return (
    await call("issueTeamInvitation", owner, { id: workspaceId }, { email: recipient.email }, 201)
  ).id as string;
}

async function personalWorkspace(person: TestUser) {
  return (
    await db.workspace.findFirstOrThrow({
      where: { ownerId: person.userId, type: "PERSONAL" },
    })
  ).id;
}

async function setup() {
  deniedWriteFixtures.clear();
  fixtureNumber = 0;
  await resetTestDatabase(db);
  people = {
    unrelated: await createSignedInUser(db, "matrix-session-unrelated@example.com"),
    personalOwner: await createSignedInUser(db, "matrix-session-personal@example.com"),
    teamOwner: await createSignedInUser(db, "matrix-session-team-owner@example.com"),
    teamAdmin: await createSignedInUser(db, "matrix-session-team-admin@example.com"),
    teamMember: await createSignedInUser(db, "matrix-session-team-member@example.com"),
    teamViewer: await createSignedInUser(db, "matrix-session-team-viewer@example.com"),
    removedMember: await createSignedInUser(db, "matrix-session-removed@example.com"),
    platformAdmin: await createSignedInUser(db, "matrix-session-admin@example.com"),
    demotedAdmin: await createSignedInUser(db, "matrix-session-demoted@example.com"),
  };
  await db.user.updateMany({
    where: { id: { in: [people.platformAdmin.userId, people.demotedAdmin.userId] } },
    data: { platformRole: "ADMIN" },
  });
  await db.user.update({
    where: { id: people.demotedAdmin.userId },
    data: { platformRole: "USER" },
  });
  invitee = await createSignedInUser(db, "matrix-session-invitee@example.com");
  await proveAddress(invitee);
  personalId = await personalWorkspace(people.personalOwner);
  personal = await createPersonalResources(
    await createWorkspaceFixture(personalId, people.personalOwner, "Session Personal read"),
    people.personalOwner,
  );
  await connectRepository(personal, people.personalOwner);
  await db.completedTimerSessionPullRequest.update({
    where: { id: personal.sessionAssociationId },
    data: { repositoryName: "TestOwner/TestRepo", number: 31n },
  });
  team = await createWorkspaceFixture(
    await newTeam(people.teamOwner),
    people.teamOwner,
    "Session Team read",
  );
  await db.projectGitHubRepository.create({
    data: teamConnection(team.id, team.projectId, people.teamOwner.userId),
  });
  feedbackId = (
    await db.feedback.create({
      data: {
        userId: people.unrelated.userId,
        category: "BUG",
        message: "Session matrix feedback",
      },
    })
  ).id;
  grantId = (
    await call(
      "createPlanGrant",
      people.platformAdmin,
      { userId: invitee.userId },
      { plan: "PRO", reason: "Session matrix grant" },
    )
  ).id;
  configureBillingTest();
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", personalId);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", personal.projectId);
  vi.stubEnv("REPORT_INTAKE_SECRET", reportSecret);
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", people.personalOwner.userId);
}

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await db.$disconnect();
});

function targetFor(operation: Operation, principal: Principal): Target {
  if (principal === "personalOwner") return "personal";
  if (["teamOwner", "teamAdmin", "teamMember", "teamViewer", "removedMember"].includes(principal))
    return "team";
  const access = apiAuthorizationMatrix[operation.operationId]!.session;
  return ["teamOwner", "teamMember", "leaveTeam", "teamAssignment", "assigned"].includes(access)
    ? "team"
    : "personal";
}

const connectedWrites = new Set([
  "createTaskGitHubAttachment",
  "createCompletedSessionGitHubAttachment",
  "changeGitHubRepositoryConnection",
  "createConnectedPullRequestLink",
  "createCompletedSessionAssociation",
]);
const extendedWrites = new Set([
  "updateCompletedTimerSession",
  "createTaskGitHubAttachment",
  "removeTaskGitHubAttachment",
  "createCompletedSessionGitHubAttachment",
  "removeCompletedSessionGitHubAttachment",
  "recordInvoicePayment",
  "reverseInvoicePayment",
  "updateTimeEntry",
  "createInvoice",
  "updateRepositoryLink",
  "removeRepositoryLink",
  "updatePullRequestLink",
  "removePullRequestLink",
  "createCompletedSessionAssociation",
  "removeCompletedSessionAssociation",
  "revokeProjectTerminalToken",
  "readHerdrAlerts",
  "renameHerdrDevice",
  "revokeHerdrDevice",
  "createHerdrAssociation",
  "removeHerdrAssociation",
]);

function readFixture(target: Target): Fixture {
  return {
    base: target === "personal" ? personal : team,
    owner: target === "personal" ? people.personalOwner : people.teamOwner,
    entryDate: date,
  };
}

// A denied request can use the read fixtures. Only prepare another fixture when the
// operation needs a different record state. The permitted request always has its own records.
function needsWriteFixture(operationId: string, target: Target) {
  return target === "personal"
    ? ["finalizeInvoice", "discardInvoice", "createCompletedSessionAssociation"].includes(
        operationId,
      )
    : [
        "createInvoice",
        "updateTimeEntry",
        "recordInvoicePayment",
        "reverseInvoicePayment",
        "revokeTeamInvitation",
      ].includes(operationId);
}

async function writeFixture(
  operation: Operation,
  target: Target,
  allowed: boolean,
): Promise<Fixture> {
  const id = operation.operationId;
  if (!allowed && !needsWriteFixture(id, target)) return readFixture(target);
  const key = `${id}:${target}`;
  const cached = deniedWriteFixtures.get(key);
  if (!allowed && cached) return cached;
  const entryDate = new Date(Date.UTC(2026, 0, 3 + fixtureNumber++)).toISOString().slice(0, 10);
  let owner = target === "personal" ? people.personalOwner : people.teamOwner;
  let workspaceId: string;
  if (target === "personal") {
    // A GitHub binding is unique inside a workspace. Use a separate Personal workspace
    // for a permitted connection write or timer write so the read fixtures stay available.
    if (connectedWrites.has(id) || id === "updateProjectTimer" || id === "setTimerDetails") {
      owner = await createSignedInUser(
        db,
        `matrix-session-${id.toLowerCase()}-${randomUUID()}@example.com`,
      );
      workspaceId = await personalWorkspace(owner);
    } else {
      workspaceId = personalId;
    }
  } else {
    workspaceId = await newTeam(owner);
  }
  let base: WorkspaceFixture | PersonalResources = await createWorkspaceFixture(
    workspaceId,
    owner,
    `Session ${id} ${uuidv7()}`,
    entryDate,
  );
  if (target === "personal" && extendedWrites.has(id))
    base = await createPersonalResources(base, owner, entryDate);
  if (target === "team" && ["createInvoice", "updateTimeEntry"].includes(id)) {
    base.entryId = (
      await call(
        "createTimeEntry",
        owner,
        { id: workspaceId, projectId: base.projectId },
        {
          creationKey: uuidv7(),
          startsAt: `${entryDate}T11:00:00Z`,
          endsAt: `${entryDate}T12:00:00Z`,
          billable: true,
        },
        201,
      )
    ).id;
  }
  if (target === "team" && ["recordInvoicePayment", "reverseInvoicePayment"].includes(id)) {
    const params = { id: workspaceId, projectId: base.projectId, invoiceId: base.invoiceId };
    await call("finalizeInvoice", owner, params, { action: "finalize" });
    const payment = await call(
      "recordInvoicePayment",
      owner,
      params,
      { requestId: uuidv7(), amount: "1", paymentDate: entryDate },
      201,
    );
    Object.assign(base, { paymentId: payment.id });
  }
  if (target === "personal" && connectedWrites.has(id)) {
    await connectRepository(base, owner);
    if (id === "createCompletedSessionAssociation" && "sessionAssociationId" in base) {
      await db.completedTimerSessionPullRequest.delete({
        where: { id: base.sessionAssociationId },
      });
    }
  }
  if (target === "team" && id === "updateTeamTaskStatus") {
    await db.teamTaskAssignment.create({
      data: {
        workspaceId,
        projectId: base.projectId,
        taskId: base.taskId,
        userId: people.teamMember.userId,
      },
    });
  }
  if (target === "team" && id === "recordTeamPresence") {
    await db.workspaceMember.updateMany({
      where: { workspaceId },
      data: { shareOnlinePresence: true },
    });
  }
  const fixture = {
    base,
    owner,
    entryDate,
    invitationId:
      target === "team" && id === "revokeTeamInvitation"
        ? await invitation(workspaceId, owner, invitee)
        : undefined,
  };
  if (!allowed) deniedWriteFixtures.set(key, fixture);
  return fixture;
}

interface Input {
  body?: object;
  query?: string;
  status?: number;
}

async function prepare(operation: Operation, principal: Principal, allowed: boolean) {
  const op = operation.operationId;
  let person = principal === "anonymous" ? undefined : people[principal];
  const target = targetFor(operation, principal);
  const workspaceOperation = operation.path.includes("/workspaces/{id}");
  const fixture: Fixture =
    workspaceOperation && operation.method !== "GET"
      ? await writeFixture(operation, target, allowed)
      : readFixture(target);
  const { base, owner, entryDate } = fixture;
  if (principal === "personalOwner" && workspaceOperation) person = owner;
  const { id, projectId, taskId, clientId, invoiceId } = base;
  // Personal-only child records cannot exist in a Team workspace. Use a saved Personal
  // record when the request targets the unsupported workspace type.
  const extended = "agent" in base ? base : personal;
  const assignment =
    apiAuthorizationMatrix[op]!.session === "profileOwner"
      ? await profileFixture(personalId, people.personalOwner)
      : undefined;
  const params = {
    profileId: assignment?.profileId ?? fixtureId,
    id,
    projectId,
    taskId,
    clientId,
    invoiceId,
    entryId: "eligibleEntryId" in base ? base.eligibleEntryId : base.entryId,
    paymentId: "paymentId" in base ? String(base.paymentId) : extended.paymentId,
    linkId: op.includes("RepositoryLink") ? extended.repositoryLinkId : extended.pullRequestLinkId,
    sessionId: extended.sessionId,
    attachmentId: op.includes("Task") ? extended.taskAttachmentId : extended.sessionAttachmentId,
    associationId: op.includes("Herdr")
      ? extended.herdrAssociationId
      : extended.sessionAssociationId,
    tokenId: extended.tokenId,
    deviceId: extended.agent.deviceId,
    feedbackId,
    userId: op === "createPlanGrant" ? people.unrelated.userId : invitee.userId,
    grantId,
  };
  const headers: Record<string, string> = { ...writeHeaders };
  const workspaceWrite = workspaceOperation && operation.method !== "GET";
  const member = workspaceWrite
    ? await db.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: id, userId: people.teamMember.userId } },
      })
    : undefined;
  const callerMember =
    workspaceWrite && person
      ? await db.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: id, userId: person.userId } },
        })
      : undefined;
  // The target member's version is used for owner actions. Self-service actions use the
  // caller's version. For non-members the version is valid for a saved membership.
  const memberBody = {
    userId: people.teamMember.userId,
    membershipVersion: member?.membershipVersion ?? fixtureId,
  };
  const self = {
    membershipVersion: callerMember?.membershipVersion ?? member?.membershipVersion ?? fixtureId,
  };
  let invitationId = fixture.invitationId ?? fixtureId;
  if (op === "acceptTeamInvitation") {
    const recipient = person ?? people.unrelated;
    const issuer = recipient === people.teamOwner ? people.personalOwner : people.teamOwner;
    const teamId = await createTeamWorkspace(db, issuer.userId);
    invitationId = await invitation(teamId, issuer, recipient);
  }
  if (op === "changePassword" || op === "revokeOtherSessions") {
    headers["x-forwarded-for"] = `192.0.2.${1 + principals.indexOf(principal)}`;
  }
  if (op === "verifyAccountEmail" && person) {
    await db.accountEmailVerification.deleteMany({ where: { userId: person.userId } });
  }
  if (person && ["createBillingCheckoutSession", "createBillingPortalSession"].includes(op)) {
    await db.billingCustomer.deleteMany({ where: { userId: person.userId } });
    if (op === "createBillingPortalSession") {
      await db.billingCustomer.create({
        data: { userId: person.userId, stripeCustomerId: fakeCustomerId(person.userId) },
      });
    }
  }
  if (op === "updateAdminFeedback") {
    const feedback = await db.feedback.create({
      data: { userId: people.unrelated.userId, category: "BUG", message: "Session case feedback" },
    });
    params.feedbackId = feedback.id;
    headers[EXPECTED_FEEDBACK_UPDATED_AT_HEADER] = feedback.updatedAt.toISOString();
  }
  if (op === "revokePlanGrant" && allowed) {
    const targetUser = await createSignedInUser(
      db,
      `matrix-session-grant-${randomUUID()}@example.com`,
    );
    params.userId = targetUser.userId;
    params.grantId = (
      await call("createPlanGrant", people.platformAdmin, params, {
        plan: "PRO",
        reason: "Session case grant",
      })
    ).id;
  }
  if (op === "createPlanGrant" && allowed) {
    params.userId = (
      await createSignedInUser(db, `matrix-session-grant-${randomUUID()}@example.com`)
    ).userId;
  }
  if (
    op.includes("GitHubAttachment") ||
    op.startsWith("listGitHub") ||
    op === "getGitHubCiStatus" ||
    op === "getGitHubRepositoryConnection" ||
    op === "resolveCompletedSessionPullRequest"
  )
    configureRepositoryProvider(personalId);
  if (target === "team" && op.startsWith("listGitHub")) configureApp();
  if (target === "team" && op === "getGitHubCiStatus") teamProvider();
  if (connectedWrites.has(op)) configureRepositoryProvider(target === "personal" ? id : personalId);
  if (
    target === "team" &&
    person &&
    allowed &&
    (op === "getCompletedTimerSession" ||
      op === "updateCompletedTimerSession" ||
      op.includes("GitHubAttachment") ||
      op.includes("CompletedSession") ||
      op.includes("PullRequestLink"))
  ) {
    teamProvider();
    const scope = { workspaceId: id, projectId };
    if (workspaceWrite)
      await db.projectGitHubRepository.create({
        data: teamConnection(id, projectId, owner.userId),
      });
    if (apiAuthorizationMatrix[op]!.session === "itemWriter")
      await db.teamTaskAssignment.create({
        data: { ...scope, taskId, userId: people.teamMember.userId },
      });
    params.sessionId = await completed(id, projectId, person.userId);
    const input = { connectionRevision: 1, creationKey: uuidv7() };
    if (op === "removePullRequestLink") {
      params.linkId = (
        await call("createConnectedPullRequestLink", owner, params, { ...input, number: 31 }, 201)
      ).id;
    }
    if (op === "resolveCompletedSessionPullRequest" || op === "removeCompletedSessionAssociation")
      params.associationId = (
        await call(
          "createCompletedSessionAssociation",
          owner,
          params,
          { ...input, number: 31 },
          201,
        )
      ).id;
    if (/^(remove|open).*GitHubAttachment$/.test(op)) {
      if (!workspaceWrite && op.includes("Task"))
        params.taskId = (
          await db.task.create({
            data: { ...scope, title: "Read", type: "FEATURE", creationKey: uuidv7() },
          })
        ).id;
      params.attachmentId = (
        await call(
          op.replace(/^(remove|open)/, "create"),
          owner,
          params,
          { ...input, kind: "ISSUE", number: 42 },
          201,
        )
      ).id;
    }
  }
  let timerRevision = 0;
  if (op === "setTimerDetails" && person && allowed) {
    timerRevision = (
      await call(
        "updateProjectTimer",
        person,
        { id },
        { action: "start", projectId, requestKey: uuidv7(), revision: 0 },
      )
    ).revision;
  }
  if (op === "updateProjectTimer") {
    timerRevision = (await call("getProjectTimer", owner, { id })).revision;
  }
  const name = `Session matrix ${uuidv7()}`;
  const interval = { startsAt: `${entryDate}T13:00:00Z`, endsAt: `${entryDate}T14:00:00Z` };
  const selection = { number: 31, connectionRevision: 1, creationKey: uuidv7() };
  const inputs: Record<string, Input> = {
    changeDisplayName: { body: { name } },
    renameTeamWorkspace: { body: { name } },
    createTeamWorkspace: { body: { name, creationKey: uuidv7() }, status: 201 },
    removeTeamMember: { body: memberBody },
    transferTeamOwnership: { body: memberBody },
    leaveTeam: { body: self },
    setWorkStatusSharing: { body: { ...self, shareWorkStatus: true, shareWorkProject: true } },
    setTeamLastActivePreference: { body: { ...self, shareLastActive: true } },
    setTeamPresencePreference: { body: { ...self, shareOnlinePresence: true } },
    recordTeamPresence: { body: self, status: 204 },
    submitFeedback: { body: { category: "BUG", message: name }, status: 201 },
    updateAdminFeedback: { body: { adminNote: name, status: "TRIAGED" } },
    createPlanGrant: { body: { plan: "PRO", reason: name } },
    revokePlanGrant: {},
    readHerdrAlerts: {
      body: { through: op === "readHerdrAlerts" && allowed ? await alertFixture(extended) : "1" },
    },
    changeHerdrAlertPreferences: { body: { finished: true } },
    changePreferences: { body: { currency: "USD" } },
    setOnboardingPreference: { body: { hidden: true } },
    changePassword: {
      body: { currentPassword: PASSWORD, newPassword: PASSWORD + "new", revokeDevices: false },
    },
    revokeOtherSessions: {},
    verifyAccountEmail: { body: { action: "request" } },
    createBillingCheckoutSession: {},
    createBillingPortalSession: {},
    acceptTeamInvitation: { body: { invitationId } },
    issueTeamInvitation: { body: { email: invitee.email }, status: 201 },
    revokeTeamInvitation: { body: { invitationId } },
    createClient: { body: { name }, status: 201 },
    renameClient: { body: { name } },
    createProject: { body: { name, creationKey: uuidv7() }, status: 201 },
    updateProject: { body: { revision: 1, name } },
    createInvoice: { body: { clientId, entryIds: [params.entryId] }, status: 201 },
    finalizeInvoice: { body: { action: "finalize" } },
    discardInvoice: { body: { action: "discard" } },
    recordInvoicePayment: {
      body: { requestId: uuidv7(), amount: "1", paymentDate: entryDate },
      status: 201,
    },
    reverseInvoicePayment: { body: { action: "reverse" } },
    setProjectRate: { body: { revision: 1, amount: "70", currency: "EUR" } },
    createTask: { body: { title: name, type: "FEATURE", creationKey: uuidv7() }, status: 201 },
    updateTask: { body: { revision: 0, title: name } },
    setTeamTaskAssignee: { body: { userId: people.teamMember.userId } },
    updateTeamTaskStatus: { body: { revision: 0, status: "IN_PROGRESS" } },
    finishGitHubAuthorization: { status: 303, query: await prepareApp(op, person) },
    returnFromGitHubSetup: { status: 303 },
    changeGitHubFlow: { body: { action: "start" } },
    changeGitHubRepositoryConnection: {
      body: { action: "disconnect", revision: target === "team" ? 0 : 1 },
    },
    getGitHubActivity: { query: "?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z" },
    listGitHubPullRequests: { query: "?revision=1" },
    listGitHubBranches: { query: "?revision=1" },
    listGitHubCommits: { query: "?revision=1" },
    listGitHubIssues: { query: "?revision=1" },
    getGitHubCiStatus: { query: "?revision=1&sha=" + commitSha },
    createRepositoryLink: {
      body: { creationKey: uuidv7(), url: "https://github.com/example/session-matrix" },
      status: 201,
    },
    updateRepositoryLink: {
      body: { url: "https://github.com/example/session-matrix", revision: 0 },
    },
    removeRepositoryLink: { body: { revision: 0 } },
    createPullRequestLink: {
      body: { creationKey: uuidv7(), url: "https://github.com/example/session-matrix/pull/2" },
      status: 201,
    },
    updatePullRequestLink: {
      body: { url: "https://github.com/example/session-matrix/pull/2", revision: 0 },
    },
    removePullRequestLink: { body: { revision: 0 } },
    createConnectedPullRequestLink: { body: selection, status: 201 },
    createTaskGitHubAttachment: {
      body: { creationKey: uuidv7(), kind: "COMMIT", sha: commitSha, connectionRevision: 1 },
      status: 201,
    },
    createCompletedSessionGitHubAttachment: {
      body: { creationKey: uuidv7(), kind: "COMMIT", sha: commitSha, connectionRevision: 1 },
      status: 201,
    },
    removeTaskGitHubAttachment: {},
    removeCompletedSessionGitHubAttachment: {},
    openTaskGitHubAttachment: { status: 303 },
    openCompletedSessionGitHubAttachment: { status: 303 },
    createCompletedSessionAssociation: { body: selection, status: 201 },
    removeCompletedSessionAssociation: { body: { associationId: params.associationId } },
    resolveCompletedSessionPullRequest: { status: 303 },
    createTimeEntry: { body: { ...interval, creationKey: uuidv7(), billable: true }, status: 201 },
    updateTimeEntry: { body: { ...interval, revision: 0 } },
    issueProjectTerminalToken: { body: { purpose: "TASK_READ" }, status: 201 },
    revokeProjectTerminalToken: { body: {} },
    setTimerDetails: { body: { revision: timerRevision, taskId, description: "Work" } },
    updateCompletedTimerSession: { body: { revision: 0, taskId } },
    updateProjectTimer: {
      body: { action: "start", projectId, revision: timerRevision, requestKey: uuidv7() },
    },
    searchWorkspaceInvoices: { body: {} },
    exportWorkspaceInvoicesCsv: { body: {} },
    exportDevelopmentCostReportCsv: { query: range },
    searchProjects: { body: {} },
    searchTasks: { body: {} },
    searchWorkHistory: { body: { from: date, to: date } },
    searchAllWorkHistory: { body: { from: date, to: date } },
    getDailyWork: { query: `?from=${date}&to=${date}` },
    getTimeSummary: { query: `?date=${date}` },
    exportTimesheetCsv: { query: range },
    getUninvoicedWork: {},
    getFinanceHistory: { query: `?from=${date}&to=${date}&interval=day` },
    getClientTotals: {},
    getProjectFigures: {},
    getProjectBudgets: {},
    getDevelopmentCostReport: { query: range },
    receiveReport: {
      body: { externalId: "matrix:session", title: name, description: "Synthetic report" },
    },
    syncReportStatus: {
      body: { externalId: "matrix:session", sentAt: Math.floor(Date.now() / 1000) },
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
    },
    createHerdrProfile: { body: { name: "Matrix profile" }, status: 201 },
    updateHerdrProfile: { body: { revision: 1, role: "WORKER" } },
    deleteHerdrProfile: { body: { revision: 1 } },
    changeHerdrAssignments: { body: assignment },
    enrollHerdrDevice: { body: { enroll: true }, status: 201 },
    renameHerdrDevice: { body: { name: "Desk" } },
    revokeHerdrDevice: { body: {} },
    listHerdrTargets: { query: "?type=project" },
    createHerdrAssociation: {
      body: { agent: extended.agent, target: { type: "task", projectId, taskId } },
      status: 201,
    },
    removeHerdrAssociation: { body: {} },
  };
  const input = inputs[op];
  if (operation.method !== "GET") expect(input, op).toBeDefined();
  for (const [, field] of operation.path.matchAll(/\{([^}]+)\}/g)) {
    expect(params[field as keyof typeof params], `${op}: ${field}`).toBeDefined();
  }
  return {
    account: person?.userId,
    options: {
      params,
      cookie: person?.cookie,
      headers,
      body: input?.body === undefined ? undefined : JSON.stringify(input.body),
      query: input?.query,
    },
    status: input?.status ?? 200,
  };
}

async function validateSuccess(operation: Operation, response: Response, status: number) {
  expect(response.status).toBe(status);
  const documented = operation.responses[String(status)] as
    { content?: Record<string, { schema: Record<string, unknown> }> } | undefined;
  expect(documented).toBeDefined();
  if (status === 204) {
    expect(documented!.content).toBeUndefined();
    expect(await response.text()).toBe("");
  } else if (status === 303) {
    await expectGitHubRedirect(response, operation.operationId);
  } else if (documented!.content?.["application/zip"]) {
    expect(response.headers.get("content-type")).toContain("application/zip");
    expect(Object.keys(await exportFiles(response))).toContain("manifest.json");
  } else {
    const contentType = documented!.content?.["text/csv"] ? "text/csv" : "application/json";
    expect(response.headers.get("content-type")).toContain(contentType);
    const schema = documented!.content?.[contentType]?.schema;
    expect(schema).toBeDefined();
    let validate = validators.get(operation.operationId);
    if (!validate) {
      validate = ajv.compile({ ...schema, components: document.components });
      validators.set(operation.operationId, validate);
    }
    const data = contentType === "text/csv" ? await response.text() : await response.json();
    expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  }
}

it("has one case per published operation and session principal", () => {
  expect(operations).toHaveLength(153);
  expect(principals).toHaveLength(10);
  expect(cases).toHaveLength(1530);
  expect(
    new Set(cases.map(({ operationId, principal }) => `${operationId}:${principal}`)).size,
  ).toBe(cases.length);
  for (const rule of Object.values(sessionAccess)) {
    expect(Object.keys(rule).sort()).toEqual(Object.keys(sessionAccess.account).sort());
  }
});

describe.each([false, true])("matching account header: %s", (matching) => {
  beforeAll(setup, 60_000);

  it("covers every workspace role in the contract for each workspace type", async () => {
    const rolePrincipals: Record<
      WorkspaceType,
      Partial<Record<WorkspaceRole, SessionPrincipal>>
    > = {
      PERSONAL: { OWNER: "personalOwner" },
      TEAM: { OWNER: "teamOwner", ADMIN: "teamAdmin", MEMBER: "teamMember", VIEWER: "teamViewer" },
    };
    for (const type of WorkspaceType.options) {
      const id = type === "PERSONAL" ? personalId : team.id;
      const memberships = await db.workspaceMember.findMany({ where: { workspaceId: id } });
      for (const role of WorkspaceRole.options) {
        const principal = rolePrincipals[type][role];
        if (type === "PERSONAL" && role !== "OWNER") {
          expect(principal).toBeUndefined();
          expect(memberships.some((member) => member.role === role)).toBe(false);
        } else {
          expect(principal, `${type} ${role}`).toBeDefined();
          expect(principals).toContain(principal);
          expect(memberships).toContainEqual(
            expect.objectContaining({ userId: people[principal!].userId, role }),
          );
        }
      }
    }
  });

  it("does not permit invitations to add members to a Personal workspace", async () => {
    await proveAddress(invitee);
    const response = await operationRequest("issueTeamInvitation", {
      cookie: people.personalOwner.cookie,
      params: { id: personalId },
      headers: writeHeaders,
      body: JSON.stringify({ email: invitee.email }),
    });
    await expectDenied(response, "WORKSPACE_NOT_FOUND");
    expect(await db.teamInvitation.count({ where: { workspaceId: personalId } })).toBe(0);
    expect(
      await db.workspaceMember.findMany({
        where: { workspaceId: personalId },
        select: { userId: true, role: true },
      }),
    ).toEqual([{ userId: people.personalOwner.userId, role: "OWNER" }]);
  });

  it.each(cases)("$operationId: $principal", async ({ operation, principal }) => {
    const code = sessionDenialCode(operation, principal);
    const { options, status, account } = await prepare(operation, principal, code === undefined);
    if (matching && account) options.headers["x-expected-user-id"] = account;
    const response = await request(operation, options, code !== undefined);
    if (
      principal === "anonymous" &&
      apiAuthorizationMatrix[operation.operationId]?.anonymous === 303
    ) {
      expect(response.status).toBe(303);
      expect(new URL(response.headers.get("location")!).pathname).toBe("/app");
      expect(new URL(response.headers.get("location")!).search).toBe("?github=failed");
    } else if (code !== undefined) {
      const rule = apiAuthorizationMatrix[operation.operationId]!;
      if (principal !== "anonymous")
        expect(ERROR_STATUS[code]).toBe(sessionAccess[rule.session][principal]);
      await expectDenied(response, code);
    } else {
      await validateSuccess(operation, response, status);
      if (operation.operationId === "changePassword" && principal !== "anonymous") {
        people[principal].cookie = sessionCookie(response)!;
      }
    }
  });

  if (matching)
    it.each(["teamMember", "teamViewer", "removedMember", "unrelated", "anonymous"] as const)(
      "does not grant Owner access to %s",
      async (principal) => {
        const operation = operations.find((item) => item.operationId === "createProject")!;
        const { options } = await prepare(operation, principal, false);
        options.headers["x-expected-user-id"] = people.teamOwner.userId;
        const response = await request(operation, options);
        expect(response.status).toBe(401);
        const { error } = await response.json();
        expect(error.code).toBe("UNAUTHENTICATED");
        expect(error.details).toEqual(
          principal === "anonymous" ? undefined : [{ path: [], code: "account_changed" }],
        );
      },
    );
});
