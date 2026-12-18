import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from "@devws/contracts";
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
  vi.stubEnv("REPORT_INTAKE_SECRET", "a".repeat(64));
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
  options: Pick<ApiRequestOptions, "cookie" | "headers" | "params"> = {},
) {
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
  return apiRequest(route[operation.method]!, path, {
    ...options,
    method: operation.method,
    params,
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
