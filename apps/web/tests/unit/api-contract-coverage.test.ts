import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildOpenApiDocument,
  ChangeNameInput,
  CreateTeamWorkspaceInput,
  ProjectName,
  ProjectResponseName,
  InvoiceItem,
  GitHubItemRights,
  ERROR_STATUS,
  ErrorResponse,
  BillingProviderErrorResponse,
  REPORT_STATUS_MAX_BODY_BYTES,
  ReportInput,
  dataEnvelope,
  Pagination,
  ReportStatusInput,
} from "@devws/contracts";
import { HerdrSubmissionInput, HERDR_MAX_BODY_BYTES } from "@devws/contracts/herdr-values";
import { HerdrHistory } from "@devws/contracts/herdr-history";
import { HerdrMonitoringQuery, HerdrTargetOptions } from "@devws/contracts/herdr-monitoring";
import { TASK_WRITE_MAX_BODY_BYTES } from "@devws/contracts/task-values";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Ajv2020 } from "ajv/dist/2020";
import type { ApiRouteConfig } from "@/lib/api/handler";
import { DEFAULT_MAX_BODY_BYTES } from "@/lib/api/mutation-body";
import { authenticateTaskReadToken, authenticateTerminalToken } from "@/modules/terminal-tokens";

vi.mock("@/app/api/v1/github/navigation", () => ({
  githubNavigation: (handler: unknown) => handler,
}));

// Capture the actual handler configuration without running a request or using the database.
vi.mock("@/lib/api/handler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/handler")>()),
  apiHandler: (config: ApiRouteConfig<unknown, unknown, boolean, unknown>) =>
    Object.assign(() => {}, { config }),
}));

// Mark shared fallback functions so an unrecognized handler cannot be silently ignored.
vi.mock("@/lib/api/fallback", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api/fallback")>();
  const mark = <T extends Record<string, unknown>>(handlers: T): T => {
    for (const handler of Object.values(handlers))
      Object.assign(handler as object, { fallback: true });
    return handlers;
  };
  return {
    ...original,
    notFoundHandler: (...args: Parameters<typeof original.notFoundHandler>) =>
      Object.assign(original.notFoundHandler(...args), { notFound: true }),
    getOnlyRouteHandlers: (...args: Parameters<typeof original.getOnlyRouteHandlers>) =>
      mark(original.getOnlyRouteHandlers(...args)),
    getRouteFallbackHandlers: (...args: Parameters<typeof original.getRouteFallbackHandlers>) =>
      mark(original.getRouteFallbackHandlers(...args)),
    getExplicitRouteFallbackHandlers: (
      ...args: Parameters<typeof original.getExplicitRouteFallbackHandlers>
    ) => mark(original.getExplicitRouteFallbackHandlers(...args)),
  };
});

type Schema = Record<string, unknown>;
type Operation = {
  operationId: string;
  security?: Record<string, unknown>[];
  requestBody?: {
    required: boolean;
    description: string;
    "x-max-body-bytes": number;
    content: Record<string, { schema: Schema }>;
  };
  responses: Record<
    string,
    { content?: Record<string, { schema: Schema }>; headers?: Record<string, unknown> }
  >;
};
type Captured = {
  notFound?: true;
  fallback?: true;
  config?: ApiRouteConfig<unknown, unknown, boolean, unknown>;
};
const root = fileURLToPath(new URL("../../src/app/api/v1/", import.meta.url));
const document = buildOpenApiDocument("better-auth.session_token");
const paths = document.paths as Record<string, Record<string, Operation>>;
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function expand(value: unknown, schemas = document.components.schemas): unknown {
  if (Array.isArray(value)) return value.map((child) => expand(child, schemas));
  if (value && typeof value === "object") {
    const schema = value as Schema;
    if (typeof schema.$ref === "string") {
      const name = schema.$ref.replace("#/components/schemas/", "");
      const target = schemas[name];
      expect(target, name).toBeDefined();
      return expand(target, schemas);
    }
    return Object.fromEntries(
      Object.entries(schema).map(([key, child]) => [key, expand(child, schemas)]),
    );
  }
  return value;
}

function runtimeSchema(schema: z.ZodType, io: "input" | "output") {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    override: ({ jsonSchema }) => {
      if (io === "output" && jsonSchema.additionalProperties === false)
        delete jsonSchema.additionalProperties;
    },
  });
  delete json.$schema;
  return json;
}

// The machine endpoints authenticate and parse the raw bytes in their reader functions.
const machine = {
  "/api/v1/herdr/intake": {
    security: "herdrBearer",
    body: HerdrSubmissionInput,
    maxBodyBytes: HERDR_MAX_BODY_BYTES,
    status: [204],
  },
  "/api/v1/reports": {
    security: "reportSignature",
    body: ReportInput,
    maxBodyBytes: TASK_WRITE_MAX_BODY_BYTES,
    status: [200, 202],
  },
  "/api/v1/reports/status": {
    security: "reportSignature",
    body: ReportStatusInput,
    maxBodyBytes: REPORT_STATUS_MAX_BODY_BYTES,
    status: [200],
  },
} as Record<
  string,
  {
    security: string;
    body: z.ZodType;
    maxBodyBytes: number;
    status: number[];
  }
>;

// These handlers return the list envelope from the domain module.
const paginated = new Set([
  "listHerdrAlerts",
  "listHerdrProfiles",
  "listHerdrProfileSessions",
  "listWorkspaces",
  "listTeamOverview",
  "listTeamMembers",
  "listProjects",
  "listTasks",
  "listInvoices",
  "listTimeEntries",
  "listProjectRates",
  "listCompletedTimerSessions",
  "listAdminFeedback",
  "listAdminUsers",
  "listPlanGrants",
]);

function responseEnvelope(response: z.ZodType, operationId: string): Schema {
  const base = dataEnvelope(response);
  const envelope = [
    "listTaskGitHubAttachments",
    "listCompletedSessionGitHubAttachments",
    "listPullRequestLinks",
    "listCompletedTimerSessions",
  ].includes(operationId)
    ? base.extend({ rights: GitHubItemRights.optional() })
    : base;
  if (paginated.has(operationId)) {
    return runtimeSchema(envelope.extend({ pagination: Pagination }), "output");
  }
  if (operationId === "listClients") {
    return runtimeSchema(envelope.extend({ pagination: Pagination.optional() }), "output");
  }
  return runtimeSchema(envelope, "output");
}

function verifyEnvelope(schema: Schema, response: z.ZodType, operationId: string) {
  // Timer operations publish a union of envelopes. Compare every full envelope.
  if (Array.isArray(schema.anyOf) && response instanceof z.ZodUnion) {
    expect(schema).toEqual({
      anyOf: response.options.map((variant) => responseEnvelope(variant as z.ZodType, operationId)),
    });
  } else {
    expect(schema).toEqual(responseEnvelope(response, operationId));
  }
}

const id = "00000000-0000-4000-8000-000000000001";
const creationKey = id;
const revision = 0;
const membershipVersion = id;
const startsAt = "2026-01-01T10:00:00Z";
const endsAt = "2026-01-01T11:00:00Z";
const repository = "https://github.com/example/project";
const pullRequest = `${repository}/pull/1`;
const requestExamples: Record<string, Record<string, unknown>> = {
  ChangePasswordInput: {
    currentPassword: "a".repeat(15),
    newPassword: "b".repeat(15),
    revokeDevices: false,
  },
  ChangeNameInput: { name: "New name" },
  CreateTeamWorkspaceInput: { name: "Team", creationKey },
  RemoveTeamMemberInput: { userId: id, membershipVersion },
  TransferTeamOwnershipInput: { userId: id, membershipVersion },
  LeaveTeamInput: { membershipVersion },
  WorkStatusPreference: { shareWorkStatus: true, membershipVersion },
  LastActivePreference: { shareLastActive: true, membershipVersion },
  PresencePreference: { shareOnlinePresence: true, membershipVersion },
  PresenceActivity: { membershipVersion },
  CreateFeedbackInput: { category: "BUG", message: "Test feedback" },
  UpdateFeedbackInput: { status: "CLOSED" },
  CreatePlanGrantInput: { plan: "PRO", reason: "Test grant" },
  ReadHerdrAlerts: { through: "1" },
  ChangeHerdrAlertPreferences: { errors: false },
  ChangePreferences: { timezone: "Europe/Sofia", currency: "USD", appearance: "DARK" },
  SetOnboardingPreferenceInput: { hidden: true },
  AccountEmailVerificationInput: { action: "request" },
  TeamInvitationAction: { invitationId: id },
  IssueTeamInvitation: { email: "member@example.com" },
  SaveClientInput: { name: "Client" },
  CreateProjectInput: { name: "Project", creationKey },
  UpdateProjectInput: { revision, name: "Project" },
  CreateInvoiceInput: { clientId: id, entryIds: [id] },
  PatchInvoiceInput: { action: "finalize" },
  DiscardInvoiceInput: { action: "discard" },
  RecordInvoicePaymentInput: { requestId: id, amount: "10.00", paymentDate: "2026-01-01" },
  ReverseInvoicePaymentInput: { action: "reverse" },
  SetProjectRateInput: { revision, amount: "10", currency: "EUR" },
  CreateTaskInput: { creationKey, title: "Task", type: "FEATURE" },
  UpdateTaskInput: { revision, title: "Task" },
  SetTeamTaskAssigneeInput: { userId: id },
  UpdateTeamTaskStatusInput: { revision, status: "DONE" },
  GitHubFlowWrite: { action: "start" },
  GitHubRepositoryWrite: { action: "preview", revision },
  CreateRepositoryLinkInput: { url: repository, creationKey },
  UpdateRepositoryLinkInput: { url: repository, revision },
  RemoveManualLinkInput: { revision },
  CreatePullRequestLinkInput: { url: pullRequest, creationKey },
  UpdatePullRequestLinkInput: { url: pullRequest, revision },
  CreateConnectedPullRequestLinkInput: { number: 1, connectionRevision: revision, creationKey },
  CreateGitHubAttachmentInput: {
    kind: "ISSUE",
    number: 1,
    connectionRevision: revision,
    creationKey,
  },
  RemoveCompletedSessionAssociation: { associationId: id },
  SearchWorkspaceInvoicesInput: { state: "draft" },
  ExportWorkspaceInvoicesInput: { state: "draft" },
  SearchProjectsInput: { sort: "name", text: "release" },
  SearchTasksInput: { status: ["TODO"], assignee: "me", text: "review" },
  SearchWorkHistoryInput: { q: "review", billable: false },
  SearchAllWorkHistoryInput: { q: "review", workspaceId: "01890000-0000-7000-8000-000000000001" },
  CreateTimeEntryInput: { creationKey, startsAt, endsAt },
  UpdateTimeEntryInput: { revision, startsAt, endsAt },
  TerminalTokenIssueInput: { purpose: "TIMER" },
  TerminalTokenWriteInput: {},
  UpdateCompletedTimerSessionInput: { revision, description: "Test" },
  SetTimerDetailsInput: { revision, description: null, taskId: null },
  UpdateTimerInput: { action: "start", projectId: id, revision, requestKey: id },
  ReportInput: { externalId: "report-1", title: "Task", description: "Report" },
  ReportStatusInput: { externalId: "report-1", sentAt: 1767225600 },
  HerdrSubmissionInput: {
    version: 1,
    submissionId: id,
    streamId: id,
    sentAt: "2026-01-01T10:00:00.000Z",
    sequence: 0,
    kind: "baseline",
    gapBeforeBaseline: false,
    observations: [],
  },
  CreateHerdrProfile: { name: "A" },
  UpdateHerdrProfile: { revision: 1, archived: true },
  DeleteHerdrProfile: { revision: 1 },
  HerdrAssignmentInput: {
    action: "assign",
    deviceId: id,
    agentSessionId: id,
    firstStreamId: id,
    assignmentRevision: 0,
    profileId: id,
  },
  HerdrEnrollmentInput: { enroll: true },
  RenameHerdrDeviceInput: { name: "Desk" },
  EmptyObject: {},
  HerdrLinkInput: {
    agent: { deviceId: id, streamId: id, agentSessionId: id },
    target: { type: "project", projectId: id },
  },
};

// Status expectations include the domain errors that the route module can return.
// Keep this independent of the document so a status removal or addition requires review.
const errorGroups: [number[], string[]][] = [
  [[400, 401, 403, 404, 429, 500], ["getGitHubActivity"]],
  [[500], ["getHealth", "getOpenApiDocument"]],
  [[500, 503], ["getReady"]],
  [
    [400, 401, 500],
    ["getMe", "listWorkspaces", "listIncomingTeamInvitations"],
  ],
  [[400, 401, 403, 409, 413, 500], ["createTeamWorkspace"]],
  [
    [400, 401, 404, 500],
    [
      "getConnectionStatus",
      "getWorkspace",
      "getWorkStatusSharing",
      "listSharedWorkStatuses",
      "getTeamLastActivePreference",
      "getTeamPresencePreference",
      "listOnlineTeamMembers",
      "listTeamOverview",
    ],
  ],
  [
    [400, 401, 403, 404, 500],
    [
      "listTeamMembers",
      "listOutgoingTeamInvitations",
      "listClients",
      "listProjects",
      "getProject",
      "listInvoices",
      "listInvoiceEntries",
      "getInvoice",
      "listProjectRates",
      "listTasks",
      "getTask",
      "getGitHubRepositoryConnection",
      "listRepositoryLinks",
      "listPullRequestLinks",
      "listCompletedTimerSessions",
      "getCompletedTimerSession",
      "listTaskGitHubAttachments",
      "listCompletedSessionGitHubAttachments",
      "listTimeEntries",
      "getTimeEntry",
      "listProjectTerminalTokens",
      "getDailyWork",
      "getTimeSummary",
      "exportTimesheetCsv",
      "getUninvoicedWork",
      "getFinanceHistory",
      "getClientTotals",
      "getProjectFigures",
      "getProjectBudgets",
      "getDevelopmentCostReport",
      "exportDevelopmentCostReportCsv",
      "listHerdrProfiles",
      "listHerdrProfileSessions",
      "listHerdrDevices",
      "listHerdrAlerts",
      "getHerdrHistory",
      "getHerdrAlertSummary",
      "getHerdrAlertPreferences",
      "getHerdrMonitoring",
      "listHerdrTargets",
    ],
  ],
  [
    [400, 401, 403, 404, 409, 413, 500],
    [
      "removeTeamMember",
      "transferTeamOwnership",
      "leaveTeam",
      "setWorkStatusSharing",
      "setTeamLastActivePreference",
      "setTeamPresencePreference",
      "recordTeamPresence",
      "acceptTeamInvitation",
      "issueTeamInvitation",
      "createProject",
      "updateProject",
      "createInvoice",
      "finalizeInvoice",
      "discardInvoice",
      "recordInvoicePayment",
      "reverseInvoicePayment",
      "setProjectRate",
      "createTask",
      "updateTask",
      "setTeamTaskAssignee",
      "updateTeamTaskStatus",
      "createRepositoryLink",
      "updateRepositoryLink",
      "removeRepositoryLink",
      "createPullRequestLink",
      "updatePullRequestLink",
      "removePullRequestLink",
      "removeCompletedSessionAssociation",
      "removeTaskGitHubAttachment",
      "removeCompletedSessionGitHubAttachment",
      "createTimeEntry",
      "updateTimeEntry",
      "issueProjectTerminalToken",
      "updateProjectTimer",
      "setTimerDetails",
      "updateCompletedTimerSession",
      "syncReportStatus",
      "createHerdrProfile",
      "updateHerdrProfile",
      "deleteHerdrProfile",
      "changeHerdrAssignments",
      "createHerdrAssociation",
      "removeHerdrAssociation",
    ],
  ],
  [[400, 401, 403, 413, 429, 500], ["submitFeedback"]],
  [
    [400, 404, 500],
    ["listAdminFeedback", "getAdminFeedback", "listAdminUsers", "listPlanGrants"],
  ],
  [
    [400, 403, 404, 409, 413, 500],
    ["updateAdminFeedback", "createPlanGrant", "revokePlanGrant"],
  ],
  [
    [400, 401, 403, 413, 500],
    ["setOnboardingPreference", "changePreferences", "changeDisplayName"],
  ],
  [
    [400, 401, 403, 413, 429, 500],
    ["changePassword", "revokeOtherSessions"],
  ],
  [[400, 401, 403, 409, 413, 500, 503], ["verifyAccountEmail"]],
  [[400, 401, 403, 409, 413, 429, 500, 502, 503], ["createBillingCheckoutSession"]],
  [[400, 401, 403, 404, 413, 429, 500, 502, 503], ["createBillingPortalSession"]],
  [
    [400, 401, 403, 404, 413, 500],
    [
      "revokeTeamInvitation",
      "renameTeamWorkspace",
      "createClient",
      "renameClient",
      "revokeProjectTerminalToken",
      "searchWorkspaceInvoices",
      "exportWorkspaceInvoicesCsv",
      "searchProjects",
      "searchTasks",
      "searchWorkHistory",
      "searchAllWorkHistory",
      "readHerdrAlerts",
      "changeHerdrAlertPreferences",
      "enrollHerdrDevice",
      "renameHerdrDevice",
      "revokeHerdrDevice",
    ],
  ],
  [
    [400, 401, 403, 404, 409, 413, 429, 500, 503],
    ["createConnectedPullRequestLink", "createCompletedSessionAssociation"],
  ],
  [[400, 401, 403, 404, 409, 429, 500, 503], ["resolveCompletedSessionPullRequest"]],
  [
    [400, 401, 403, 404, 409, 413, 429, 500, 503],
    ["createTaskGitHubAttachment", "createCompletedSessionGitHubAttachment"],
  ],
  [
    [400, 401, 403, 404, 409, 429, 500, 503],
    [
      "listGitHubPullRequests",
      "listGitHubBranches",
      "listGitHubCommits",
      "listGitHubIssues",
      "getGitHubCiStatus",
      "openTaskGitHubAttachment",
      "openCompletedSessionGitHubAttachment",
    ],
  ],
  [
    [400, 401, 403, 404, 409, 500],
    ["getProjectTimer", "getGitHubFlow"],
  ],
  [[], ["returnFromGitHubSetup", "finishGitHubAuthorization"]],
  [
    [400, 401, 403, 404, 409, 413, 429, 500, 503],
    ["changeGitHubFlow", "changeGitHubRepositoryConnection"],
  ],
  [[400, 401, 429, 500], ["exportPersonalData"]],
  [[400, 401, 403, 404, 429, 500], ["exportWorkspaceData"]],
  [[400, 401, 404, 409, 413, 500], ["receiveReport"]],
  [[400, 401, 409, 413, 429, 500], ["receiveHerdrSubmission"]],
];
const expectedErrors = new Map(
  errorGroups.flatMap(([statuses, ids]) => ids.map((id) => [id, statuses] as const)),
);

const discovered = new Set<string>();
const routes = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((file) => /^route\./.test(basename(file)))
  .sort();
expect(routes.filter((file) => file.startsWith("[[...path]]/route."))).toHaveLength(1);
const operations: { path: string; method: string; config: NonNullable<Captured["config"]> }[] = [];
for (const file of routes) {
  // Fail explicitly for any route extension outside the Next.js defaults.
  expect(basename(file), file).toMatch(/^route\.(?:ts|tsx|js|jsx)$/);
  const route = (await import(join(root, file))) as Record<string, Captured>;
  if (file.startsWith("[[...path]]/route.")) {
    // The global 404 handler is described in the document introduction.
    expect(document.info.description).toContain("NOT_FOUND");
    for (const method of methods) {
      expect(route[method]?.notFound, method).toBe(true);
      expect(route[method], method).toBe(route.GET);
    }
    continue;
  }
  const directory = dirname(file);
  const path =
    directory === "." ? "/api/v1" : `/api/v1/${directory.replace(/\[([^\]]+)\]/g, "{$1}")}`;
  for (const method of methods) {
    const handler = route[method];
    if (handler?.config) {
      if (method === "HEAD" && handler === route.GET) continue;
      expect(method).not.toBe("OPTIONS");
      operations.push({ path, method, config: handler.config });
      discovered.add(`${method} ${path}`);
    } else if (handler) {
      expect(handler.fallback, `${method} ${path}`).toBe(true);
    }
  }
  expect(route.OPTIONS?.fallback, path).toBe(true);
}

describe("published API route coverage", () => {
  it("has exactly the implemented operations, excluding shared fallback and implicit HEAD methods", () => {
    const published = Object.entries(paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect([...discovered].sort()).toEqual(published.sort());
    const operationIds = Object.values(paths).flatMap((ops) =>
      Object.values(ops).map((op) => op.operationId),
    );
    expect(operationIds.sort()).toEqual([...expectedErrors.keys()].sort());
  });

  it("defines the authentication schemes used by the operations", () => {
    expect(document.components.securitySchemes).toEqual({
      sessionCookie: expect.objectContaining({
        type: "apiKey",
        in: "cookie",
        name: "better-auth.session_token",
      }),
      terminalBearer: expect.objectContaining({ type: "http", scheme: "bearer" }),
      taskReadBearer: expect.objectContaining({ type: "http", scheme: "bearer" }),
      herdrBearer: expect.objectContaining({ type: "http", scheme: "bearer" }),
      reportSignature: expect.objectContaining({
        type: "apiKey",
        in: "header",
        name: "X-Report-Signature-256",
      }),
    });
  });

  it("publishes the runtime error envelope", () => {
    expect(expand(document.components.schemas.ErrorResponse)).toEqual(
      runtimeSchema(ErrorResponse, "output"),
    );
    expect(expand(document.components.schemas.BillingProviderErrorResponse)).toEqual(
      runtimeSchema(BillingProviderErrorResponse, "output"),
    );
  });

  it.each(operations)("$method $path", ({ path, method, config }) => {
    const op = paths[path]?.[method.toLowerCase()];
    expect(op).toBeDefined();
    expect(config.route.replace(/\[([^\]]+)\]/g, "{$1}")).toBe(path);
    const special = machine[path];
    const security = special
      ? [{ [special.security]: [] }]
      : config.auth
        ? [
            { sessionCookie: [] },
            ...(config.authenticateBearer
              ? [{ [path.endsWith("/timer") ? "terminalBearer" : "taskReadBearer"]: [] }]
              : []),
          ]
        : undefined;
    expect(op!.security).toEqual(security);
    if (special) {
      expect(config.auth).toBe(false);
      expect(config.originExempt).toBe(true);
    }
    if (config.authenticateBearer) {
      expect(config.authenticateBearer).toBe(
        path.endsWith("/timer") ? authenticateTerminalToken : authenticateTaskReadToken,
      );
    }
    const statuses = Object.keys(op!.responses).map(Number);
    const success =
      special?.status ??
      (path === "/api/v1/feedback"
        ? [200, 201]
        : path.startsWith("/api/v1/github/") ||
            path.endsWith("/pull-request/{associationId}") ||
            (method === "GET" && path.endsWith("/github-attachments/{attachmentId}"))
          ? [303]
          : path.endsWith("/presence") && method === "POST"
            ? [204]
            : [config.successStatus ?? 200]);
    expect(statuses.filter((status) => status < 400).sort()).toEqual(success.sort());
    expect(statuses.filter((status) => status >= 400)).toEqual(expectedErrors.get(op!.operationId));
    const requiredErrors = new Set([500]);
    if (config.authenticateSession) requiredErrors.add(404);
    else if (config.auth || special) requiredErrors.add(401);
    if (config.body || special || config.maxBodyBytes !== undefined) requiredErrors.add(413);
    if (config.body || config.params || config.query || config.auth || special)
      requiredErrors.add(400);
    if (!["GET", "HEAD"].includes(method) && !config.originExempt) requiredErrors.add(403);
    if (!path.startsWith("/api/v1/github/"))
      for (const status of requiredErrors) expect(statuses).toContain(status);
    for (const [status, response] of Object.entries(op!.responses)) {
      expect(response.headers).toHaveProperty("x-request-id");
      if (Number(status) >= 400) {
        const billingProviderError =
          status === "502" &&
          ["createBillingCheckoutSession", "createBillingPortalSession"].includes(op!.operationId);
        if (!billingProviderError) expect(Object.values(ERROR_STATUS)).toContain(Number(status));
        expect(response.content?.["application/json"]?.schema).toEqual({
          $ref: billingProviderError
            ? "#/components/schemas/BillingProviderErrorResponse"
            : op!.operationId === "changePassword" && status === "400"
              ? "#/components/schemas/PasswordChangeErrorResponse"
              : "#/components/schemas/ErrorResponse",
        });
      }
    }
    const body = special?.body ?? config.body;
    if (body) {
      expect(op!.requestBody?.required).toBe(true);
      expect(op!.requestBody?.["x-max-body-bytes"]).toBe(
        special?.maxBodyBytes ?? config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
      );
      const publishedSchema = op!.requestBody!.content["application/json"]!.schema;
      expect(expand(publishedSchema)).toEqual(runtimeSchema(body, "input"));
      const name = String(publishedSchema.$ref).split("/").at(-1)!;
      const example = requestExamples[name];
      expect(example, name).toBeDefined();
      const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
        expand(publishedSchema) as Schema,
      );
      expect(body.safeParse(example).success, name).toBe(true);
      expect(validate(example), name).toBe(true);
      for (const invalid of [null, [], false, "invalid", { ...example, unexpected: true }]) {
        expect(body.safeParse(invalid).success, name).toBe(false);
        expect(validate(invalid), name).toBe(false);
      }
    } else {
      expect(op!.requestBody).toBeUndefined();
    }
    for (const status of success) {
      const published = op!.responses[status];
      const json = published?.content?.["application/json"];
      if (json && op!.operationId !== "getOpenApiDocument") {
        expect(config.response, "JSON response validator").toBeDefined();
        verifyEnvelope(expand(json.schema) as Schema, config.response!, op!.operationId);
      } else if (json) {
        // The real raw document handler is checked in api-machine-contract.test.ts.
        expect(expand(json.schema)).toEqual({ type: "object" });
      } else if (!published?.content) {
        expect([204, 303]).toContain(status);
        expect(config.response).toBeUndefined();
      } else {
        expect(config.response).toBeUndefined();
        const rawMedia = {
          exportTimesheetCsv: "text/csv",
          exportWorkspaceInvoicesCsv: "text/csv",
          exportDevelopmentCostReportCsv: "text/csv",
          exportPersonalData: "application/zip",
          exportWorkspaceData: "application/zip",
        } as Record<string, string>;
        expect(rawMedia[op!.operationId]).toBeDefined();
        expect(Object.keys(published.content)).toEqual([rawMedia[op!.operationId]]);
      }
    }
  });
});

describe("published field boundaries", () => {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });

  const names = [
    [" ", false],
    [" " + "x".repeat(200), true],
    ["\t" + "🧭".repeat(200) + "\n", true],
    ["🧭".repeat(200) + "x ", false],
    ["x".repeat(201), false],
    ["a\nb", false],
  ] as const;

  it.each([
    ["changed name", "ChangeNameInput", ChangeNameInput, "name", names],
    ["Team name", "CreateTeamWorkspaceInput", CreateTeamWorkspaceInput, "name", names],
    [
      "report title",
      "ReportInput",
      ReportInput,
      "title",
      [
        [" ", false],
        ["\u00a0\n", false],
        [" x ", true],
        ["x".repeat(200), true],
        ["x".repeat(201), false],
        ["🧭".repeat(100), true],
        ["🧭".repeat(101), false],
        ["🧭".repeat(50) + "x".repeat(100), true],
        ["🧭".repeat(50) + "x".repeat(101), false],
        ["x".repeat(200) + " ", false],
        ["\u0000x", false],
        ["\ud800x", false],
      ],
    ],
    [
      "submission ID",
      "HerdrSubmissionInput",
      HerdrSubmissionInput,
      "submissionId",
      [
        ["abcdef01-0000-4000-8000-000000000001", true],
        ["ABCDEF01-0000-4000-8000-000000000001", false],
        ["abcdef01-0000-5000-8000-000000000001", false],
      ],
    ],
  ] as const)("matches %s validation", (_, name, runtime, field, cases) => {
    const validate = ajv.compile(expand(document.components.schemas[name]) as Schema);
    for (const [value, valid] of cases) {
      const example = { ...requestExamples[name], [field]: value };
      expect(runtime.safeParse(example).success, String(value)).toBe(valid);
      expect(validate(example), String(value)).toBe(valid);
    }
  });

  it("requires a nonnegative integer for finished turns in the monitoring response", () => {
    const validate = ajv.compile(
      expand(document.components.schemas.HerdrMonitoringEnvelope) as Schema,
    );
    const checkedAt = "2026-12-27T00:00:00.000Z";
    const total = {
      agentType: "codex",
      sessions: 1,
      observations: 2,
      attentionEvents: 0,
      observedMilliseconds: { idle: 0, working: 500, blocked: 0, done: 0 },
    };
    for (const finishedTurns of [undefined, -1, 0, 1, 1.5]) {
      const activity = {
        windowStart: checkedAt,
        limited: false,
        byAgentType: [{ ...total, finishedTurns }],
        byProject: [],
      };
      const device = {
        id: "abcdef01-0000-4000-8000-000000000001",
        freshness: "offline",
        coverage: "stale",
        lastHeartbeatAt: null,
        streamId: null,
        readings: [],
        readingsTruncated: false,
        activity,
        attention: [],
        attentionTruncated: false,
        olderAlertCursor: null,
        newerAlertCursor: null,
        history: [],
        historyTruncated: false,
      };
      expect(
        validate({
          data: { checkedAt, devices: [device], associations: [], associationsTruncated: false },
        }),
        String(finishedTurns),
      ).toBe(finishedTurns === 0 || finishedTurns === 1);
    }
  });

  it("matches the device limit and lowercase device ID query constraints", () => {
    const op = document.paths["/api/v1/workspaces/{id}/herdr-monitoring"].get;
    for (const [name, cases] of [
      [
        "deviceLimit",
        [
          ["1", true],
          ["20", true],
          ["21", false],
          ["01", false],
          ["0", false],
        ],
      ],
      [
        "deviceId",
        [
          ["abcdef01-0000-4000-8000-000000000001", true],
          ["ABCDEF01-0000-4000-8000-000000000001", false],
        ],
      ],
    ] as const) {
      const parameter = op.parameters.find((parameter) => parameter.name === name)!;
      const validate = ajv.compile(parameter.schema);
      for (const [value, valid] of cases) {
        expect(HerdrMonitoringQuery.safeParse({ [name]: value }).success).toBe(valid);
        expect(validate(value)).toBe(valid);
      }
    }
  });
});

// Only saved invoice documents and their lists use the name at the time of the invoice.
const savedInvoices = new Set([
  "listInvoices",
  "getInvoice",
  "createInvoice",
  "finalizeInvoice",
  "searchWorkspaceInvoices",
]);

function checkProjectNames(schema: Schema, operation: string, path = operation) {
  const fields = (schema.properties ?? {}) as Record<string, Schema>;
  const nested = fields.name?.["x-project-name"];
  const label = fields.label?.["x-project-name"];
  const saved = savedInvoices.has(operation) && fields.projectName?.["x-project-name"] === "saved";
  if (nested || label || (fields.projectName && !saved)) {
    const expected = nested ? ["color", "icon"] : ["projectColor", "projectIcon"];
    expect(Object.keys(fields), path).toEqual(expect.arrayContaining(expected));
    // Only project groups have these values in Herdr history.
    if (label !== "group") expect(schema.required, path).toEqual(expect.arrayContaining(expected));
  }
  for (const [name, child] of Object.entries(fields))
    checkProjectNames(child, operation, path + "." + name);
  if (schema.items) checkProjectNames(schema.items as Schema, operation, path + "[]");
  for (const union of ["oneOf", "anyOf", "allOf"]) {
    for (const choice of (schema[union] ?? []) as Schema[])
      checkProjectNames(choice, operation, path);
  }
}

describe("project names in OpenAPI responses", () => {
  // Mark the shared schemas only while generating the test document.
  const names = [
    ProjectName,
    ProjectResponseName,
    HerdrTargetOptions.shape.items.element.shape.label,
  ];
  const group = HerdrHistory.shape.groups.element.shape.label;
  const saved = InvoiceItem.shape.projectName;
  function marked<T>(generate: () => T) {
    for (const name of names) z.globalRegistry.add(name, { "x-project-name": true });
    z.globalRegistry.add(saved, { "x-project-name": "saved" });
    z.globalRegistry.add(group, { "x-project-name": "group" });
    try {
      return generate();
    } finally {
      for (const name of [...names, group, saved]) z.globalRegistry.remove(name);
    }
  }

  it("includes the saved color and icon with every current project name", () => {
    const schemas = marked(
      () => buildOpenApiDocument("better-auth.session_token").components.schemas,
    );
    for (const operations of Object.values(paths)) {
      for (const operation of Object.values(operations)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          // CSV and ZIP downloads have their own file formats.
          const schema = response.content?.["application/json"]?.schema;
          if (status.startsWith("2") && schema)
            checkProjectNames(expand(schema, schemas) as Schema, operation.operationId);
        }
      }
    }
  });

  it("rejects a project without marks under a different key in an array and union", () => {
    const row = z.object({ selectedProject: z.object({ id: z.uuid(), name: ProjectName }) });
    const schema = marked(() => runtimeSchema(z.union([row.array(), z.null()]), "output"));
    expect(() => checkProjectNames(schema, "selection")).toThrow(/selectedProject/);
  });

  it("rejects an invoice-shaped row outside the saved invoice operations", () => {
    const schema = marked(() => runtimeSchema(InvoiceItem, "output"));
    expect(() => checkProjectNames(schema, "otherReport")).toThrow(/otherReport/);
  });
});

it.each(["CompletedTimerSessionEnvelope", "CompletedTimerSessionReadEnvelope"])(
  "documents the edit permission and optional interval ID in %s",
  (name) => {
    const schema = expand(document.components.schemas[name]) as {
      properties: {
        data: { required: string[]; properties: { intervals: { items: { required: string[] } } } };
      };
    };
    const detail = schema.properties.data;
    expect(detail.required).toContain("canEditDetails");
    expect(detail.properties).toMatchObject({
      canEditDetails: { type: "boolean", examples: [true, false] },
    });
    const interval = detail.properties.intervals.items;
    expect(interval.required).not.toContain("entryId");
    expect(interval).toMatchObject({
      properties: { entryId: { format: "uuid", examples: [expect.any(String)] } },
    });
  },
);
