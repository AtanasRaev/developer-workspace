import { createHmac, randomUUID } from "node:crypto";
import type { ErrorCode } from "@devws/contracts";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import { GET as exportPersonalData } from "@/app/api/v1/account/export.zip/route";
import { POST as createCheckout } from "@/app/api/v1/account/billing/checkout/route";
import { POST as createPortal } from "@/app/api/v1/account/billing/portal/route";
import { PATCH as setOnboardingPreference } from "@/app/api/v1/account/onboarding/route";
import { GET as listAdminFeedback } from "@/app/api/v1/admin/feedback/route";
import { GET as listAdminUsers } from "@/app/api/v1/admin/users/route";
import { POST as submitFeedback } from "@/app/api/v1/feedback/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { GET as listIncomingInvitations } from "@/app/api/v1/team-invitations/route";
import { GET as listClients } from "@/app/api/v1/workspaces/[id]/clients/route";
import { GET as getDevelopmentCostReport } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { GET as exportWorkspaceData } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { GET as listHerdrDevices } from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { GET as getHerdrMonitoring } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/route";
import { GET as listHerdrTargets } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/targets/route";
import { GET as listOutgoingInvitations } from "@/app/api/v1/workspaces/[id]/invitations/route";
import { GET as listOnlineMembers } from "@/app/api/v1/workspaces/[id]/presence/online/route";
import { GET as getPresencePreference } from "@/app/api/v1/workspaces/[id]/presence/route";
import { GET as listCompletedSessions } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/route";
import { GET as getRepositoryConnection } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/github-repository/route";
import { GET as getInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { GET as listInvoiceEntries } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/eligible-entries/route";
import { GET as listInvoices } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { GET as listProjectRates } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/rates/route";
import { GET as listRepositoryLinks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/repository-links/route";
import { GET as getProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as listPullRequestLinks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/route";
import { GET as getTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { GET as listTasks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { GET as listTerminalTokens } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as getTimeEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { GET as listTimeEntries } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as listProjects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { GET as getTimeSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { GET as getProjectTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { GET as exportTimesheetCsv } from "@/app/api/v1/workspaces/[id]/timesheet.csv/route";
import { GET as getWorkStatusSharing } from "@/app/api/v1/workspaces/[id]/work-status/route";
import { GET as listSharedWorkStatuses } from "@/app/api/v1/workspaces/[id]/work-status/shared/route";
import { GET as listWorkspaces, POST as createWorkspace } from "@/app/api/v1/workspaces/route";
import { GET as getWorkspace } from "@/app/api/v1/workspaces/[id]/route";
import { GET as listTeamMembers } from "@/app/api/v1/workspaces/[id]/members/route";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import type { ApiRequestOptions } from "../setup/api-request";
import {
  apiRequest,
  createWorkspaceFixture,
  createPersonalResources,
  createTeamResources,
  date,
  enrollDevice,
  expectDenied,
  expectEquivalentDenials,
  fixtureId,
  operationRequest,
  request,
  submitBaseline,
  writeHeaders,
  type WorkspaceFixture,
  type PersonalResources,
  type TeamResources,
} from "../setup/authorization-fixtures";
import {
  apiAuthorizationMatrix,
  externalWebhookAuthorizationMatrix,
  publishedOperations,
  sessionAccess,
  type SessionPrincipal,
} from "../setup/authorization-matrix";
import { resetTestDatabase } from "../setup/reset-db";
import { checkoutUrl, configureBillingTest, fakeCustomerId, portalUrl } from "../setup/billing";
import { stripeEvent, stripeWebhookRequest } from "../setup/stripe-webhook";
import { createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
const operations = publishedOperations();
const reportSecret = "a".repeat(64);
let user: TestUser;
let admin: TestUser;
let demoted: TestUser;
let people: Record<SessionPrincipal, TestUser>;
let personalId: string;
let teamId: string;
let personalFixture: WorkspaceFixture;
let teamFixture: WorkspaceFixture;
let feedbackId: string;
let personalWorkspaceIds: Map<string, string>;

beforeAll(async () => {
  await resetTestDatabase(db);
  configureBillingTest();
  user = await createSignedInUser(db, "matrix-user@example.com");
  admin = await createSignedInUser(db, "matrix-admin@example.com");
  demoted = await createSignedInUser(db, "matrix-demoted@example.com");
  await db.user.updateMany({
    where: { id: { in: [admin.userId, demoted.userId] } },
    data: { platformRole: "ADMIN" },
  });
  await db.user.update({ where: { id: demoted.userId }, data: { platformRole: "USER" } });

  const personalOwner = await createSignedInUser(db, "matrix-personal@example.com");
  const teamOwner = await createSignedInUser(db, "matrix-team-owner@example.com");
  const teamAdmin = await createSignedInUser(db, "matrix-team-admin@example.com");
  const teamMember = await createSignedInUser(db, "matrix-team-member@example.com");
  const teamViewer = await createSignedInUser(db, "matrix-team-viewer@example.com");
  const removedMember = await createSignedInUser(db, "matrix-removed@example.com");
  people = {
    unrelated: user,
    personalOwner,
    teamOwner,
    teamAdmin,
    teamMember,
    teamViewer,
    removedMember,
    platformAdmin: admin,
    demotedAdmin: demoted,
  };
  teamId = await createTeamWorkspace(db, teamOwner.userId, [
    { userId: teamAdmin.userId, role: "ADMIN" },
    { userId: teamMember.userId, role: "MEMBER" },
    { userId: teamViewer.userId, role: "VIEWER" },
    { userId: removedMember.userId, role: "MEMBER" },
  ]);
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: teamId, userId: removedMember.userId } },
  });

  // Configure synthetic report bindings so the missing-credential case runs with intake enabled.
  const workspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: personalOwner.userId, type: "PERSONAL" },
  });
  personalId = workspace.id;
  personalFixture = await createWorkspaceFixture(
    personalId,
    personalOwner,
    "Matrix Personal project",
  );
  teamFixture = await createWorkspaceFixture(teamId, teamOwner, "Matrix Team project");
  const workspaces = await db.workspace.findMany({
    where: {
      type: "PERSONAL",
      ownerId: { in: Object.values(people).map((person) => person.userId) },
    },
    select: { id: true, ownerId: true },
  });
  personalWorkspaceIds = new Map(workspaces.map((item) => [item.ownerId, item.id]));
  const feedback = await db.feedback.create({
    data: { userId: user.userId, category: "BUG", message: "Matrix positive fixture" },
  });
  feedbackId = feedback.id;
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", workspace.id);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", personalFixture.projectId);
  vi.stubEnv("REPORT_INTAKE_SECRET", reportSecret);
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", personalOwner.userId);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.$disconnect();
});

it("authenticates the public Stripe webhook with the signature and permits external origins", async () => {
  const rule = externalWebhookAuthorizationMatrix.stripeWebhook;
  const event = stripeEvent("invoice.paid", {});
  const unsigned = stripeWebhookRequest(event);
  unsigned.headers.delete(rule.signatureHeader);
  const anonymous = await stripeWebhook(unsigned);
  expect(anonymous.status).toBe(400);
  expect((await anonymous.json()).error.code).toBe(rule.anonymous);
  const cookies = await stripeWebhook(stripeWebhookRequest(event, { cookie: user.cookie }));
  expect(cookies.status).toBe(401);
  expect((await cookies.json()).error.code).toBe(rule.cookie);
  expect(await db.processedStripeEvent.count({ where: { stripeEventId: event.id } })).toBe(0);
  const external = stripeWebhookRequest(event, { origin: "https://stripe.example.invalid" });
  expect(new URL(external.url).pathname).toBe(rule.path);
  expect(external.method).toBe(rule.method);
  expect((await stripeWebhook(external)).status).toBe(200);
  expect(await db.processedStripeEvent.count({ where: { stripeEventId: event.id } })).toBe(1);
});

function signedReportOptions(body: string, purpose: string) {
  const digest = createHmac("sha256", Buffer.from(reportSecret, "hex"))
    .update(`${purpose}\n${personalId}\n${personalFixture.projectId}\n`)
    .update(body)
    .digest("hex");
  return {
    body,
    headers: {
      "content-type": "application/json",
      "x-report-signature-256": `sha256=${digest}`,
    },
  };
}

describe("published API authentication boundary", () => {
  it.each(operations)("$method $path: anonymous", async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    const params =
      rule.session === "platformAdmin" ? { feedbackId, userId: user.userId } : undefined;
    const response = await request(operation, { params });
    if (typeof rule.anonymous === "number") {
      expect(response.status).toBe(rule.anonymous);
    } else {
      await expectDenied(response, rule.anonymous);
    }
  });

  const adminOperations = operations.filter(
    (operation) => apiAuthorizationMatrix[operation.operationId]?.session === "platformAdmin",
  );
  it.each(adminOperations)("$method $path: current platform role", async (operation) => {
    const params = { feedbackId, userId: user.userId };
    if (operation.operationId === "getAdminFeedback") {
      const response = await request(operation, { cookie: admin.cookie, params });
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({
        id: feedbackId,
        user: { id: user.userId },
      });
    }
    if (operation.operationId === "listPlanGrants") {
      const response = await request(operation, { cookie: admin.cookie, params });
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({
        user: { id: user.userId },
        grants: [],
      });
    }
    await expectDenied(await request(operation, { cookie: user.cookie, params }), "NOT_FOUND");
    await expectDenied(await request(operation, { cookie: demoted.cookie, params }), "NOT_FOUND");
  });

  const adminDetailReads = adminOperations.filter(
    (operation) =>
      operation.operationId === "getAdminFeedback" || operation.operationId === "listPlanGrants",
  );
  it.each(adminDetailReads)("$method $path: missing record", async (operation) => {
    await expectDenied(await request(operation, { cookie: admin.cookie }), "NOT_FOUND");
  });
});

describe("published API cookie write Origin boundary", () => {
  const writes = operations.filter((operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    return operation.method !== "GET" && rule.session !== "none" && rule.session !== "public";
  });
  it.each(writes)("$method $path", async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    const cookie = rule.session === "platformAdmin" ? admin.cookie : user.cookie;
    await expectDenied(await request(operation, { cookie }), "FORBIDDEN");
    await expectDenied(
      await request(operation, { cookie, headers: { origin: "https://example.net" } }),
      "FORBIDDEN",
    );
  });
});

describe("shared account and workspace access rules", () => {
  const principals = Object.keys(sessionAccess.account) as SessionPrincipal[];
  it.each(principals)("current session: %s", async (principal) => {
    const person = people[principal];
    const me = await apiRequest(getMe, "/me", { cookie: person.cookie });
    expect(me.status).toBe(200);
    expect((await me.json()).data.user.id).toBe(person.userId);

    const id = principal === "personalOwner" ? personalId : teamId;
    const path = `/workspaces/${id}`;
    const options = { cookie: person.cookie, params: { id } };
    const workspace = await apiRequest(getWorkspace, path, options);
    const memberOutcome = sessionAccess.member[principal];
    if (memberOutcome === "allowed") {
      expect(workspace.status).toBe(200);
      expect((await workspace.json()).data.id).toBe(id);
    } else {
      await expectDenied(workspace, "WORKSPACE_NOT_FOUND");
    }

    const roster = await apiRequest(listTeamMembers, `${path}/members`, options);
    const ownerOutcome = sessionAccess.teamOwner[principal];
    if (ownerOutcome === "allowed") {
      expect(roster.status).toBe(200);
      const body = await roster.json();
      expect(body.data.map((member: { userId: string }) => member.userId).sort()).toEqual(
        [
          people.teamOwner.userId,
          people.teamAdmin.userId,
          people.teamMember.userId,
          people.teamViewer.userId,
        ].sort(),
      );
    } else {
      await expectDenied(roster, ownerOutcome === 403 ? "FORBIDDEN" : "WORKSPACE_NOT_FOUND");
    }
  });
});

// The following cases exercise normal account and workspace workflows. Every path uses a saved
// fixture that the current account has permission to use.
async function permittedRequest(
  principal: SessionPrincipal,
  operationId: string,
  handler: Parameters<typeof apiRequest>[0],
  path: string,
  options: Omit<ApiRequestOptions, "cookie"> = {},
  status = 200,
) {
  const rule = apiAuthorizationMatrix[operationId]!;
  expect(sessionAccess[rule.session][principal], operationId).toBe("allowed");
  const response = await apiRequest(handler, path, {
    ...options,
    cookie: people[principal].cookie,
  });
  expect(response.status, operationId).toBe(status);
  return response;
}

async function permittedData(...args: Parameters<typeof permittedRequest>) {
  const response = await permittedRequest(...args);
  const body: { data?: unknown } = await response.json();
  expect(body, args[1]).toHaveProperty("data");
  return body.data;
}

describe("authorized account operations", () => {
  const principals = Object.keys(sessionAccess.account) as SessionPrincipal[];
  it.each(principals)("account reads and normal writes: %s", async (principal) => {
    const person = people[principal];
    const expected = [personalWorkspaceIds.get(person.userId)];
    if (["teamOwner", "teamAdmin", "teamMember", "teamViewer"].includes(principal))
      expected.push(teamId);
    const workspaces = (await permittedData(
      principal,
      "listWorkspaces",
      listWorkspaces,
      "/workspaces",
    )) as {
      id: string;
    }[];
    expect(workspaces.map((item) => item.id).sort()).toEqual(expected.sort());
    expect(
      await permittedData(
        principal,
        "listIncomingTeamInvitations",
        listIncomingInvitations,
        "/team-invitations",
      ),
    ).toEqual([]);
    const archive = await permittedRequest(
      principal,
      "exportPersonalData",
      exportPersonalData,
      "/account/export.zip",
    );
    expect(archive.headers.get("content-type")).toContain("application/zip");
    expect(new Uint8Array(await archive.arrayBuffer()).slice(0, 2)).toEqual(
      new Uint8Array([0x50, 0x4b]),
    );

    expect(
      await permittedData(
        principal,
        "createBillingCheckoutSession",
        createCheckout,
        "/account/billing/checkout",
        {
          method: "POST",
          headers: writeHeaders,
        },
      ),
    ).toEqual({ url: checkoutUrl });
    expect(await db.billingCustomer.findUnique({ where: { userId: person.userId } })).toMatchObject(
      {
        stripeCustomerId: fakeCustomerId(person.userId),
      },
    );
    expect(
      await permittedData(
        principal,
        "createBillingPortalSession",
        createPortal,
        "/account/billing/portal",
        {
          method: "POST",
          headers: writeHeaders,
        },
      ),
    ).toEqual({ url: portalUrl });

    expect(
      await permittedData(
        principal,
        "setOnboardingPreference",
        setOnboardingPreference,
        "/account/onboarding",
        {
          method: "PATCH",
          headers: writeHeaders,
          body: JSON.stringify({ hidden: true }),
        },
      ),
    ).toEqual({ hidden: true });
    const message = "Matrix account feedback";
    expect(
      await permittedData(
        principal,
        "submitFeedback",
        submitFeedback,
        "/feedback",
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({ category: "BUG", message }),
        },
        201,
      ),
    ).toMatchObject({ message });
    expect(
      await permittedData(
        principal,
        "createTeamWorkspace",
        createWorkspace,
        "/workspaces",
        {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({ name: "Matrix account Team", creationKey: uuidv7() }),
        },
        201,
      ),
    ).toMatchObject({ type: "TEAM", role: "OWNER" });
  });
});

describe("authorized project reads", () => {
  it.each(["personalOwner", "teamOwner", "teamMember"] as const)(
    "current membership: %s",
    async (principal) => {
      const fixture = principal === "personalOwner" ? personalFixture : teamFixture;
      const workspacePath = `/workspaces/${fixture.id}`;
      const projectPath = `${workspacePath}/projects/${fixture.projectId}`;
      const workspace = { params: { id: fixture.id } };
      const project = { params: { id: fixture.id, projectId: fixture.projectId } };
      const task = { params: { ...project.params, taskId: fixture.taskId } };

      expect(
        await permittedData(
          principal,
          "listProjects",
          listProjects,
          `${workspacePath}/projects`,
          workspace,
        ),
      ).toEqual([expect.objectContaining({ id: fixture.projectId })]);
      const detail = await permittedData(principal, "getProject", getProject, projectPath, project);
      expect(detail).toMatchObject({ id: fixture.projectId, name: fixture.projectName });
      if (principal === "teamMember") expect(detail).not.toHaveProperty("clientId");
      else expect(detail).toHaveProperty("clientId", fixture.clientId);
      expect(
        await permittedData(principal, "listTasks", listTasks, `${projectPath}/tasks`, project),
      ).toEqual([expect.objectContaining({ id: fixture.taskId })]);
      expect(
        await permittedData(
          principal,
          "getTask",
          getTask,
          `${projectPath}/tasks/${fixture.taskId}`,
          task,
        ),
      ).toMatchObject({ id: fixture.taskId, title: `${fixture.projectName} task` });
      expect(
        await permittedData(
          principal,
          "getProjectTimer",
          getProjectTimer,
          `${workspacePath}/timer`,
          workspace,
        ),
      ).toMatchObject({ state: "idle", projectId: null });
    },
  );
});

describe("authorized owner reads", () => {
  it.each(["personalOwner", "teamOwner"] as const)("workspace owner: %s", async (principal) => {
    const fixture = principal === "personalOwner" ? personalFixture : teamFixture;
    const workspacePath = `/workspaces/${fixture.id}`;
    const projectPath = `${workspacePath}/projects/${fixture.projectId}`;
    const workspace = { params: { id: fixture.id } };
    const project = { params: { id: fixture.id, projectId: fixture.projectId } };
    const entry = { params: { ...project.params, entryId: fixture.entryId } };
    const invoice = { params: { ...project.params, invoiceId: fixture.invoiceId } };

    expect(
      await permittedData(
        principal,
        "listClients",
        listClients,
        `${workspacePath}/clients`,
        workspace,
      ),
    ).toEqual([expect.objectContaining({ id: fixture.clientId })]);
    expect(
      await permittedData(
        principal,
        "listProjectRates",
        listProjectRates,
        `${projectPath}/rates`,
        project,
      ),
    ).toEqual([expect.objectContaining({ revision: 1, currency: "EUR" })]);
    expect(
      await permittedData(
        principal,
        "listTimeEntries",
        listTimeEntries,
        `${projectPath}/time-entries`,
        project,
      ),
    ).toEqual([expect.objectContaining({ id: fixture.entryId })]);
    expect(
      await permittedData(
        principal,
        "getTimeEntry",
        getTimeEntry,
        `${projectPath}/time-entries/${fixture.entryId}`,
        entry,
      ),
    ).toMatchObject({ id: fixture.entryId, durationSeconds: 3600 });
    expect(
      await permittedData(
        principal,
        "listInvoices",
        listInvoices,
        `${projectPath}/invoices`,
        project,
      ),
    ).toEqual([expect.objectContaining({ id: fixture.invoiceId })]);
    expect(
      await permittedData(
        principal,
        "listInvoiceEntries",
        listInvoiceEntries,
        `${projectPath}/invoices/eligible-entries`,
        project,
      ),
    ).toMatchObject({ client: { id: fixture.clientId }, entries: [] });
    expect(
      await permittedData(
        principal,
        "getInvoice",
        getInvoice,
        `${projectPath}/invoices/${fixture.invoiceId}`,
        invoice,
      ),
    ).toMatchObject({
      id: fixture.invoiceId,
      projectId: fixture.projectId,
      clientId: fixture.clientId,
    });
    expect(
      await permittedData(
        principal,
        "listCompletedTimerSessions",
        listCompletedSessions,
        `${projectPath}/completed-timer-sessions`,
        project,
      ),
    ).toEqual([]);
    expect(
      await permittedData(
        principal,
        "getTimeSummary",
        getTimeSummary,
        `${workspacePath}/time-summary?date=${date}`,
        workspace,
      ),
    ).toMatchObject({ selectedDate: date, selectedDay: { durationSeconds: 3600 } });
    const range = `?start=${date}&end=${date}`;
    expect(
      await permittedData(
        principal,
        "getDevelopmentCostReport",
        getDevelopmentCostReport,
        `${workspacePath}/development-cost-report${range}`,
        workspace,
      ),
    ).toMatchObject({ projects: [expect.objectContaining({ projectId: fixture.projectId })] });
    const csv = await permittedRequest(
      principal,
      "exportTimesheetCsv",
      exportTimesheetCsv,
      `${workspacePath}/timesheet.csv${range}`,
      workspace,
    );
    expect(await csv.text()).toContain(fixture.projectName);
    const archive = await permittedRequest(
      principal,
      "exportWorkspaceData",
      exportWorkspaceData,
      `${workspacePath}/export.zip`,
      workspace,
    );
    expect(archive.headers.get("content-type")).toContain("application/zip");
    expect(new Uint8Array(await archive.arrayBuffer()).slice(0, 2)).toEqual(
      new Uint8Array([0x50, 0x4b]),
    );
  });
});

describe("authorized Team reads", () => {
  it.each(["teamOwner", "teamMember"] as const)("Team membership: %s", async (principal) => {
    const path = `/workspaces/${teamId}`;
    const options = { params: { id: teamId } };
    expect(
      await permittedData(
        principal,
        "getWorkStatusSharing",
        getWorkStatusSharing,
        `${path}/work-status`,
        options,
      ),
    ).toMatchObject({ shareWorkStatus: false, shareWorkProject: false });
    expect(
      await permittedData(
        principal,
        "listSharedWorkStatuses",
        listSharedWorkStatuses,
        `${path}/work-status/shared`,
        options,
      ),
    ).toEqual([]);
    expect(
      await permittedData(
        principal,
        "getTeamPresencePreference",
        getPresencePreference,
        `${path}/presence`,
        options,
      ),
    ).toMatchObject({ shareOnlinePresence: false });
    expect(
      await permittedData(
        principal,
        "listOnlineTeamMembers",
        listOnlineMembers,
        `${path}/presence/online`,
        options,
      ),
    ).toEqual([]);
  });
  it("owner reads pending invitations", async () => {
    expect(
      await permittedData(
        "teamOwner",
        "listOutgoingTeamInvitations",
        listOutgoingInvitations,
        `/workspaces/${teamId}/invitations`,
        { params: { id: teamId } },
      ),
    ).toEqual([]);
  });
});

it("Personal owner reads integration configuration and device information", async () => {
  const principal = "personalOwner";
  const fixture = personalFixture;
  const workspacePath = `/workspaces/${fixture.id}`;
  const projectPath = `${workspacePath}/projects/${fixture.projectId}`;
  const workspace = { params: { id: fixture.id } };
  const project = { params: { id: fixture.id, projectId: fixture.projectId } };
  const task = { params: { ...project.params, taskId: fixture.taskId } };
  expect(
    await permittedData(
      principal,
      "getGitHubRepositoryConnection",
      getRepositoryConnection,
      `${projectPath}/github-repository`,
      project,
    ),
  ).toMatchObject({ status: "disconnected" });
  expect(
    await permittedData(
      principal,
      "listRepositoryLinks",
      listRepositoryLinks,
      `${projectPath}/repository-links`,
      project,
    ),
  ).toEqual([]);
  expect(
    await permittedData(
      principal,
      "listPullRequestLinks",
      listPullRequestLinks,
      `${projectPath}/tasks/${fixture.taskId}/pull-request-links`,
      task,
    ),
  ).toEqual([]);
  expect(
    await permittedData(
      principal,
      "listProjectTerminalTokens",
      listTerminalTokens,
      `${projectPath}/terminal-tokens`,
      project,
    ),
  ).toEqual([]);
  expect(
    await permittedData(
      principal,
      "listHerdrDevices",
      listHerdrDevices,
      `${workspacePath}/herdr-devices`,
      workspace,
    ),
  ).toEqual([]);
  expect(
    await permittedData(
      principal,
      "getHerdrMonitoring",
      getHerdrMonitoring,
      `${workspacePath}/herdr-monitoring`,
      workspace,
    ),
  ).toMatchObject({ devices: [], associations: [] });
  expect(
    await permittedData(
      principal,
      "listHerdrTargets",
      listHerdrTargets,
      `${workspacePath}/herdr-monitoring/targets?type=project`,
      workspace,
    ),
  ).toMatchObject({
    items: [expect.objectContaining({ target: { type: "project", projectId: fixture.projectId } })],
  });
});

it("current platform admin reads the synthetic account and feedback", async () => {
  const principal = "platformAdmin";
  expect(await permittedData(principal, "listAdminUsers", listAdminUsers, "/admin/users")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: user.userId })]),
  );
  expect(
    await permittedData(principal, "listAdminFeedback", listAdminFeedback, "/admin/feedback"),
  ).toEqual(expect.arrayContaining([expect.objectContaining({ id: feedbackId })]));
});

describe("machine credential access", () => {
  it("checks the purpose, control permission and revocation of project tokens", async () => {
    const tokenOwner = await createSignedInUser(db, "matrix-token-owner@example.com");
    const workspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: tokenOwner.userId, type: "PERSONAL" },
    });
    const { id, projectId, taskId } = await createWorkspaceFixture(
      workspace.id,
      tokenOwner,
      "Matrix token project",
    );
    const params = { id, projectId, taskId };
    const owner = { cookie: tokenOwner.cookie, params, headers: writeHeaders };
    async function issue(body: object) {
      const response = await operationRequest("issueProjectTerminalToken", {
        ...owner,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      return (await response.json()).data as { id: string; token: string };
    }
    const timer = await issue({ control: false });
    const control = await issue({ control: true });
    const task = await issue({ purpose: "TASK_READ" });
    const tokenOptions = (token: string) => ({
      params,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    const readTimer = (token: string) =>
      operationRequest("getProjectTimer", {
        ...tokenOptions(token),
        query: `?projectId=${projectId}`,
      });
    const changeTimer = (token: string, body: object, origin?: string) => {
      const options = tokenOptions(token);
      return operationRequest("updateProjectTimer", {
        ...options,
        headers: { ...options.headers, ...(origin ? { origin } : {}) },
        query: `?projectId=${projectId}`,
        body: JSON.stringify(body),
      });
    };
    const idle = await readTimer(timer.token);
    expect(idle.status).toBe(200);
    const idleData = (await idle.json()).data;
    expect(idleData).toMatchObject({ state: "idle", control: false });
    const revision = idleData.revision as number;
    const start = {
      action: "start",
      revision,
      requestKey: randomUUID(),
      projectId,
      gitContext: { state: "detached" },
    };
    const pause = { action: "pause", revision: revision + 1, requestKey: randomUUID() };
    const stop = {
      action: "stop",
      revision: revision + 2,
      requestKey: randomUUID(),
      billable: false,
    };

    await expectDenied(await readTimer(task.token), "UNAUTHENTICATED");
    await expectDenied(await changeTimer(task.token, start), "UNAUTHENTICATED");
    expect((await changeTimer(timer.token, start, "https://example.net")).status).toBe(200);
    await expectDenied(await changeTimer(timer.token, pause), "FORBIDDEN");
    expect((await changeTimer(control.token, pause)).status).toBe(200);
    await expectDenied(await changeTimer(control.token, { ...stop, billable: true }), "FORBIDDEN");
    expect((await changeTimer(control.token, stop)).status).toBe(200);

    for (const operationId of ["listTasks", "getTask"]) {
      const response = await operationRequest(operationId, tokenOptions(task.token));
      expect(response.status).toBe(200);
      const { data } = await response.json();
      expect(operationId === "getTask" ? [data] : data).toEqual([
        expect.objectContaining({ id: taskId }),
      ]);
      for (const credential of [timer, control]) {
        await expectDenied(
          await operationRequest(operationId, tokenOptions(credential.token)),
          "UNAUTHENTICATED",
        );
      }
    }

    for (const credential of [timer, control, task]) {
      const response = await operationRequest("revokeProjectTerminalToken", {
        ...owner,
        params: { ...params, tokenId: credential.id },
        body: "{}",
      });
      expect(response.status).toBe(200);
    }
    for (const credential of [timer, control]) {
      await expectDenied(await readTimer(credential.token), "UNAUTHENTICATED");
      await expectDenied(await changeTimer(credential.token, start), "UNAUTHENTICATED");
    }
    for (const operationId of ["listTasks", "getTask"]) {
      await expectDenied(
        await operationRequest(operationId, tokenOptions(task.token)),
        "UNAUTHENTICATED",
      );
    }
  });

  it("binds each Herdr device to its own workspace and rejects a revoked device", async () => {
    const firstOwner = await createSignedInUser(db, "matrix-device-first@example.com");
    const secondOwner = await createSignedInUser(db, "matrix-device-second@example.com");
    const firstWorkspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: firstOwner.userId, type: "PERSONAL" },
    });
    const secondWorkspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: secondOwner.userId, type: "PERSONAL" },
    });
    const first = await enrollDevice(firstWorkspace.id, firstOwner);
    const second = await enrollDevice(secondWorkspace.id, secondOwner);
    expect((await submitBaseline(first.credential)).status).toBe(204);
    expect((await submitBaseline(second.credential)).status).toBe(204);
    const revoked = await operationRequest("revokeHerdrDevice", {
      cookie: firstOwner.cookie,
      params: { id: firstWorkspace.id, deviceId: first.id },
      headers: writeHeaders,
      body: "{}",
    });
    expect(revoked.status).toBe(200);
    await expectDenied(await submitBaseline(first.credential), "UNAUTHENTICATED");
    expect(
      await db.herdrSubmission.findMany({
        where: { deviceId: { in: [first.id, second.id] } },
        select: { deviceId: true, workspaceId: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        { deviceId: first.id, workspaceId: firstWorkspace.id },
        { deviceId: second.id, workspaceId: secondWorkspace.id },
      ]),
    );
    expect(
      await db.herdrSubmission.count({ where: { deviceId: { in: [first.id, second.id] } } }),
    ).toBe(2);
  });

  it("checks signed report intake and status, including a valid retry", async () => {
    const externalId = "matrix:report";
    const body = JSON.stringify({
      externalId,
      title: "Matrix report",
      description: "Synthetic report",
    });
    const statusBody = JSON.stringify({ externalId, sentAt: Math.floor(Date.now() / 1000) });
    const intake = signedReportOptions(body, "report.v1");
    const invalid = {
      ...intake,
      headers: { ...intake.headers, "x-report-signature-256": `sha256=${"0".repeat(64)}` },
    };
    await expectDenied(await operationRequest("receiveReport", invalid), "UNAUTHENTICATED");
    const accepted = await operationRequest("receiveReport", intake);
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ data: { outcome: "accepted" } });
    const duplicate = await operationRequest("receiveReport", intake);
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({ data: { outcome: "duplicate" } });
    const saved = await db.externalReport.findMany({ where: { externalId } });
    expect(saved).toEqual([
      expect.objectContaining({
        workspaceId: personalId,
        projectId: personalFixture.projectId,
        externalId,
      }),
    ]);
    expect(await db.outboxEvent.count({ where: { reportId: saved[0]!.id } })).toBe(1);

    const status = signedReportOptions(
      statusBody,
      `report.status.v1\n${people.personalOwner.userId}`,
    );
    await expectDenied(
      await operationRequest("syncReportStatus", {
        ...status,
        headers: { ...status.headers, "x-report-signature-256": `sha256=${"0".repeat(64)}` },
      }),
      "UNAUTHENTICATED",
    );
    await expectDenied(
      await operationRequest("syncReportStatus", signedReportOptions(statusBody, "report.v1")),
      "UNAUTHENTICATED",
    );
    for (const delivery of [status, status]) {
      const response = await operationRequest("syncReportStatus", delivery);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { outcome: "waiting", processingStatus: "Pending" },
      });
    }
  });
});

describe("resource ID boundaries", () => {
  let personal: PersonalResources;
  let otherPersonal: PersonalResources;
  let team: TeamResources;
  let otherTeam: TeamResources;
  let owner: TestUser;
  let otherOwner: TestUser;
  let teamOwner: TestUser;
  let teamMember: TestUser;
  let otherMember: TestUser;
  let invitee: TestUser;
  let siblingProject: { id: string; taskId: string };

  beforeAll(async () => {
    owner = await createSignedInUser(db, "matrix-id-owner@example.com");
    otherOwner = await createSignedInUser(db, "matrix-id-foreign@example.com");
    teamOwner = await createSignedInUser(db, "matrix-id-team-owner@example.com");
    teamMember = await createSignedInUser(db, "matrix-id-team-member@example.com");
    otherMember = await createSignedInUser(db, "matrix-id-other-member@example.com");
    invitee = await createSignedInUser(db, "matrix-id-invitee@example.com");
    const ownWorkspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: owner.userId, type: "PERSONAL" },
    });
    const foreignWorkspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: otherOwner.userId, type: "PERSONAL" },
    });
    const own = await createWorkspaceFixture(ownWorkspace.id, owner, "Matrix ID project");
    const foreign = await createWorkspaceFixture(
      foreignWorkspace.id,
      otherOwner,
      "Matrix foreign project",
    );
    const ownTeamId = await createTeamWorkspace(db, teamOwner.userId, [
      { userId: teamMember.userId, role: "MEMBER" },
    ]);
    const foreignTeamId = await createTeamWorkspace(db, otherOwner.userId, [
      { userId: otherMember.userId, role: "MEMBER" },
    ]);
    const ownTeam = await createWorkspaceFixture(ownTeamId, teamOwner, "Matrix ID Team project");
    const foreignTeam = await createWorkspaceFixture(
      foreignTeamId,
      otherOwner,
      "Matrix other Team project",
    );
    personal = await createPersonalResources(own, owner);
    // The fixture already completed a session with start revision zero.
    await db.projectTimer.create({ data: { workspaceId: personal.id, revision: 2 } });
    otherPersonal = await createPersonalResources(foreign, otherOwner);
    const sibling = await db.project.create({
      data: { workspaceId: personal.id, name: "Matrix second project", creationKey: uuidv7() },
    });
    const siblingTask = await db.task.create({
      data: {
        workspaceId: personal.id,
        projectId: sibling.id,
        creationKey: uuidv7(),
        title: "Matrix second task",
        type: "FEATURE",
      },
    });
    siblingProject = { id: sibling.id, taskId: siblingTask.id };
    team = await createTeamResources(ownTeam, teamOwner, teamMember, invitee);
    otherTeam = await createTeamResources(foreignTeam, otherOwner, otherMember, owner);
  });

  async function compareBodies(
    operationId: string,
    params: Record<string, string>,
    owner: TestUser,
    foreignBody: object,
    missingBody: object,
    code: ErrorCode,
  ) {
    const options = {
      cookie: owner.cookie,
      params,
      headers: { ...writeHeaders, "x-request-id": randomUUID() },
    };
    await expectEquivalentDenials(
      await operationRequest(operationId, { ...options, body: JSON.stringify(foreignBody) }),
      await operationRequest(operationId, { ...options, body: JSON.stringify(missingBody) }),
      code,
    );
  }

  it("checks client and entry IDs in project and invoice writes", async () => {
    const caller = owner;
    const params = { id: personal.id, projectId: personal.projectId };
    const project = { revision: 1 };
    await compareBodies(
      "updateProject",
      params,
      caller,
      { ...project, clientId: otherPersonal.clientId },
      { ...project, clientId: fixtureId },
      "NOT_FOUND",
    );
    const assigned = await operationRequest("updateProject", {
      cookie: caller.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ ...project, clientId: personal.clientId }),
    });
    expect(assigned.status).toBe(200);
    expect((await assigned.json()).data.id).toBe(personal.projectId);
    expect(await db.project.findUniqueOrThrow({ where: { id: personal.projectId } })).toMatchObject(
      { clientId: personal.clientId },
    );

    const invoice = { clientId: personal.clientId, entryIds: [personal.eligibleEntryId] };
    await compareBodies(
      "createInvoice",
      params,
      caller,
      { ...invoice, clientId: otherPersonal.clientId },
      { ...invoice, clientId: fixtureId },
      "CONFLICT",
    );
    await compareBodies(
      "createInvoice",
      params,
      caller,
      { ...invoice, entryIds: [otherPersonal.eligibleEntryId] },
      { ...invoice, entryIds: [fixtureId] },
      "CONFLICT",
    );
    const created = await operationRequest("createInvoice", {
      cookie: caller.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify(invoice),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).data).toMatchObject({
      projectId: personal.projectId,
      clientId: personal.clientId,
    });
  });

  it("checks member and invitation IDs against the selected Team", async () => {
    const caller = teamOwner;
    const params = { id: team.id, projectId: team.projectId, taskId: team.taskId };
    for (const operationId of [
      "removeTeamMember",
      "transferTeamOwnership",
      "setTeamTaskAssignee",
    ]) {
      const version =
        operationId === "setTeamTaskAssignee"
          ? {}
          : { membershipVersion: otherTeam.membershipVersion };
      await compareBodies(
        operationId,
        params,
        caller,
        { ...version, userId: otherTeam.memberId },
        { ...version, userId: fixtureId },
        "CONFLICT",
      );
    }
    const assigned = await operationRequest("setTeamTaskAssignee", {
      cookie: caller.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ userId: team.memberId }),
    });
    expect(assigned.status).toBe(200);
    expect((await assigned.json()).data).toMatchObject({ assignee: { userId: team.memberId } });
    await compareBodies(
      "revokeTeamInvitation",
      params,
      caller,
      { invitationId: otherTeam.invitationId },
      { invitationId: fixtureId },
      "NOT_FOUND",
    );
    await compareBodies(
      "acceptTeamInvitation",
      {},
      invitee,
      { invitationId: otherTeam.invitationId },
      { invitationId: fixtureId },
      "NOT_FOUND",
    );
    const accepted = await operationRequest("acceptTeamInvitation", {
      cookie: invitee.cookie,
      headers: writeHeaders,
      body: JSON.stringify({ invitationId: team.invitationId }),
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).data).toMatchObject({ id: team.invitationId });
    expect(
      await db.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: team.id, userId: invitee.userId },
        },
      }),
    ).toMatchObject({ role: "MEMBER" });
  });

  it("permits workspace Admin export without platform administration", async () => {
    const workspaceId = team.id;
    const userId = otherMember.userId;
    await db.workspaceMember.create({ data: { workspaceId, userId, role: "ADMIN" } });
    try {
      const options = { cookie: otherMember.cookie, params: { id: workspaceId } };
      const archive = await operationRequest("exportWorkspaceData", options);
      expect(archive.status).toBe(200);
      expect(archive.headers.get("content-type")).toContain("application/zip");
      expect(new Uint8Array(await archive.arrayBuffer()).slice(0, 2)).toEqual(
        new Uint8Array([0x50, 0x4b]),
      );
      await expectDenied(await operationRequest("listTeamMembers", options), "FORBIDDEN");
    } finally {
      await db.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
    }
  });

  it("checks the completed session association ID in the delete body", async () => {
    const params = {
      id: personal.id,
      projectId: personal.projectId,
      sessionId: personal.sessionId,
    };
    await compareBodies(
      "removeCompletedSessionAssociation",
      params,
      owner,
      { associationId: otherPersonal.sessionAssociationId },
      { associationId: fixtureId },
      "NOT_FOUND",
    );
    const removed = await operationRequest("removeCompletedSessionAssociation", {
      cookie: owner.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ associationId: personal.sessionAssociationId }),
    });
    expect(removed.status).toBe(200);
    expect((await removed.json()).data.id).toBe(personal.sessionAssociationId);
  });

  it("checks the project binding of timer reads and transitions", async () => {
    const caller = owner;
    const params = { id: personal.id, projectId: personal.projectId };
    const options = { cookie: caller.cookie, params, headers: writeHeaders };
    const timer = await operationRequest("getProjectTimer", options);
    expect(timer.status).toBe(200);
    const { revision, state } = (await timer.json()).data;
    expect(state).toBe("idle");
    const start = { action: "start", revision, requestKey: uuidv7() };
    await compareBodies(
      "updateProjectTimer",
      params,
      caller,
      { ...start, projectId: otherPersonal.projectId },
      { ...start, projectId: fixtureId },
      "NOT_FOUND",
    );

    const issued = await operationRequest("issueProjectTerminalToken", {
      ...options,
      body: JSON.stringify({ control: true }),
    });
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()).data as { token: string };
    const credentialOptions = {
      params,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "x-request-id": randomUUID(),
      },
    };
    const terminalStart = { ...start, gitContext: { state: "detached" } };
    await expectEquivalentDenials(
      await operationRequest("updateProjectTimer", {
        ...credentialOptions,
        body: JSON.stringify({ ...terminalStart, projectId: otherPersonal.projectId }),
      }),
      await operationRequest("updateProjectTimer", {
        ...credentialOptions,
        body: JSON.stringify({ ...terminalStart, projectId: fixtureId }),
      }),
      "NOT_FOUND",
    );
    const running = await operationRequest("updateProjectTimer", {
      ...options,
      body: JSON.stringify({ ...start, projectId: personal.projectId }),
    });
    expect(running.status).toBe(200);
    expect((await running.json()).data).toMatchObject({
      state: "running",
      projectId: personal.projectId,
      revision: revision + 1,
    });
    const pause = { action: "pause", revision: revision + 1, requestKey: uuidv7() };
    for (const operationId of ["getProjectTimer", "updateProjectTimer"]) {
      const body = operationId === "getProjectTimer" ? undefined : JSON.stringify(pause);
      await expectEquivalentDenials(
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${otherPersonal.projectId}`,
        }),
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${fixtureId}`,
        }),
        "NOT_FOUND",
      );
      await expectEquivalentDenials(
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${siblingProject.id}`,
        }),
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${fixtureId}`,
        }),
        "NOT_FOUND",
      );
      await expectEquivalentDenials(
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${personal.projectId}`,
          params: { ...params, id: otherPersonal.id },
        }),
        await operationRequest(operationId, {
          ...credentialOptions,
          body,
          query: `?projectId=${personal.projectId}`,
          params: { ...params, id: fixtureId },
        }),
        "WORKSPACE_NOT_FOUND",
      );
    }
    const ownQuery = `?projectId=${personal.projectId}`;
    const visible = await operationRequest("getProjectTimer", {
      ...credentialOptions,
      query: ownQuery,
    });
    expect(visible.status).toBe(200);
    expect((await visible.json()).data).toMatchObject({ state: "running", projectMatches: true });
    const paused = await operationRequest("updateProjectTimer", {
      ...credentialOptions,
      query: ownQuery,
      body: JSON.stringify(pause),
    });
    expect(paused.status).toBe(200);
    expect((await paused.json()).data).toMatchObject({ state: "paused", projectMatches: true });
    const stopped = await operationRequest("updateProjectTimer", {
      ...credentialOptions,
      query: ownQuery,
      body: JSON.stringify({
        action: "stop",
        revision: revision + 2,
        requestKey: uuidv7(),
        billable: false,
      }),
    });
    expect(stopped.status).toBe(200);
  });

  it("checks task-read token bindings to workspace, project and saved task IDs", async () => {
    const { id, projectId, taskId } = personal;
    const params = { id, projectId, taskId };
    const issued = await operationRequest("issueProjectTerminalToken", {
      cookie: owner.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ purpose: "TASK_READ" }),
    });
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()).data as { token: string };
    const headers = { authorization: `Bearer ${token}`, "x-request-id": randomUUID() };
    for (const operationId of ["listTasks", "getTask"]) {
      const visible = await operationRequest(operationId, { params, headers });
      expect(visible.status).toBe(200);
      const { data } = await visible.json();
      expect(operationId === "getTask" ? [data] : data).toEqual([
        expect.objectContaining({ id: taskId }),
      ]);
      const fields =
        operationId === "getTask"
          ? (["id", "projectId", "taskId"] as const)
          : (["id", "projectId"] as const);
      for (const field of fields) {
        await expectEquivalentDenials(
          await operationRequest(operationId, {
            headers,
            params: { ...params, [field]: otherPersonal[field] },
          }),
          await operationRequest(operationId, {
            headers,
            params: { ...params, [field]: fixtureId },
          }),
          field === "id" ? "WORKSPACE_NOT_FOUND" : "NOT_FOUND",
        );
      }
      await expectEquivalentDenials(
        await operationRequest(operationId, {
          headers,
          params: { id, projectId: siblingProject.id, taskId: siblingProject.taskId },
        }),
        await operationRequest(operationId, {
          headers,
          params: { id, projectId: fixtureId, taskId: siblingProject.taskId },
        }),
        "NOT_FOUND",
      );
    }
  });

  it("checks Herdr target and agent IDs against saved records", async () => {
    const params = { id: personal.id };
    const caller = owner;
    const { agent, projectId, taskId, sessionId } = personal;
    for (const field of ["deviceId", "streamId", "agentSessionId"] as const) {
      const target = { type: "project", projectId };
      await compareBodies(
        "createHerdrAssociation",
        params,
        caller,
        { target, agent: { ...agent, [field]: otherPersonal.agent[field] } },
        { target, agent: { ...agent, [field]: fixtureId } },
        "CONFLICT",
      );
    }
    const targets = [
      { type: "project", projectId: otherPersonal.projectId },
      { type: "task", projectId, taskId: otherPersonal.taskId },
      { type: "workSession", projectId, workSessionId: otherPersonal.sessionId },
    ];
    const missing = [
      { type: "project", projectId: fixtureId },
      { type: "task", projectId, taskId: fixtureId },
      { type: "workSession", projectId, workSessionId: fixtureId },
    ];
    for (const [index, target] of targets.entries()) {
      await compareBodies(
        "createHerdrAssociation",
        params,
        caller,
        { agent, target },
        { agent, target: missing[index] },
        "NOT_FOUND",
      );
    }
    for (const target of [
      { type: "task", projectId, taskId },
      { type: "workSession", projectId, workSessionId: sessionId },
    ]) {
      const created = await operationRequest("createHerdrAssociation", {
        cookie: caller.cookie,
        params,
        headers: writeHeaders,
        body: JSON.stringify({ agent, target }),
      });
      expect(created.status).toBe(201);
      expect(
        await db.herdrAssociation.findUniqueOrThrow({
          where: { id: (await created.json()).data.id },
        }),
      ).toMatchObject({ workspaceId: personal.id, projectId, ...agent });
    }

    for (const deviceId of [otherPersonal.agent.deviceId, fixtureId]) {
      const response = await operationRequest("getHerdrMonitoring", {
        cookie: caller.cookie,
        params,
        query: `?deviceId=${deviceId}`,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({
        data: {
          checkedAt: expect.any(String),
          devices: [],
          associations: [],
          associationsTruncated: false,
        },
      });
    }
    const visible = await operationRequest("getHerdrMonitoring", {
      cookie: caller.cookie,
      params,
      query: `?deviceId=${agent.deviceId}`,
    });
    expect(visible.status).toBe(200);
    expect((await visible.json()).data.devices).toEqual([
      expect.objectContaining({ id: agent.deviceId }),
    ]);
  });
});

it("checks saved and absent admin IDs with the current platform role", async () => {
  const target = await createSignedInUser(db, "matrix-admin-target@example.com");
  const savedFeedback = await db.feedback.create({
    data: { userId: target.userId, category: "BUG", message: "Matrix admin target" },
  });
  const feedbackId = savedFeedback.id;
  const headers = {
    ...writeHeaders,
    "x-request-id": randomUUID(),
    [EXPECTED_FEEDBACK_UPDATED_AT_HEADER]: savedFeedback.updatedAt.toISOString(),
  };
  const grantBody = JSON.stringify({ plan: "PRO", reason: "Synthetic grant" });
  const grantResponse = await operationRequest("createPlanGrant", {
    cookie: admin.cookie,
    params: { userId: target.userId },
    headers,
    body: grantBody,
  });
  expect(grantResponse.status).toBe(200);
  const grantId = (await grantResponse.json()).data.id as string;
  const grant = await db.planGrant.findUniqueOrThrow({ where: { id: grantId } });
  expect(grant.userId).toBe(target.userId);
  const listed = await operationRequest("listPlanGrants", {
    cookie: admin.cookie,
    params: { userId: target.userId },
    headers,
  });
  expect(listed.status).toBe(200);
  expect((await listed.json()).data).toMatchObject({
    user: { id: target.userId },
    grants: [expect.objectContaining({ id: grantId })],
  });
  const feedbackBody = JSON.stringify({ adminNote: "Matrix reviewed" });
  const cases: {
    operationId: string;
    params: Record<string, string>;
    missing: Record<string, string>;
    body?: string;
  }[] = [
    {
      operationId: "getAdminFeedback",
      params: { feedbackId },
      missing: { feedbackId: fixtureId },
      body: undefined,
    },
    {
      operationId: "updateAdminFeedback",
      params: { feedbackId },
      missing: { feedbackId: fixtureId },
      body: feedbackBody,
    },
    {
      operationId: "listPlanGrants",
      params: { userId: target.userId },
      missing: { userId: fixtureId },
      body: undefined,
    },
    {
      operationId: "createPlanGrant",
      params: { userId: target.userId },
      missing: { userId: fixtureId },
      body: grantBody,
    },
    {
      operationId: "revokePlanGrant",
      params: { userId: target.userId, grantId },
      missing: { userId: target.userId, grantId: fixtureId },
      body: undefined,
    },
  ];
  for (const { operationId, params, missing, body } of cases) {
    for (const caller of [
      people.personalOwner,
      people.teamOwner,
      people.teamMember,
      people.removedMember,
      user,
      demoted,
    ]) {
      const options = { cookie: caller.cookie, headers, body };
      await expectEquivalentDenials(
        await operationRequest(operationId, { ...options, params }),
        await operationRequest(operationId, { ...options, params: missing }),
        "NOT_FOUND",
      );
    }
    await expectDenied(
      await operationRequest(operationId, { cookie: admin.cookie, headers, body, params: missing }),
      "NOT_FOUND",
    );
  }
  const updated = await operationRequest("updateAdminFeedback", {
    cookie: admin.cookie,
    params: { feedbackId },
    headers,
    body: feedbackBody,
  });
  expect(updated.status).toBe(200);
  expect((await updated.json()).data).toMatchObject({
    id: feedbackId,
    adminNote: "Matrix reviewed",
  });
  await expectEquivalentDenials(
    await operationRequest("revokePlanGrant", {
      cookie: admin.cookie,
      params: { userId: demoted.userId, grantId },
      headers,
    }),
    await operationRequest("revokePlanGrant", {
      cookie: admin.cookie,
      params: { userId: demoted.userId, grantId: fixtureId },
      headers,
    }),
    "NOT_FOUND",
  );
  await expectEquivalentDenials(
    await operationRequest("revokePlanGrant", {
      cookie: admin.cookie,
      params: { userId: demoted.userId, grantId },
      headers,
    }),
    await operationRequest("revokePlanGrant", {
      cookie: admin.cookie,
      params: { userId: fixtureId, grantId },
      headers,
    }),
    "NOT_FOUND",
  );
  const revoked = await operationRequest("revokePlanGrant", {
    cookie: admin.cookie,
    params: { userId: target.userId, grantId },
    headers,
  });
  expect(revoked.status).toBe(200);
  expect((await revoked.json()).data).toMatchObject({ id: grantId, revokedAt: expect.any(String) });
});
