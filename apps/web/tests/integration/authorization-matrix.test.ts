import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from "@devws/contracts";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as exportPersonalData } from "@/app/api/v1/account/export.zip/route";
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
import {
  GET as listInvoices,
  POST as createInvoice,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { GET as listProjectRates } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/rates/route";
import { GET as listRepositoryLinks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/repository-links/route";
import { GET as getProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { GET as listPullRequestLinks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/route";
import { GET as getTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { GET as listTasks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { GET as listTerminalTokens } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as getTimeEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import {
  GET as listTimeEntries,
  POST as createTimeEntry,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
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
import * as verificationMail from "@/modules/identity/verification-mail";
import { apiRequest, type ApiRequestOptions } from "../setup/api-request";
import {
  apiAuthorizationMatrix,
  publishedOperations,
  sessionAccess,
  type SessionPrincipal,
} from "../setup/authorization-matrix";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
const operations = publishedOperations();
const root = fileURLToPath(new URL("../../src/app/api/v1/", import.meta.url));
const fixtureId = "00000000-0000-4000-8000-000000000001";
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

interface WorkspaceFixture {
  id: string;
  projectId: string;
  projectName: string;
  taskId: string;
  clientId: string;
  entryId: string;
  invoiceId: string;
}

const writeHeaders = { origin: BASE_URL, "content-type": "application/json" };
const date = "2026-01-02";

async function createWorkspaceFixture(id: string, owner: TestUser, projectName: string) {
  const client = await db.client.create({
    data: { workspaceId: id, name: `${projectName} client` },
  });
  const project = await db.project.create({
    data: {
      workspaceId: id,
      name: projectName,
      creationKey: uuidv7(),
      clientId: client.id,
      revision: 1,
    },
  });
  await db.projectRate.create({
    data: {
      workspaceId: id,
      projectId: project.id,
      revision: 1,
      amount: "60",
      currency: "EUR",
      effectiveAt: new Date("2026-01-01T00:00:00Z"),
    },
  });
  const task = await db.task.create({
    data: {
      workspaceId: id,
      projectId: project.id,
      creationKey: uuidv7(),
      title: `${projectName} task`,
      type: "FEATURE",
    },
  });
  const path = `/workspaces/${id}/projects/${project.id}`;
  const options = {
    cookie: owner.cookie,
    params: { id, projectId: project.id },
    method: "POST",
    headers: writeHeaders,
  };
  const entry = await apiRequest(createTimeEntry, `${path}/time-entries`, {
    ...options,
    body: JSON.stringify({
      creationKey: uuidv7(),
      startsAt: `${date}T09:00:00Z`,
      endsAt: `${date}T10:00:00Z`,
      billable: true,
    }),
  });
  expect(entry.status).toBe(201);
  const entryId = (await entry.json()).data.id as string;
  const invoice = await apiRequest(createInvoice, `${path}/invoices`, {
    ...options,
    body: JSON.stringify({ clientId: client.id, entryIds: [entryId] }),
  });
  expect(invoice.status).toBe(201);
  const invoiceId = (await invoice.json()).data.id as string;
  return {
    id,
    projectId: project.id,
    projectName,
    taskId: task.id,
    clientId: client.id,
    entryId,
    invoiceId,
  };
}

beforeAll(async () => {
  await resetTestDatabase(db);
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
  const teamMember = await createSignedInUser(db, "matrix-team-member@example.com");
  const removedMember = await createSignedInUser(db, "matrix-removed@example.com");
  people = {
    unrelated: user,
    personalOwner,
    teamOwner,
    teamMember,
    removedMember,
    platformAdmin: admin,
    demotedAdmin: demoted,
  };
  teamId = await createTeamWorkspace(db, teamOwner.userId, [
    { userId: teamMember.userId, role: "MEMBER" },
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

// Call the repository's route handler in-process. The request has no real network destination.
// Use a fixed ID when a case does not need a saved record.
async function request(
  operation: (typeof operations)[number],
  options: Omit<ApiRequestOptions, "method"> & { query?: string } = {},
) {
  const { query = "", ...requestOptions } = options;
  const relativePath = operation.path.slice("/api/v1".length);
  const directory = relativePath.slice(1).replace(/\{([^}]+)\}/g, "[$1]");
  const route: Record<string, Parameters<typeof apiRequest>[0]> = await import(
    join(root, directory, "route.ts")
  );
  const params: Record<string, string> = {};
  const path = relativePath.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const id = options.params?.[name] ?? fixtureId;
    params[name] = id;
    return id;
  });
  return apiRequest(route[operation.method]!, `${path}${query}`, {
    ...requestOptions,
    method: operation.method,
    params,
  });
}

function operationRequest(operationId: string, options: Parameters<typeof request>[1] = {}) {
  const operation = operations.find((item) => item.operationId === operationId);
  expect(operation, operationId).toBeDefined();
  return request(operation!, options);
}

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

async function enrollDevice(id: string, owner: TestUser) {
  const response = await operationRequest("enrollHerdrDevice", {
    cookie: owner.cookie,
    params: { id },
    headers: writeHeaders,
    body: JSON.stringify({ enroll: true }),
  });
  expect(response.status).toBe(201);
  return (await response.json()).data as { id: string; credential: string };
}

function submitBaseline(credential: string, streamId = randomUUID(), agentSessionId?: string) {
  const sentAt = new Date().toISOString();
  return operationRequest("receiveHerdrSubmission", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      submissionId: randomUUID(),
      streamId,
      sequence: 0,
      kind: "baseline",
      sentAt,
      gapBeforeBaseline: false,
      observations: agentSessionId
        ? [
            {
              provider: "herdr",
              agentSessionId,
              observationId: randomUUID(),
              observedAt: sentAt,
              agentType: "codex",
              status: "working",
              order: 1,
            },
          ]
        : [],
    }),
  });
}

async function expectDenied(response: Response, code: ErrorCode) {
  expect(response.status).toBe(ERROR_STATUS[code]);
  expect(await response.json()).toEqual({
    error: {
      code,
      message: ERROR_MESSAGES[code],
      requestId: response.headers.get("x-request-id"),
    },
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
}

describe("published API authentication boundary", () => {
  it.each(operations)("$method $path: anonymous", async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    const params =
      rule.session === "platformAdmin" ? { feedbackId, userId: user.userId } : undefined;
    const response = await request(operation, { params });
    if (rule.anonymous === 200) {
      expect(response.status).toBe(200);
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
        [people.teamOwner.userId, people.teamMember.userId].sort(),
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
    if (principal === "teamMember" || principal === "teamOwner") expected.push(teamId);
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
    ).toMatchObject({ shareWorkStatus: false });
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
    const { id, projectId, taskId } = personalFixture;
    const params = { id, projectId, taskId };
    const owner = { cookie: people.personalOwner.cookie, params, headers: writeHeaders };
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
    const start = {
      action: "start",
      revision: 0,
      requestKey: randomUUID(),
      projectId,
      gitContext: { state: "detached" },
    };
    const pause = { action: "pause", revision: 1, requestKey: randomUUID() };
    const stop = { action: "stop", revision: 2, requestKey: randomUUID(), billable: false };

    const idle = await readTimer(timer.token);
    expect(idle.status).toBe(200);
    expect((await idle.json()).data).toMatchObject({ state: "idle", control: false });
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
    const secondId = personalWorkspaceIds.get(user.userId)!;
    const first = await enrollDevice(personalId, people.personalOwner);
    const second = await enrollDevice(secondId, user);
    expect((await submitBaseline(first.credential)).status).toBe(204);
    expect((await submitBaseline(second.credential)).status).toBe(204);
    const revoked = await operationRequest("revokeHerdrDevice", {
      cookie: people.personalOwner.cookie,
      params: { id: personalId, deviceId: first.id },
      headers: writeHeaders,
      body: "{}",
    });
    expect(revoked.status).toBe(200);
    await expectDenied(await submitBaseline(first.credential), "UNAUTHENTICATED");
    expect(
      await db.herdrSubmission.findMany({ select: { deviceId: true, workspaceId: true } }),
    ).toEqual(
      expect.arrayContaining([
        { deviceId: first.id, workspaceId: personalId },
        { deviceId: second.id, workspaceId: secondId },
      ]),
    );
    expect(await db.herdrSubmission.count()).toBe(2);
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

describe("other machine credential types", () => {
  type MachineAccess = NonNullable<(typeof apiAuthorizationMatrix)[string]["machine"]>;
  let credentials: { allowed: MachineAccess[]; options: Parameters<typeof request>[1] }[];

  beforeAll(async () => {
    const { id, projectId } = personalFixture;
    const options = {
      cookie: people.personalOwner.cookie,
      params: { id, projectId },
      headers: writeHeaders,
    };
    async function token(body: object) {
      const response = await operationRequest("issueProjectTerminalToken", {
        ...options,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(201);
      return (await response.json()).data.token as string;
    }
    const timer = await token({ control: false });
    const control = await token({ control: true });
    const task = await token({ purpose: "TASK_READ" });
    const device = await enrollDevice(id, people.personalOwner);
    const bearer = (credential: string) => ({ headers: { authorization: `Bearer ${credential}` } });
    const externalId = "matrix:credential-type";
    credentials = [
      { allowed: ["timer", "timerControl"], options: bearer(timer) },
      { allowed: ["timer", "timerControl"], options: bearer(control) },
      { allowed: ["taskRead"], options: bearer(task) },
      { allowed: ["herdr"], options: bearer(device.credential) },
      {
        allowed: ["report"],
        options: signedReportOptions(
          JSON.stringify({
            externalId,
            title: "Synthetic report",
            description: "Matrix credential",
          }),
          "report.v1",
        ),
      },
      {
        allowed: ["reportStatus"],
        options: signedReportOptions(
          JSON.stringify({ externalId, sentAt: Math.floor(Date.now() / 1000) }),
          `report.status.v1\n${people.personalOwner.userId}`,
        ),
      },
    ];
  });

  it.each(operations)(
    "$operationId rejects credential types outside its access rule",
    async (operation) => {
      const rule = apiAuthorizationMatrix[operation.operationId]!;
      const { id, projectId, taskId, entryId, invoiceId, clientId } = personalFixture;
      const params = {
        id,
        projectId,
        taskId,
        entryId,
        invoiceId,
        clientId,
        feedbackId,
        userId: user.userId,
      };
      for (const { allowed, options } of credentials) {
        if (rule.machine && allowed.includes(rule.machine)) continue;
        const response = await request(operation, {
          ...options,
          params,
          body: operation.method === "GET" ? undefined : options?.body,
        });
        if (rule.anonymous === 200) expect(response.status).toBe(200);
        else await expectDenied(response, rule.anonymous);
      }
    },
  );
});

async function createPersonalResources(fixture: WorkspaceFixture, owner: TestUser) {
  const { id: workspaceId, projectId, taskId } = fixture;
  const params = { id: workspaceId, projectId, taskId, invoiceId: fixture.invoiceId };
  const options = { cookie: owner.cookie, headers: writeHeaders, params };
  async function save(operationId: string, body: object, status = 201) {
    const response = await operationRequest(operationId, {
      ...options,
      body: JSON.stringify(body),
    });
    expect(response.status, operationId).toBe(status);
    return (await response.json()).data.id as string;
  }
  const repositoryLinkId = await save("createRepositoryLink", {
    creationKey: uuidv7(),
    url: "https://github.com/example/matrix",
  });
  const pullRequestLinkId = await save("createPullRequestLink", {
    creationKey: uuidv7(),
    url: "https://github.com/example/matrix/pull/1",
  });
  const tokenId = await save("issueProjectTerminalToken", { purpose: "TASK_READ" });
  const eligibleEntryId = await save("createTimeEntry", {
    creationKey: uuidv7(),
    startsAt: `${date}T11:00:00Z`,
    endsAt: `${date}T12:00:00Z`,
    billable: true,
  });
  await save("finalizeInvoice", { action: "finalize" }, 200);
  const paymentId = await save("recordInvoicePayment", {
    requestId: uuidv7(),
    amount: "1",
    paymentDate: date,
  });

  const start = await db.projectTimerRequest.create({
    data: { workspaceId, projectId, requestKey: uuidv7(), action: "start", inputRevision: 0 },
  });
  const session = await db.completedTimerSession.create({
    data: {
      workspaceId,
      projectId,
      startRequestKey: start.requestKey,
      stoppedAt: new Date(`${date}T12:00:00Z`),
    },
  });
  const link = await db.completedTimerSessionPullRequest.create({
    data: {
      workspaceId,
      projectId,
      sessionId: session.id,
      repositoryId: "44",
      repositoryName: "example/matrix",
      number: 1n,
      connectionRevision: 1,
      creationKey: uuidv7(),
    },
  });

  const device = await enrollDevice(workspaceId, owner);
  const streamId = randomUUID();
  const agentSessionId = randomUUID();
  expect((await submitBaseline(device.credential, streamId, agentSessionId)).status).toBe(204);
  const heartbeat = await operationRequest("receiveHerdrSubmission", {
    headers: { authorization: `Bearer ${device.credential}`, "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      submissionId: randomUUID(),
      streamId,
      sequence: 1,
      kind: "heartbeat",
      sentAt: new Date().toISOString(),
    }),
  });
  expect(heartbeat.status).toBe(204);
  const agent = { deviceId: device.id, streamId, agentSessionId };
  const herdrAssociationId = await save("createHerdrAssociation", {
    agent,
    target: { type: "project", projectId },
  });
  return {
    ...fixture,
    repositoryLinkId,
    pullRequestLinkId,
    tokenId,
    eligibleEntryId,
    paymentId,
    sessionId: session.id,
    sessionAssociationId: link.id,
    herdrAssociationId,
    agent,
  };
}

async function createTeamResources(
  fixture: WorkspaceFixture,
  owner: TestUser,
  member: TestUser,
  invitee: TestUser,
) {
  const membership = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: fixture.id, userId: member.userId } },
  });
  const mail = vi
    .fn<(message: { to: string; code: string }) => Promise<void>>()
    .mockResolvedValue(undefined);
  const mailer = vi.spyOn(verificationMail, "getVerificationMailer").mockReturnValue(mail);
  try {
    const options = { cookie: invitee.cookie, headers: writeHeaders };
    const verification = await operationRequest("verifyAccountEmail", {
      ...options,
      body: JSON.stringify({ action: "request" }),
    });
    expect(verification.status).toBe(200);
    expect(mail.mock.lastCall?.[0].to).toBe(invitee.email);
    const confirmed = await operationRequest("verifyAccountEmail", {
      ...options,
      body: JSON.stringify({ action: "confirm", code: mail.mock.lastCall![0].code }),
    });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ data: { status: "verified" } });
  } finally {
    mailer.mockRestore();
  }
  const invitation = await operationRequest("issueTeamInvitation", {
    cookie: owner.cookie,
    params: { id: fixture.id },
    headers: writeHeaders,
    body: JSON.stringify({ email: invitee.email }),
  });
  expect(invitation.status).toBe(201);
  return {
    ...fixture,
    memberId: member.userId,
    membershipVersion: membership.membershipVersion,
    invitationId: (await invitation.json()).data.id as string,
  };
}

type PersonalResources = Awaited<ReturnType<typeof createPersonalResources>>;
type TeamResources = Awaited<ReturnType<typeof createTeamResources>>;

async function expectEquivalentDenials(foreign: Response, absent: Response, status = 404) {
  expect(foreign.status).toBe(status);
  expect(absent.status).toBe(status);
  const foreignBody = await foreign.json();
  const absentBody = await absent.json();
  expect(foreignBody).toEqual(absentBody);
  const code = foreignBody.error.code as ErrorCode;
  expect(ERROR_STATUS[code]).toBe(status);
  expect(foreignBody).toEqual({
    error: { code, requestId: foreign.headers.get("x-request-id"), message: ERROR_MESSAGES[code] },
  });
  for (const header of ["cache-control", "content-type", "x-request-id"]) {
    expect(foreign.headers.get(header)).toBe(absent.headers.get(header));
  }
  expect(foreign.headers.get("cache-control")).toBe("no-store");
}

describe("resource ID boundaries", () => {
  let personal: PersonalResources;
  let otherPersonal: PersonalResources;
  let team: TeamResources;
  let otherTeam: TeamResources;
  let siblingProject: { id: string; taskId: string };

  beforeAll(async () => {
    const foreign = await createWorkspaceFixture(
      personalWorkspaceIds.get(user.userId)!,
      user,
      "Matrix other Personal project",
    );
    const foreignTeamId = await createTeamWorkspace(db, user.userId, [
      { userId: people.removedMember.userId, role: "MEMBER" },
    ]);
    const foreignTeam = await createWorkspaceFixture(
      foreignTeamId,
      user,
      "Matrix other Team project",
    );
    personal = await createPersonalResources(personalFixture, people.personalOwner);
    otherPersonal = await createPersonalResources(foreign, user);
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
    team = await createTeamResources(
      teamFixture,
      people.teamOwner,
      people.teamMember,
      people.personalOwner,
    );
    otherTeam = await createTeamResources(foreignTeam, user, people.removedMember, admin);
  });

  const workspaceOperations = operations.filter((operation) =>
    operation.path.includes("/workspaces/{id}"),
  );

  function parameters(
    operationId: string,
    fixture: PersonalResources | TeamResources,
  ): Record<string, string> {
    const params: Record<string, string> = {
      id: fixture.id,
      projectId: fixture.projectId,
      taskId: fixture.taskId,
      entryId: fixture.entryId,
      clientId: fixture.clientId,
      invoiceId: fixture.invoiceId,
    };
    if ("agent" in fixture) {
      Object.assign(params, {
        tokenId: fixture.tokenId,
        deviceId: fixture.agent.deviceId,
        sessionId: fixture.sessionId,
        paymentId: fixture.paymentId,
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

  function bodyFor(operationId: string, fixture: PersonalResources | TeamResources) {
    const interval = { startsAt: `${date}T13:00:00Z`, endsAt: `${date}T14:00:00Z` };
    const selection = { number: 1, connectionRevision: 1, creationKey: uuidv7() };
    const repositoryUrl = "https://github.com/example/matrix-2";
    const pullRequestUrl = `${repositoryUrl}/pull/2`;
    const bodies: Record<string, object> = {
      createClient: { name: "Matrix client" },
      renameClient: { name: "Matrix renamed client" },
      createProject: { name: "Matrix new project", creationKey: uuidv7() },
      updateProject: { revision: 1, clientId: fixture.clientId },
      createInvoice: {
        clientId: fixture.clientId,
        entryIds: ["eligibleEntryId" in fixture ? fixture.eligibleEntryId : fixture.entryId],
      },
      finalizeInvoice: { action: "finalize" },
      discardInvoice: { action: "discard" },
      recordInvoicePayment: { requestId: uuidv7(), amount: "1", paymentDate: date },
      reverseInvoicePayment: { action: "reverse" },
      setProjectRate: { revision: 1, amount: "70", currency: "EUR" },
      createTask: { title: "Matrix new task", type: "FEATURE", creationKey: uuidv7() },
      updateTask: { revision: 0, title: "Matrix renamed task" },
      updateTeamTaskStatus: { revision: 0, status: "IN_PROGRESS" },
      changeGitHubRepositoryConnection: { action: "disconnect", revision: 0 },
      createRepositoryLink: { url: repositoryUrl, creationKey: uuidv7() },
      updateRepositoryLink: { url: repositoryUrl, revision: 0 },
      removeRepositoryLink: { revision: 0 },
      createPullRequestLink: { url: pullRequestUrl, creationKey: uuidv7() },
      updatePullRequestLink: { url: pullRequestUrl, revision: 0 },
      removePullRequestLink: { revision: 0 },
      createConnectedPullRequestLink: selection,
      createCompletedSessionAssociation: selection,
      createTimeEntry: { ...interval, creationKey: uuidv7() },
      updateTimeEntry: { ...interval, revision: 0 },
      issueProjectTerminalToken: { purpose: "TASK_READ" },
      revokeProjectTerminalToken: {},
      updateProjectTimer: {
        action: "start",
        projectId: fixture.projectId,
        revision: 0,
        requestKey: uuidv7(),
      },
      enrollHerdrDevice: { enroll: true },
      revokeHerdrDevice: {},
      removeHerdrAssociation: {},
    };
    if ("agent" in fixture) {
      bodies.removeCompletedSessionAssociation = { associationId: fixture.sessionAssociationId };
      bodies.createHerdrAssociation = {
        agent: fixture.agent,
        target: { type: "project", projectId: fixture.projectId },
      };
    } else {
      const membership = { membershipVersion: fixture.membershipVersion };
      bodies.removeTeamMember = { ...membership, userId: fixture.memberId };
      bodies.transferTeamOwnership = bodies.removeTeamMember;
      bodies.leaveTeam = membership;
      bodies.setWorkStatusSharing = { ...membership, shareWorkStatus: true };
      bodies.setTeamPresencePreference = { ...membership, shareOnlinePresence: true };
      bodies.recordTeamPresence = membership;
      bodies.issueTeamInvitation = { email: "matrix-invitation@example.com" };
      bodies.revokeTeamInvitation = { invitationId: fixture.invitationId };
      bodies.setTeamTaskAssignee = { userId: fixture.memberId };
    }
    return bodies[operationId];
  }

  function queryFor(operationId: string) {
    if (["exportTimesheetCsv", "getDevelopmentCostReport"].includes(operationId))
      return `?start=${date}&end=${date}`;
    if (operationId === "getTimeSummary") return `?date=${date}`;
    if (operationId === "listHerdrTargets") return "?type=project";
    if (
      [
        "listGitHubPullRequests",
        "listGitHubBranches",
        "listGitHubCommits",
        "listGitHubIssues",
      ].includes(operationId)
    )
      return "?revision=0";
    return "";
  }

  it.each(workspaceOperations)("$operationId: saved and absent path IDs", async (operation) => {
    const { operationId } = operation;
    const role = apiAuthorizationMatrix[operationId]!.session;
    const isTeam = ["teamOwner", "teamMember", "leaveTeam", "assigned"].includes(role);
    const own = isTeam ? team : personal;
    const other = isTeam ? otherTeam : otherPersonal;
    const ownParams = parameters(operationId, own);
    const otherParams = parameters(operationId, other);
    const headers = { ...writeHeaders, "x-request-id": randomUUID() };
    const caller =
      role === "leaveTeam" || role === "teamMember"
        ? people.teamMember
        : isTeam
          ? people.teamOwner
          : people.personalOwner;
    const fields = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
    for (const [index, name] of fields.entries()) {
      expect(ownParams[name], name).toBeDefined();
      expect(otherParams[name], name).toBeDefined();
      // The descendant IDs must identify saved records in the other workspace.
      // Keep them the same when the selected ID changes to an absent value.
      const foreignParams = { ...ownParams };
      for (const field of fields.slice(index)) foreignParams[field] = otherParams[field]!;
      const foreignBody =
        name === "id" ||
        (name === "projectId" && operationId === "createInvoice") ||
        (["projectId", "sessionId"].includes(name) &&
          operationId === "removeCompletedSessionAssociation");
      const body = bodyFor(operationId, foreignBody ? other : own);
      if (operation.method !== "GET") expect(body, operationId).toBeDefined();
      const options = {
        cookie: caller.cookie,
        headers,
        query: queryFor(operationId),
        body: body === undefined ? undefined : JSON.stringify(body),
      };
      await expectEquivalentDenials(
        await request(operation, {
          ...options,
          params: foreignParams,
        }),
        await request(operation, { ...options, params: { ...foreignParams, [name]: fixtureId } }),
      );
    }
  });

  async function compareBodies(
    operationId: string,
    params: Record<string, string>,
    owner: TestUser,
    foreignBody: object,
    missingBody: object,
    status = 404,
  ) {
    const options = {
      cookie: owner.cookie,
      params,
      headers: { ...writeHeaders, "x-request-id": randomUUID() },
    };
    await expectEquivalentDenials(
      await operationRequest(operationId, { ...options, body: JSON.stringify(foreignBody) }),
      await operationRequest(operationId, { ...options, body: JSON.stringify(missingBody) }),
      status,
    );
  }

  it("checks client and entry IDs in project and invoice writes", async () => {
    const owner = people.personalOwner;
    const params = { id: personal.id, projectId: personal.projectId };
    const project = { revision: 1 };
    await compareBodies(
      "updateProject",
      params,
      owner,
      { ...project, clientId: otherPersonal.clientId },
      { ...project, clientId: fixtureId },
    );
    const assigned = await operationRequest("updateProject", {
      cookie: owner.cookie,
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
      owner,
      { ...invoice, clientId: otherPersonal.clientId },
      { ...invoice, clientId: fixtureId },
      409,
    );
    await compareBodies(
      "createInvoice",
      params,
      owner,
      { ...invoice, entryIds: [otherPersonal.eligibleEntryId] },
      { ...invoice, entryIds: [fixtureId] },
      409,
    );
    const created = await operationRequest("createInvoice", {
      cookie: owner.cookie,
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
    const owner = people.teamOwner;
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
        owner,
        { ...version, userId: otherTeam.memberId },
        { ...version, userId: fixtureId },
        409,
      );
    }
    const assigned = await operationRequest("setTeamTaskAssignee", {
      cookie: owner.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ userId: team.memberId }),
    });
    expect(assigned.status).toBe(200);
    expect((await assigned.json()).data).toMatchObject({ assignee: { userId: team.memberId } });
    await compareBodies(
      "revokeTeamInvitation",
      params,
      owner,
      { invitationId: otherTeam.invitationId },
      { invitationId: fixtureId },
    );
    await compareBodies(
      "acceptTeamInvitation",
      {},
      people.personalOwner,
      { invitationId: otherTeam.invitationId },
      { invitationId: fixtureId },
    );
    const accepted = await operationRequest("acceptTeamInvitation", {
      cookie: people.personalOwner.cookie,
      headers: writeHeaders,
      body: JSON.stringify({ invitationId: team.invitationId }),
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).data).toMatchObject({ id: team.invitationId });
    expect(
      await db.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: team.id, userId: people.personalOwner.userId },
        },
      }),
    ).toMatchObject({ role: "MEMBER" });
  });

  it("permits workspace Admin export without platform administration", async () => {
    const workspaceId = team.id;
    const userId = demoted.userId;
    await db.workspaceMember.create({ data: { workspaceId, userId, role: "ADMIN" } });
    try {
      const options = { cookie: demoted.cookie, params: { id: workspaceId } };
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
      people.personalOwner,
      { associationId: otherPersonal.sessionAssociationId },
      { associationId: fixtureId },
    );
    const removed = await operationRequest("removeCompletedSessionAssociation", {
      cookie: people.personalOwner.cookie,
      params,
      headers: writeHeaders,
      body: JSON.stringify({ associationId: personal.sessionAssociationId }),
    });
    expect(removed.status).toBe(200);
    expect((await removed.json()).data.id).toBe(personal.sessionAssociationId);
  });

  it("checks the project binding of timer reads and transitions", async () => {
    const owner = people.personalOwner;
    const params = { id: personal.id, projectId: personal.projectId };
    const options = { cookie: owner.cookie, params, headers: writeHeaders };
    const timer = await operationRequest("getProjectTimer", options);
    expect(timer.status).toBe(200);
    const { revision, state } = (await timer.json()).data;
    expect(state).toBe("idle");
    const start = { action: "start", revision, requestKey: uuidv7() };
    await compareBodies(
      "updateProjectTimer",
      params,
      owner,
      { ...start, projectId: otherPersonal.projectId },
      { ...start, projectId: fixtureId },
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
      cookie: people.personalOwner.cookie,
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
      );
    }
  });

  it("checks Herdr target and agent IDs against saved records", async () => {
    const params = { id: personal.id };
    const owner = people.personalOwner;
    const { agent, projectId, taskId, sessionId } = personal;
    for (const field of ["deviceId", "streamId", "agentSessionId"] as const) {
      const target = { type: "project", projectId };
      await compareBodies(
        "createHerdrAssociation",
        params,
        owner,
        { target, agent: { ...agent, [field]: otherPersonal.agent[field] } },
        { target, agent: { ...agent, [field]: fixtureId } },
        409,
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
        owner,
        { agent, target },
        { agent, target: missing[index] },
      );
    }
    for (const target of [
      { type: "task", projectId, taskId },
      { type: "workSession", projectId, workSessionId: sessionId },
    ]) {
      const created = await operationRequest("createHerdrAssociation", {
        cookie: owner.cookie,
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
        cookie: owner.cookie,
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
      cookie: owner.cookie,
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
  const savedFeedback = await db.feedback.findUniqueOrThrow({ where: { id: feedbackId } });
  const headers = {
    ...writeHeaders,
    "x-request-id": randomUUID(),
    [EXPECTED_FEEDBACK_UPDATED_AT_HEADER]: savedFeedback.updatedAt.toISOString(),
  };
  const grantBody = JSON.stringify({ plan: "PRO", reason: "Synthetic grant" });
  const grantResponse = await operationRequest("createPlanGrant", {
    cookie: admin.cookie,
    params: { userId: user.userId },
    headers,
    body: grantBody,
  });
  expect(grantResponse.status).toBe(200);
  const grantId = (await grantResponse.json()).data.id as string;
  const grant = await db.planGrant.findUniqueOrThrow({ where: { id: grantId } });
  expect(grant.userId).toBe(user.userId);
  const listed = await operationRequest("listPlanGrants", {
    cookie: admin.cookie,
    params: { userId: user.userId },
    headers,
  });
  expect(listed.status).toBe(200);
  expect((await listed.json()).data).toMatchObject({
    user: { id: user.userId },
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
      params: { userId: user.userId },
      missing: { userId: fixtureId },
      body: undefined,
    },
    {
      operationId: "createPlanGrant",
      params: { userId: user.userId },
      missing: { userId: fixtureId },
      body: grantBody,
    },
    {
      operationId: "revokePlanGrant",
      params: { userId: user.userId, grantId },
      missing: { userId: user.userId, grantId: fixtureId },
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
  );
  const revoked = await operationRequest("revokePlanGrant", {
    cookie: admin.cookie,
    params: { userId: user.userId, grantId },
    headers,
  });
  expect(revoked.status).toBe(200);
  expect((await revoked.json()).data).toMatchObject({ id: grantId, revokedAt: expect.any(String) });
});
