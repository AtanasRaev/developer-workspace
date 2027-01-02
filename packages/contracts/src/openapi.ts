import { ConnectionStatus, GitHubActivity } from "./connection-status";
import { HerdrHistory, HerdrHistoryQuery } from "./herdr-history";
import {
  HerdrAlert,
  HerdrAlertsQuery,
  HerdrAlertSummary,
  ReadHerdrAlerts,
  HerdrAlertPreferences,
  ChangeHerdrAlertPreferences,
} from "./herdr-alerts";
import {
  CreateHerdrProfile,
  DeleteHerdrProfile,
  DeletedHerdrProfile,
  HerdrAssignmentInput,
  HerdrAssignmentResults,
  HerdrProfile,
  HerdrProfileSession,
  HerdrProfileQuery,
  HerdrSessionQuery,
  UpdateHerdrProfile,
  HerdrDeviceWithProfiles,
} from "./herdr-profiles";
import { GitHubCallback, GitHubFlow, GitHubFlowWrite, GitHubFlowResult } from "./github-flow";
import {
  CreateGitHubAttachmentInput,
  GitHubAttachmentList,
  GitHubAttachmentReceipt,
  RemovedGitHubAttachment,
  TaskGitHubAttachmentParams,
  GITHUB_ATTACHMENT_MAX_BODY_BYTES,
} from "./github-attachments";
import {
  ReportInput,
  ReportReceipt,
  ReportStatusInput,
  ReportStatusResult,
  REPORT_STATUS_MAX_BODY_BYTES,
} from "./reports";
import {
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrDeviceItem,
  HerdrEnrollmentInput,
  RenameHerdrDeviceInput,
  HerdrId,
  HerdrSubmissionInput,
} from "./herdr-values";
import {
  HerdrLinkInput,
  HerdrMonitoring,
  HerdrMonitoringQuery,
  HerdrProjectMonitoring,
  HerdrMonitoringSummary,
  HerdrTargetOptions,
  HerdrTargetQuery,
} from "./herdr-monitoring";
import {
  AdminFeedbackDetail,
  AdminFeedbackListItem,
  CreateFeedbackInput,
  FEEDBACK_SUBMIT_MAX_BYTES,
  FEEDBACK_UPDATE_MAX_BYTES,
  FeedbackItem,
  FeedbackParams,
  FeedbackUpdatedAt,
  ListAdminFeedbackQuery,
  UpdateFeedbackInput,
} from "./feedback";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "./feedback-values";
import {
  AdminUserGrants,
  AdminUserItem,
  AdminUserParams,
  CreatePlanGrantInput,
  ListAdminUsersQuery,
  ListPlanGrantsQuery,
  PlanGrantItem,
  PlanGrantParams,
} from "./plans";
import {
  FinanceHistory,
  FinanceHistoryQuery,
  ClientTotals,
  ClientTotalsQuery,
  ProjectBudgets,
  ProjectBudgetsQuery,
  UninvoicedWork,
  UninvoicedWorkQuery,
} from "./project-finance";
import { DevelopmentCostReport, DevelopmentCostReportQuery } from "./development-cost-report";
import { OnboardingPreference } from "./onboarding";
import { BillingProviderErrorResponse, BillingSession } from "./billing";
import { z } from "zod";
import {
  CompletedSessionAssociationParams,
  CompletedSessionAssociationResult,
  CompletedTimerSessionDetail,
  WrittenCompletedTimerSession,
  UpdateCompletedTimerSessionInput,
  CompletedTimerSessionItem,
  CompletedTimerSessionParams,
  RemoveCompletedSessionAssociation,
} from "./completed-timer-sessions";
import {
  ChangePasswordInput,
  PasswordChangeErrorResponse,
  PasswordChangeResult,
  RevokedSessions,
} from "./account-security";
import { ErrorCode, ErrorResponse, IssueDetail } from "./errors";
import {
  GitHubBranchPage,
  GitHubCiStatus,
  GitHubCommitPage,
  GitHubIssuePage,
  GitHubPullRequestPage,
  GitHubRepositoryResult,
  GitHubRepositoryState,
  GitHubRepositoryWrite,
} from "./github-repositories";
import {
  GITHUB_BRANCH_MAX_PAGE,
  GITHUB_CI_STATUS_MAX_COMMITS,
  GITHUB_COMMIT_MAX_PAGE,
  GITHUB_ISSUE_MAX_PAGE,
  GITHUB_PULL_REQUEST_MAX_PAGE,
} from "./github-repository-values";
import {
  CreatePullRequestLinkInput,
  CreateConnectedPullRequestLinkInput,
  CreateRepositoryLinkInput,
  ManualLinkItem,
  GitHubItemRights,
  RemoveManualLinkInput,
  RemovedManualLink,
  RepositoryLinkIdParams,
  UpdatePullRequestLinkInput,
  UpdateRepositoryLinkInput,
} from "./manual-links";
import { ClientIdParams, ClientItem, SaveClientInput } from "./clients";
import {
  CreateProjectInput,
  ListProjectsQuery,
  ProjectDetailItem,
  ProjectIdParams,
  ProjectItem,
  ProjectListItem,
  ProjectRateItem,
  SetProjectRateInput,
  UpdateProjectInput,
} from "./projects";
import {
  INVOICE_CREATE_MAX_BODY_BYTES,
  INVOICE_PATCH_MAX_BODY_BYTES,
  CreateInvoiceInput,
  DiscardInvoiceInput,
  FinalizeInvoiceInput,
  PatchInvoiceInput,
  InvoiceIdItem,
  InvoiceIdParams,
  InvoiceItem,
  InvoiceListItem,
  SearchWorkspaceInvoicesInput,
  ExportWorkspaceInvoicesInput,
  WorkspaceInvoices,
  InvoiceListQuery,
  InvoicePicker,
  InvoiceDetailItem,
  InvoicePaymentIdParams,
  InvoicePaymentItem,
  InvoicePaymentReversalItem,
  RecordInvoicePaymentInput,
  ReverseInvoicePaymentInput,
} from "./invoices";
import { SearchProjectsInput, ProjectSearch } from "./project-search";
import { SearchTasksInput, TaskSearch } from "./task-search";
import { TASK_WRITE_MAX_BODY_BYTES } from "./task-values";
import {
  CreateTaskInput,
  SetTeamTaskAssigneeInput,
  UpdateTeamTaskStatusInput,
  TaskIdParams,
  TaskItem,
  TaskListItem,
  TeamTaskAssignmentResult,
  UpdateTaskInput,
} from "./tasks";
import {
  CreateTimeEntryInput,
  TimeEntryIdParams,
  TimeEntryItem,
  WrittenTimeEntry,
  CorrectedTimeEntry,
  TimeEntryDetail,
  UpdateTimeEntryInput,
} from "./time-entries";
import {
  IssuedTerminalToken,
  TerminalStartResult,
  TerminalControlResult,
  TerminalTimerQuery,
  TerminalTimerSnapshot,
  TerminalTokenIssueInput,
  TerminalTokenList,
  TerminalTokenSummary,
  TerminalTokenWriteInput,
} from "./terminal";
import { ProjectFigures, ProjectFiguresQuery } from "./project-figures";
import { DailyWork, DailyWorkQuery } from "./daily-work";
import {
  AllWorkHistory,
  WorkHistoryResult,
  SearchAllWorkHistoryInput,
  WorkHistory,
  SearchWorkHistoryInput,
} from "./work-history";
import { TimeSummary, TimeSummaryQuery } from "./time-summary";
import { TimesheetCsvQuery } from "./timesheet-csv";
import { SetTimerDetailsInput, TeamTimerSnapshot, TimerSnapshot, UpdateTimerInput } from "./timers";
import {
  CreateTeamWorkspaceInput,
  HealthResponse,
  ListWorkspacesQuery,
  ChangeNameInput,
  ChangePreferences,
  MeResponse,
  Pagination,
  ReadyResponse,
  TeamMemberItem,
  TeamOverviewItem,
  RemoveTeamMemberInput,
  RemoveTeamMemberResult,
  LeaveTeamInput,
  TransferTeamOwnershipInput,
  TransferTeamOwnershipResult,
  AccountEmailVerificationInput,
  AccountEmailVerificationResult,
  IncomingTeamInvitation,
  OutgoingTeamInvitation,
  TeamInvitationAction,
  TeamInvitationResult,
  IssueTeamInvitation,
  WorkspaceDetail,
  WorkspaceIdParams,
  WorkspaceListItem,
  WorkspaceRole,
  WorkspaceType,
  WorkStatusSharing,
  WorkStatusSettings,
  OnlineTeamMembers,
  LastActivePreference,
  LastActiveSharing,
  PresenceActivity,
  PresencePreference,
  PresenceSharing,
  SharedWorkStatuses,
  WorkStatusPreference,
  dataEnvelope,
  listEnvelope,
} from "./v1";

type JsonSchema = Record<string, unknown>;

const COMPONENT_PREFIX = "#/components/schemas/";

/** Schemas that the document shows as named components. */
const components = {
  AdminFeedbackDetailEnvelope: dataEnvelope(AdminFeedbackDetail),
  AdminFeedbackListEnvelope: listEnvelope(AdminFeedbackListItem),
  FeedbackEnvelope: dataEnvelope(FeedbackItem),
  AdminUserListEnvelope: listEnvelope(AdminUserItem),
  AdminUserGrantsEnvelope: dataEnvelope(AdminUserGrants).extend({ pagination: Pagination }),
  PlanGrantEnvelope: dataEnvelope(PlanGrantItem),
  BillingSessionEnvelope: dataEnvelope(BillingSession),
  BillingProviderErrorResponse,
  GitHubAttachmentListEnvelope: dataEnvelope(GitHubAttachmentList).extend({
    rights: GitHubItemRights.optional(),
  }),
  GitHubAttachmentReceiptEnvelope: dataEnvelope(GitHubAttachmentReceipt),
  RemovedGitHubAttachmentEnvelope: dataEnvelope(RemovedGitHubAttachment),
  CompletedTimerSessionEnvelope: dataEnvelope(WrittenCompletedTimerSession),
  CompletedTimerSessionReadEnvelope: dataEnvelope(CompletedTimerSessionDetail),
  CompletedTimerSessionListEnvelope: listEnvelope(CompletedTimerSessionItem).extend({
    rights: GitHubItemRights.optional(),
  }),
  CompletedSessionAssociationEnvelope: dataEnvelope(CompletedSessionAssociationResult),
  ErrorCode,
  IssueDetail,
  ErrorResponse,
  Pagination,
  WorkspaceType,
  WorkspaceRole,
  WorkspaceListItem,
  WorkspaceDetail,
  MeResponse,
  HealthResponse,
  ReadyResponse,
  HealthEnvelope: dataEnvelope(HealthResponse),
  ReadyEnvelope: dataEnvelope(ReadyResponse),
  MeEnvelope: dataEnvelope(MeResponse),
  UserEnvelope: dataEnvelope(MeResponse.shape.user),
  PreferencesEnvelope: dataEnvelope(MeResponse.shape.preferences),
  WorkspaceListEnvelope: listEnvelope(WorkspaceListItem),
  WorkspaceDetailEnvelope: dataEnvelope(WorkspaceDetail),
  TeamOverviewEnvelope: listEnvelope(TeamOverviewItem),
  TeamMemberListEnvelope: listEnvelope(TeamMemberItem),
  RemoveTeamMemberEnvelope: dataEnvelope(RemoveTeamMemberResult),
  TransferTeamOwnershipEnvelope: dataEnvelope(TransferTeamOwnershipResult),
  OnlineTeamMembersEnvelope: dataEnvelope(OnlineTeamMembers),
  LastActivePreferenceEnvelope: dataEnvelope(LastActivePreference),
  LastActiveSharingEnvelope: dataEnvelope(LastActiveSharing),
  PresencePreferenceEnvelope: dataEnvelope(PresencePreference),
  PresenceSharingEnvelope: dataEnvelope(PresenceSharing),
  SharedWorkStatusesEnvelope: dataEnvelope(SharedWorkStatuses),
  WorkStatusSharingEnvelope: dataEnvelope(WorkStatusSharing),
  WorkStatusPreferenceEnvelope: dataEnvelope(WorkStatusSettings),
  IncomingTeamInvitationsEnvelope: dataEnvelope(z.array(IncomingTeamInvitation)),
  OutgoingTeamInvitationsEnvelope: dataEnvelope(z.array(OutgoingTeamInvitation)),
  PasswordChangeErrorResponse,
  PasswordChangeEnvelope: dataEnvelope(PasswordChangeResult),
  RevokedSessionsEnvelope: dataEnvelope(RevokedSessions),
  AccountEmailVerificationEnvelope: dataEnvelope(AccountEmailVerificationResult),
  OnboardingPreferenceEnvelope: dataEnvelope(OnboardingPreference),
  OnboardingPreference,
  TeamInvitationResultEnvelope: dataEnvelope(TeamInvitationResult),
  ClientEnvelope: dataEnvelope(ClientItem),
  ClientListEnvelope: dataEnvelope(ClientItem.array()).extend({
    pagination: Pagination.optional(),
  }),
  ProjectItem,
  ProjectRateItem,
  ProjectEnvelope: dataEnvelope(ProjectItem),
  ProjectDetailEnvelope: dataEnvelope(ProjectDetailItem),
  ProjectSearchEnvelope: dataEnvelope(ProjectSearch),
  ProjectListEnvelope: listEnvelope(ProjectListItem),
  ProjectRateListEnvelope: listEnvelope(ProjectRateItem),
  InvoiceEnvelope: dataEnvelope(InvoiceItem),
  InvoiceDetailEnvelope: dataEnvelope(InvoiceDetailItem),
  InvoicePaymentEnvelope: dataEnvelope(InvoicePaymentItem),
  InvoicePaymentReversalEnvelope: dataEnvelope(InvoicePaymentReversalItem),
  InvoiceIdEnvelope: dataEnvelope(InvoiceIdItem),
  WorkspaceInvoicesEnvelope: dataEnvelope(WorkspaceInvoices),
  InvoiceListEnvelope: listEnvelope(InvoiceListItem),
  InvoicePickerEnvelope: dataEnvelope(InvoicePicker),
  TaskListItem,
  TaskItem,
  TaskListEnvelope: listEnvelope(TaskListItem),
  TaskEnvelope: dataEnvelope(TaskItem),
  TeamTaskAssignmentEnvelope: dataEnvelope(TeamTaskAssignmentResult),
  GitHubFlowEnvelope: dataEnvelope(GitHubFlow),
  GitHubFlowResultEnvelope: dataEnvelope(GitHubFlowResult),
  GitHubRepositoryStateEnvelope: dataEnvelope(GitHubRepositoryState),
  GitHubRepositoryResultEnvelope: dataEnvelope(GitHubRepositoryResult),
  GitHubBranchPageEnvelope: dataEnvelope(GitHubBranchPage),
  ConnectionStatusEnvelope: dataEnvelope(ConnectionStatus),
  GitHubActivityEnvelope: dataEnvelope(GitHubActivity),
  GitHubCiStatusEnvelope: dataEnvelope(GitHubCiStatus),
  GitHubCommitPageEnvelope: dataEnvelope(GitHubCommitPage),
  GitHubIssuePageEnvelope: dataEnvelope(GitHubIssuePage),
  GitHubPullRequestPageEnvelope: dataEnvelope(GitHubPullRequestPage),
  ManualLinkItem,
  ManualLinkEnvelope: dataEnvelope(ManualLinkItem),
  TaskPullRequestListEnvelope: dataEnvelope(ManualLinkItem.array()).extend({
    rights: GitHubItemRights.optional(),
  }),
  ManualLinkListEnvelope: dataEnvelope(ManualLinkItem.array()),
  RemovedManualLinkEnvelope: dataEnvelope(RemovedManualLink),
  TimeEntryItem,
  TimeEntryEnvelope: dataEnvelope(WrittenTimeEntry),
  TimeEntryReadEnvelope: dataEnvelope(TimeEntryDetail),
  TimeEntryCorrectionEnvelope: dataEnvelope(CorrectedTimeEntry),
  TimeEntryListEnvelope: listEnvelope(TimeEntryItem),
  TimerSnapshot,
  TeamTimerEnvelope: dataEnvelope(TeamTimerSnapshot),
  TimerEnvelope: dataEnvelope(TimerSnapshot),
  TerminalTimerEnvelope: dataEnvelope(TerminalTimerSnapshot),
  TerminalStartEnvelope: dataEnvelope(TerminalStartResult),
  TerminalControlEnvelope: dataEnvelope(TerminalControlResult),
  HerdrProfileListEnvelope: listEnvelope(HerdrProfile),
  HerdrProfileEnvelope: dataEnvelope(HerdrProfile),
  DeletedHerdrProfileEnvelope: dataEnvelope(DeletedHerdrProfile),
  HerdrSessionListEnvelope: listEnvelope(HerdrProfileSession),
  HerdrAssignmentResultsEnvelope: dataEnvelope(HerdrAssignmentResults),
  HerdrDeviceListEnvelope: dataEnvelope(HerdrDeviceWithProfiles.array()),
  HerdrDeviceEnvelope: dataEnvelope(HerdrDeviceItem.omit({ name: true })),
  RenamedHerdrDeviceEnvelope: dataEnvelope(HerdrDeviceItem),
  HerdrEnrollmentEnvelope: dataEnvelope(HerdrDeviceItem.extend({ credential: HerdrCredential })),
  HerdrHistoryEnvelope: dataEnvelope(HerdrHistory),
  HerdrAlertListEnvelope: listEnvelope(HerdrAlert),
  HerdrAlertSummaryEnvelope: dataEnvelope(HerdrAlertSummary),
  ReadHerdrAlertsEnvelope: dataEnvelope(ReadHerdrAlerts),
  HerdrAlertPreferencesEnvelope: dataEnvelope(HerdrAlertPreferences),
  HerdrMonitoringEnvelope: dataEnvelope(
    z.union([HerdrMonitoringSummary, HerdrMonitoring, HerdrProjectMonitoring]),
  ),
  HerdrTargetsEnvelope: dataEnvelope(HerdrTargetOptions),
  HerdrAssociationEnvelope: dataEnvelope(z.object({ id: HerdrId })),
  ReportReceiptEnvelope: dataEnvelope(ReportReceipt),
  ReportStatusEnvelope: dataEnvelope(ReportStatusResult),
  TerminalTokenEnvelope: dataEnvelope(TerminalTokenSummary),
  TerminalTokenListEnvelope: dataEnvelope(TerminalTokenList),
  IssuedTerminalTokenEnvelope: dataEnvelope(IssuedTerminalToken),
  TimeSummary,
  WorkHistory,
  DailyWorkEnvelope: dataEnvelope(DailyWork),
  TaskSearchEnvelope: dataEnvelope(TaskSearch),
  AllWorkHistory,
  AllWorkHistoryEnvelope: dataEnvelope(WorkHistoryResult),
  WorkHistoryEnvelope: dataEnvelope(WorkHistory),
  TimeSummaryEnvelope: dataEnvelope(TimeSummary),
  UninvoicedWorkEnvelope: dataEnvelope(UninvoicedWork),
  FinanceHistoryEnvelope: dataEnvelope(FinanceHistory),
  ClientTotalsEnvelope: dataEnvelope(ClientTotals),
  ProjectFiguresEnvelope: dataEnvelope(ProjectFigures),
  ProjectBudgetsEnvelope: dataEnvelope(ProjectBudgets),
  DevelopmentCostReportEnvelope: dataEnvelope(DevelopmentCostReport),
} as const;

const writeSchemas = {
  SearchProjectsInput,
  SearchWorkspaceInvoicesInput,
  ExportWorkspaceInvoicesInput,
  SearchAllWorkHistoryInput,
  SearchWorkHistoryInput,
  SearchTasksInput,
  CreateHerdrProfile,
  UpdateHerdrProfile,
  DeleteHerdrProfile,
  HerdrAssignmentInput,
  ReportInput,
  ReportStatusInput,
  HerdrSubmissionInput,
  HerdrLinkInput,
  HerdrEnrollmentInput,
  RenameHerdrDeviceInput,
  EmptyObject: z.strictObject({}),
  CreateFeedbackInput,
  UpdateFeedbackInput,
  CreatePlanGrantInput,
  CreateInvoiceInput,
  DiscardInvoiceInput,
  RecordInvoicePaymentInput,
  ReverseInvoicePaymentInput,
  FinalizeInvoiceInput,
  PatchInvoiceInput,
  RemoveTeamMemberInput,
  LeaveTeamInput,
  TransferTeamOwnershipInput,
  WorkStatusPreference,
  LastActivePreference,
  PresencePreference,
  PresenceActivity,
  ReadHerdrAlerts,
  ChangeHerdrAlertPreferences,
  ChangeNameInput,
  ChangePasswordInput,
  ChangePreferences,
  SetOnboardingPreferenceInput: OnboardingPreference,
  AccountEmailVerificationInput,
  IssueTeamInvitation,
  TeamInvitationAction,
  GitHubRepositoryWrite,
  GitHubFlowWrite,
  CreateTeamWorkspaceInput,
  CreateProjectInput,
  SaveClientInput,
  UpdateProjectInput,
  SetProjectRateInput,
  CreateTaskInput,
  UpdateTaskInput,
  SetTeamTaskAssigneeInput,
  UpdateTeamTaskStatusInput,
  CreateRepositoryLinkInput,
  CreatePullRequestLinkInput,
  CreateConnectedPullRequestLinkInput,
  CreateGitHubAttachmentInput,
  UpdateRepositoryLinkInput,
  UpdatePullRequestLinkInput,
  RemoveManualLinkInput,
  RemoveCompletedSessionAssociation,
  CreateTimeEntryInput,
  UpdateTimeEntryInput,
  UpdateTimerInput,
  SetTimerDetailsInput,
  UpdateCompletedTimerSessionInput,
  TerminalTokenIssueInput,
  TerminalTokenWriteInput,
};

type ComponentName = keyof typeof components | keyof typeof writeSchemas;

function withoutKeys(schema: JsonSchema, keys: readonly string[]): JsonSchema {
  return Object.fromEntries(Object.entries(schema).filter(([key]) => !keys.includes(key)));
}

function buildComponentSchemas(): Record<string, JsonSchema> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(components)) {
    registry.add(schema, { id });
  }
  const result = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `${COMPONENT_PREFIX}${id}`,
    // The components describe responses. A later version can add fields, so the document does
    // not forbid unknown keys. Runtime parsing does not change.
    override: (ctx) => {
      if (ctx.jsonSchema.additionalProperties === false) {
        delete ctx.jsonSchema.additionalProperties;
      }
    },
  });
  const schemas: Record<string, JsonSchema> = {};
  for (const [id, schema] of Object.entries(result.schemas)) {
    schemas[id] = withoutKeys(schema as JsonSchema, ["$schema", "$id"]);
  }
  for (const [id, schema] of Object.entries(writeSchemas)) {
    schemas[id] = parameterSchema(schema);
  }
  return schemas;
}

function parameterSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }) as JsonSchema;
  return withoutKeys(json, ["$schema"]);
}

const ref = (name: ComponentName) => ({ $ref: `${COMPONENT_PREFIX}${name}` });

const jsonContent = (name: ComponentName) => ({
  "application/json": { schema: ref(name) },
});

/** Each response of the API handler has this header. */
const RESPONSE_HEADERS = {
  "x-request-id": {
    description: "The request ID. It is also in `error.requestId` of an error response.",
    schema: { type: "string", format: "uuid" },
  },
};

const response = (description: string, content: Record<string, unknown>) => ({
  description,
  headers: RESPONSE_HEADERS,
  content,
});

const successResponse = (description: string, name: ComponentName) =>
  response(description, jsonContent(name));

const errorResponse = (description: string) => response(description, jsonContent("ErrorResponse"));
const payloadTooLarge = errorResponse("The request body is too large.");

const INTERNAL_ERROR = {
  "500": errorResponse("Internal error. The body has no details."),
};

const AUTH_ERRORS = {
  "401": errorResponse("Authentication is missing, not valid or expired."),
  ...INTERNAL_ERROR,
};

const SESSION_COOKIE_SCHEME = "sessionCookie";

/** Operations that need a session. */
const SESSION_SECURITY = [{ [SESSION_COOKIE_SCHEME]: [] }];
const TERMINAL_BEARER_SCHEME = "terminalBearer";
const TIMER_SECURITY = [...SESSION_SECURITY, { [TERMINAL_BEARER_SCHEME]: [] }];
const TASK_READ_BEARER_SCHEME = "taskReadBearer";
const TASK_READ_SECURITY = [...SESSION_SECURITY, { [TASK_READ_BEARER_SCHEME]: [] }];

const timerResponse = (terminalEnvelope: "TerminalTimerEnvelope" | "TerminalStartEnvelope") =>
  response("The current timer state. The bearer response omits project details.", {
    "application/json": {
      schema: {
        anyOf: [
          ref("TimerEnvelope"),
          ref("TeamTimerEnvelope"),
          ref(terminalEnvelope),
          ...(terminalEnvelope === "TerminalStartEnvelope" ? [ref("TerminalControlEnvelope")] : []),
        ],
      },
    },
  });

const listQuery = ListWorkspacesQuery.shape;
const limitParameter = {
  name: "limit",
  in: "query",
  required: false,
  description: "Page size from 1 to 100. The default is 20.",
  schema: parameterSchema(listQuery.limit),
};
const cursorParameter = {
  name: "cursor",
  in: "query",
  required: false,
  description: "Opaque cursor from `pagination.nextCursor`.",
  schema: parameterSchema(listQuery.cursor),
};
const listParameters = [limitParameter, cursorParameter];

const workspaceIdParameter = {
  name: "id",
  in: "path",
  required: true,
  schema: parameterSchema(WorkspaceIdParams.shape.id),
};
const costReportParameters = [
  workspaceIdParameter,
  ...(["start", "end"] as const).map((name) => ({
    name,
    in: "query",
    required: true,
    description: `Inclusive ${name} date in UTC or the Owner's zone with dates=local. Maximum 366 days.`,
    schema: parameterSchema(DevelopmentCostReportQuery.shape[name]),
  })),
  {
    name: "dates",
    in: "query",
    required: false,
    description: "Use the Owner's local days and count only work inside the range.",
    schema: parameterSchema(DevelopmentCostReportQuery.shape.dates),
  },
  {
    name: "projectId",
    in: "query",
    required: false,
    description: "Select one project before the server checks the report limit.",
    schema: parameterSchema(DevelopmentCostReportQuery.shape.projectId),
  },
];

function financeCsvResponse(description: string) {
  return {
    ...response(description, { "text/csv": { schema: { type: "string" } } }),
    headers: {
      ...RESPONSE_HEADERS,
      "Content-Disposition": { schema: { type: "string" } },
      "Cache-Control": { schema: { type: "string", const: "no-store" } },
      "X-Time-Zone": { schema: { type: "string" } },
      "X-Time-Zone-Fallback": { schema: { type: "boolean" } },
      "X-Range-Start": { schema: { type: "string", format: "date" } },
      "X-Range-End": { schema: { type: "string", format: "date" } },
    },
  };
}

const invoiceIdParameter = {
  name: "invoiceId",
  in: "path",
  required: true,
  schema: parameterSchema(InvoiceIdParams.shape.invoiceId),
};

const invoiceAfterParameter = {
  name: "after",
  in: "query",
  required: false,
  schema: parameterSchema(InvoiceListQuery.shape.after),
};

const projectIdParameter = {
  name: "projectId",
  in: "path",
  required: true,
  schema: parameterSchema(ProjectIdParams.shape.projectId),
};
const completedSessionIdParameter = {
  name: "sessionId",
  in: "path",
  required: true,
  schema: parameterSchema(CompletedTimerSessionParams.shape.sessionId),
};

const taskIdParameter = {
  name: "taskId",
  in: "path",
  required: true,
  schema: parameterSchema(TaskIdParams.shape.taskId),
};
const linkIdParameter = {
  name: "linkId",
  in: "path",
  required: true,
  schema: parameterSchema(RepositoryLinkIdParams.shape.linkId),
};
const entryIdParameter = {
  name: "entryId",
  in: "path",
  required: true,
  schema: parameterSchema(TimeEntryIdParams.shape.entryId),
};
const originParameter = {
  name: "Origin",
  in: "header",
  required: true,
  description: "Must match the configured application origin.",
  schema: { type: "string" },
};
const billingRequestIdParameter = {
  name: "x-request-id",
  in: "header",
  required: false,
  description: "Reuse the same UUID to retry one billing session request.",
  schema: { type: "string", format: "uuid" },
};

const PROJECT_ERRORS = {
  "400": errorResponse("A parameter or request body is not valid."),
  "403": errorResponse("The operation or its request origin is not permitted."),
  "404": errorResponse("The workspace or project was not found."),
  ...AUTH_ERRORS,
};

const githubRedirect = {
  description:
    "Return to the project or the application. Untrusted failures redirect to /app?github=failed.",
  headers: {
    ...RESPONSE_HEADERS,
    "Cache-Control": { required: true, schema: { type: "string", const: "no-store" } },
    Location: { required: true, schema: { type: "string", format: "uri" } },
    "Referrer-Policy": { required: true, schema: { type: "string", const: "no-referrer" } },
  },
};
const githubListAccess =
  "Use a Personal Owner or Team Member session. The connector must still own the workspace. Each Team connection permits 20 automatic checks per UTC minute. This allows five Members to load all four lists at the same time after a check expires. Each item includes up to five linked tasks and five visible completed sessions. Only the Owner can see sessions of other Members.";
const githubLimit = errorResponse("The user or connection request limit was reached.");
const githubConflict = errorResponse("The App, project, connection or flow is unavailable.");

const dataExportResponses = {
  "200": {
    ...response("A ZIP attachment with a manifest and exported data.", {
      "application/zip": { schema: { type: "string", format: "binary" } },
    }),
    headers: {
      ...RESPONSE_HEADERS,
      "Content-Disposition": { schema: { type: "string" } },
      "Cache-Control": { schema: { type: "string", const: "no-store" } },
    },
  },
  "400": errorResponse("The request is invalid or the export exceeds a limit."),
  "401": errorResponse("A verified session is required."),
  "429": errorResponse("Too many export requests."),
  "500": errorResponse("An internal error occurred."),
};

const MACHINE_ERRORS = {
  "400": errorResponse("The request is not valid."),
  "401": errorResponse("The credential is missing or not valid."),
  "409": errorResponse("The request conflicts with saved data."),
  "413": payloadTooLarge,
  ...INTERNAL_ERROR,
};
const profileIdParameter = {
  name: "profileId",
  in: "path",
  required: true,
  schema: parameterSchema(HerdrId),
};
const HERDR_ERRORS = {
  ...PROJECT_ERRORS,
  "404": errorResponse("The Personal workspace or resource was not found."),
};
const HERDR_WRITE_ERRORS = { ...HERDR_ERRORS, "413": payloadTooLarge };
const reportSecurity = [{ reportSignature: [] }];
const herdrSecurity = [{ herdrBearer: [] }];
const queryParameters = (shape: Record<string, z.ZodType>) =>
  Object.entries(shape).map(([name, schema]) => ({
    name,
    in: "query",
    required: !schema.isOptional(),
    schema: parameterSchema(schema),
  }));
const noContent = (description: string) => ({ description, headers: RESPONSE_HEADERS });

const TASK_ERRORS = {
  ...PROJECT_ERRORS,
  "404": errorResponse("The workspace, project, or task was not found."),
};

const TIME_ENTRY_ERRORS = {
  ...PROJECT_ERRORS,
  "404": errorResponse("The workspace, project, or time entry was not found."),
};

const timeOverlapDescription =
  "An overlap has the detail code `overlap` for a completed entry or `timer_overlap` for an unfinished timer.";

const writeBody = (schema: keyof typeof writeSchemas, maxBodyBytes = 4096) => ({
  required: true,
  "x-max-body-bytes": maxBodyBytes,
  description: `UTF-8 JSON, up to ${maxBodyBytes} bytes.`,
  content: jsonContent(schema),
});

const feedbackIdParameter = {
  name: "feedbackId",
  in: "path",
  required: true,
  schema: parameterSchema(FeedbackParams.shape.feedbackId),
};
const adminUserIdParameter = {
  name: "userId",
  in: "path",
  required: true,
  schema: parameterSchema(AdminUserParams.shape.userId),
};
const adminGrantIdParameter = {
  name: "grantId",
  in: "path",
  required: true,
  schema: parameterSchema(PlanGrantParams.shape.grantId),
};
const ADMIN_ERRORS = {
  "400": errorResponse("The request is not valid."),
  "404": errorResponse("The resource is unavailable."),
  ...INTERNAL_ERROR,
};
const ADMIN_WRITE_ERRORS = {
  ...ADMIN_ERRORS,
  "403": errorResponse("The origin is not allowed."),
};

function githubAttachmentPaths(parent: "Task" | "CompletedSession") {
  const task = parent === "Task";
  const rights = task
    ? "All Team Members can read and open. Only the Owner and assigned Member can add and remove."
    : "The Owner can use all sessions. Other Team Members can use only their own sessions.";
  const suffix = task ? "tasks/{taskId}" : "completed-timer-sessions/{sessionId}";
  const path = `/api/v1/workspaces/{id}/projects/{projectId}/${suffix}/github-attachments`;
  const parameters = [
    workspaceIdParameter,
    projectIdParameter,
    task ? taskIdParameter : completedSessionIdParameter,
  ];
  const itemParameters = [
    ...parameters,
    {
      name: "attachmentId",
      in: "path",
      required: true,
      schema: parameterSchema(TaskGitHubAttachmentParams.shape.attachmentId),
    },
  ];
  const errors = {
    ...PROJECT_ERRORS,
    "404": errorResponse("The workspace, project, parent or attachment was not found."),
  };
  const verificationErrors = {
    ...errors,
    "409": errorResponse(
      "The receipt, limit, project, connection or target prevents verification.",
    ),
    "429": errorResponse("The user or Team connection reached its verification limit."),
    "503": errorResponse("GitHub throttled the request or verification was inconclusive."),
  };
  return {
    [path]: {
      get: {
        operationId: `list${parent}GitHubAttachments`,
        summary: "List up to 20 active attachments, newest first.",
        description: rights,
        security: SESSION_SECURITY,
        parameters,
        responses: {
          "200": successResponse(
            "Saved targets and initial branch tips. canOpen uses local state.",
            "GitHubAttachmentListEnvelope",
          ),
          ...errors,
        },
      },
      post: {
        operationId: `create${parent}GitHubAttachment`,
        summary: "Verify and attach an issue, branch or commit.",
        description:
          rights +
          " Use a positive issue number, an exact Git branch name of up to 1024 UTF-16 units or a full SHA of 40 lowercase hex digits. Retry with the same creation key and input.",
        security: SESSION_SECURITY,
        parameters: [...parameters, originParameter],
        requestBody: writeBody("CreateGitHubAttachmentInput", GITHUB_ATTACHMENT_MAX_BODY_BYTES),
        responses: {
          "201": successResponse(
            "The original ID and connection revision, including on retry.",
            "GitHubAttachmentReceiptEnvelope",
          ),
          "413": payloadTooLarge,
          ...verificationErrors,
        },
      },
    },
    [`${path}/{attachmentId}`]: {
      get: {
        operationId: `open${parent}GitHubAttachment`,
        summary: "Verify and open an issue, current branch tip or commit.",
        description: rights,
        security: SESSION_SECURITY,
        parameters: itemParameters,
        responses: {
          "303": {
            description: "The current verified GitHub destination.",
            headers: {
              ...RESPONSE_HEADERS,
              Location: { required: true, schema: { type: "string", format: "uri" } },
              "Referrer-Policy": {
                required: true,
                schema: { type: "string", const: "no-referrer" },
              },
            },
          },
          ...verificationErrors,
        },
      },
      delete: {
        operationId: `remove${parent}GitHubAttachment`,
        summary: "Remove the exact attachment. Send no body.",
        description: rights,
        security: SESSION_SECURITY,
        parameters: [...itemParameters, originParameter],
        responses: {
          "200": successResponse(
            "The removed ID, including on retry.",
            "RemovedGitHubAttachmentEnvelope",
          ),
          "409": errorResponse("The project is archived."),
          "413": payloadTooLarge,
          ...errors,
        },
      },
    },
  };
}

function manualLinkPaths(linkType: "RepositoryLink" | "PullRequestLink") {
  const isRepository = linkType === "RepositoryLink";
  const path = isRepository
    ? "/api/v1/workspaces/{id}/projects/{projectId}/repository-links"
    : "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links";
  const parentParameters = isRepository
    ? [workspaceIdParameter, projectIdParameter]
    : [workspaceIdParameter, projectIdParameter, taskIdParameter];
  const itemWriteParameters = [...parentParameters, linkIdParameter, originParameter];
  const errors = {
    ...PROJECT_ERRORS,
    "404": errorResponse("The workspace, project, task, or link was not found."),
  };
  const itemConflict = errorResponse("The revision is stale or the project is archived.");

  return {
    [path]: {
      get: {
        operationId: `list${linkType}s`,
        summary: "List up to 20 links, newest first.",
        description: isRepository ? "Personal Owner only." : "Team Members can read saved URLs.",
        security: SESSION_SECURITY,
        parameters: parentParameters,
        responses: {
          "200": successResponse(
            "The links.",
            isRepository ? "ManualLinkListEnvelope" : "TaskPullRequestListEnvelope",
          ),
          ...errors,
        },
      },
      post: {
        operationId: `create${linkType}`,
        summary: "Add a manual link to an active Personal project.",
        security: SESSION_SECURITY,
        parameters: [...parentParameters, originParameter],
        requestBody: writeBody(`Create${linkType}Input`),
        responses: {
          "413": payloadTooLarge,
          "201": successResponse(
            "The new link or the current link on replay.",
            "ManualLinkEnvelope",
          ),
          "409": errorResponse(
            "The URL or creation key conflicts, the limit was reached, or the project is archived.",
          ),
          ...errors,
        },
      },
    },
    [`${path}/{linkId}`]: {
      patch: {
        operationId: `update${linkType}`,
        summary: "Edit a link in an active Personal project.",
        security: SESSION_SECURITY,
        parameters: itemWriteParameters,
        requestBody: writeBody(`Update${linkType}Input`),
        responses: {
          "413": payloadTooLarge,
          "200": successResponse("The updated link.", "ManualLinkEnvelope"),
          "409": errorResponse("The URL or revision conflicts, or the project is archived."),
          ...errors,
        },
      },
      delete: {
        operationId: `remove${linkType}`,
        summary: "Remove a link from an active project.",
        description: isRepository
          ? "Personal Owner only."
          : "The Team Owner or assigned Member can remove a link.",
        security: SESSION_SECURITY,
        parameters: itemWriteParameters,
        requestBody: writeBody("RemoveManualLinkInput"),
        responses: {
          "413": payloadTooLarge,
          "200": successResponse("The removed link ID and revision.", "RemovedManualLinkEnvelope"),
          "409": itemConflict,
          ...errors,
        },
      },
    },
  };
}

/** Builds the OpenAPI 3.1 document of `/api/v1` from the shared contracts. */
export function buildOpenApiDocument(sessionCookieName: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Developer Workspace API",
      version: "v1",
      description:
        "Each path supports the operations in this document and `OPTIONS`. A path with `GET` also supports `HEAD`. Another method gives `405` with `error.code` `METHOD_NOT_ALLOWED` and the `Allow` header. A path that is not in this document gives `404` with `error.code` `NOT_FOUND`. Both responses use `ErrorResponse` and have the `x-request-id` header. Admin paths return `404 NOT_FOUND` to callers without a current platform admin session.",
    },
    paths: {
      "/api/v1/health": {
        get: {
          operationId: "getHealth",
          summary: "Liveness check. It does not use the database.",
          responses: {
            "200": successResponse("The process runs.", "HealthEnvelope"),
            ...INTERNAL_ERROR,
          },
        },
      },
      "/api/v1/ready": {
        get: {
          operationId: "getReady",
          summary: "Readiness check. It runs a bounded database query.",
          responses: {
            "200": successResponse("The database answers.", "ReadyEnvelope"),
            "503": errorResponse("A required service is not available."),
            ...INTERNAL_ERROR,
          },
        },
      },
      "/api/v1/me": {
        get: {
          operationId: "getMe",
          summary: "The signed-in user and the user preferences.",
          security: SESSION_SECURITY,
          responses: {
            "200": successResponse("The current user.", "MeEnvelope"),
            "400": errorResponse("Do not send both cookie and bearer credentials."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "changeDisplayName",
          summary: "Change the display name of the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("ChangeNameInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The current user.", "UserEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/me/preferences": {
        patch: {
          operationId: "changePreferences",
          summary: "Change the time zone, suggested currency or appearance of the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("ChangePreferences"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Saved preferences.", "PreferencesEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces": {
        get: {
          operationId: "listWorkspaces",
          summary: "The workspaces of the signed-in user.",
          security: SESSION_SECURITY,
          parameters: listParameters,
          responses: {
            "200": successResponse("One page of workspaces.", "WorkspaceListEnvelope"),
            "400": errorResponse("The query is not valid."),
            ...AUTH_ERRORS,
          },
        },
        post: {
          operationId: "createTeamWorkspace",
          summary: "Create a Team workspace owned by the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("CreateTeamWorkspaceInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The new Team workspace.", "WorkspaceDetailEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "409": errorResponse("The user has already used the creation key."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}": {
        get: {
          operationId: "getWorkspace",
          summary: "One workspace of which the signed-in user is a member.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse("The workspace.", "WorkspaceDetailEnvelope"),
            "400": errorResponse("The workspace ID is not a UUID."),
            "404": errorResponse("The workspace does not exist or the user is not a member."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "renameTeamWorkspace",
          summary: "Rename a Team workspace as its Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("ChangeNameInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The renamed Team.", "WorkspaceDetailEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed or the caller lacks the Owner role."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/team-overview": {
        get: {
          operationId: "listTeamOverview",
          summary:
            "List current Team members and the presence, last active range, status and project they share.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...listParameters],
          responses: {
            "200": successResponse("One page of the Team overview.", "TeamOverviewEnvelope"),
            "400": errorResponse("The workspace ID, query or cursor is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/members": {
        get: {
          operationId: "listTeamMembers",
          summary: "List members of a Team workspace owned by the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...listParameters],
          responses: {
            "200": successResponse("One page of Team members.", "TeamMemberListEnvelope"),
            "400": errorResponse("The workspace ID, query or cursor is not valid."),
            "403": errorResponse("The caller's membership does not have the Owner role."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
        delete: {
          operationId: "removeTeamMember",
          summary: "Remove a Member from a Team workspace owned by the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("RemoveTeamMemberInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The removed member user ID.", "RemoveTeamMemberEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The caller is not allowed to remove a Team Member."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The selected membership changed or cannot be removed."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "transferTeamOwnership",
          summary: "Transfer Team ownership to a current Member.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("TransferTeamOwnershipInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The new Team Owner.", "TransferTeamOwnershipEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The caller cannot transfer this Team."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The selected membership changed or is ineligible."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/members/self": {
        delete: {
          operationId: "leaveTeam",
          summary: "Leave a Team as a Member.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("LeaveTeamInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The departing member user ID.", "RemoveTeamMemberEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The membership changed or the caller cannot leave."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/work-status": {
        get: {
          operationId: "getWorkStatusSharing",
          summary: "Read your work status and project sharing preferences for this Team.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse(
              "Your sharing preferences and membership version.",
              "WorkStatusPreferenceEnvelope",
            ),
            "400": errorResponse("The workspace ID is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "setWorkStatusSharing",
          summary: "Change your work status and project sharing preferences for this Team.",
          description:
            "Project sharing requires work status sharing. If you omit shareWorkProject, the server keeps its value when shareWorkStatus is true. Setting shareWorkStatus to false clears both preferences.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("WorkStatusPreference"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Your Team sharing preference.", "WorkStatusSharingEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The membership version changed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/work-status/shared": {
        get: {
          operationId: "listSharedWorkStatuses",
          summary: "Read the work status of Team members who chose to share it.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse(
              "Current shared work status. The project is null unless the member also shares their project.",
              "SharedWorkStatusesEnvelope",
            ),
            "400": errorResponse("The workspace ID is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/last-active": {
        get: {
          operationId: "getTeamLastActivePreference",
          summary: "Read your last active sharing preference for this Team.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse(
              "Your sharing preference and membership version.",
              "LastActivePreferenceEnvelope",
            ),
            "400": errorResponse("The workspace ID is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "setTeamLastActivePreference",
          summary: "Change your last active sharing preference for this Team.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("LastActivePreference"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Your Team sharing preference.", "LastActiveSharingEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The membership version changed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/presence": {
        get: {
          operationId: "getTeamPresencePreference",
          summary: "Read your online presence sharing preference for this Team.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse(
              "Your sharing preference and membership version.",
              "PresencePreferenceEnvelope",
            ),
            "400": errorResponse("The workspace ID is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
        patch: {
          operationId: "setTeamPresencePreference",
          summary: "Change your online presence sharing preference for this Team.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("PresencePreference"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Your Team sharing preference.", "PresenceSharingEnvelope"),
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The membership version changed."),
            ...AUTH_ERRORS,
          },
        },
        post: {
          operationId: "recordTeamPresence",
          summary: "Record activity in this Team if you enabled sharing.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("PresenceActivity"),
          responses: {
            "413": payloadTooLarge,
            "204": { description: "Activity request accepted.", headers: RESPONSE_HEADERS },
            "400": errorResponse("The workspace ID or body is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The membership version changed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/presence/online": {
        get: {
          operationId: "listOnlineTeamMembers",
          summary: "List current Team members who share their online presence and are online.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse("Online Team members.", "OnlineTeamMembersEnvelope"),
            "400": errorResponse("The workspace ID is not valid."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/feedback": {
        post: {
          operationId: "submitFeedback",
          summary: "Submit beta feedback as the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("CreateFeedbackInput", FEEDBACK_SUBMIT_MAX_BYTES),
          responses: {
            "200": successResponse(
              "Feedback already saved for this submission ID.",
              "FeedbackEnvelope",
            ),
            "201": successResponse("Feedback saved.", "FeedbackEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "413": payloadTooLarge,
            "429": errorResponse("The account submission limit was reached."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/admin/feedback": {
        get: {
          operationId: "listAdminFeedback",
          summary: "List feedback from newest to oldest. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [
            limitParameter,
            { ...cursorParameter, schema: parameterSchema(ListAdminFeedbackQuery.shape.cursor) },
            {
              name: "status",
              in: "query",
              required: false,
              schema: parameterSchema(ListAdminFeedbackQuery.shape.status),
            },
            {
              name: "category",
              in: "query",
              required: false,
              schema: parameterSchema(ListAdminFeedbackQuery.shape.category),
            },
          ],
          responses: {
            "200": successResponse("A page of feedback.", "AdminFeedbackListEnvelope"),
            ...ADMIN_ERRORS,
          },
        },
      },
      "/api/v1/admin/feedback/{feedbackId}": {
        get: {
          operationId: "getAdminFeedback",
          summary: "Read a feedback record and its submitter. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [feedbackIdParameter],
          responses: {
            "200": successResponse("Feedback details.", "AdminFeedbackDetailEnvelope"),
            ...ADMIN_ERRORS,
          },
        },
        patch: {
          operationId: "updateAdminFeedback",
          summary: "Update the status or admin note. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [
            feedbackIdParameter,
            originParameter,
            {
              name: EXPECTED_FEEDBACK_UPDATED_AT_HEADER,
              in: "header",
              required: true,
              description: "Set this header to the record's updatedAt value for each update.",
              schema: parameterSchema(FeedbackUpdatedAt),
            },
          ],
          requestBody: writeBody("UpdateFeedbackInput", FEEDBACK_UPDATE_MAX_BYTES),
          responses: {
            "200": successResponse("The updated feedback.", "AdminFeedbackDetailEnvelope"),
            "409": errorResponse("The feedback changed after you read it."),
            "413": payloadTooLarge,
            ...ADMIN_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/admin/users": {
        get: {
          operationId: "listAdminUsers",
          summary: "List users and their current plans. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [
            ...listParameters,
            {
              name: "emailPrefix",
              in: "query",
              required: false,
              description: "Case-insensitive literal email prefix.",
              schema: parameterSchema(ListAdminUsersQuery.shape.emailPrefix),
            },
          ],
          responses: {
            "200": successResponse("A page of users.", "AdminUserListEnvelope"),
            ...ADMIN_ERRORS,
          },
        },
      },
      "/api/v1/admin/users/{userId}/grants": {
        get: {
          operationId: "listPlanGrants",
          summary: "Read a user and a page of grant history. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [
            adminUserIdParameter,
            limitParameter,
            { ...cursorParameter, schema: parameterSchema(ListPlanGrantsQuery.shape.cursor) },
          ],
          responses: {
            "200": successResponse("The user and a page of grants.", "AdminUserGrantsEnvelope"),
            ...ADMIN_ERRORS,
          },
        },
        post: {
          operationId: "createPlanGrant",
          summary: "Grant a plan now. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [adminUserIdParameter, originParameter],
          requestBody: writeBody("CreatePlanGrantInput"),
          responses: {
            "200": successResponse(
              "The saved grant or the identical active grant.",
              "PlanGrantEnvelope",
            ),
            "409": errorResponse("A different grant is active."),
            "413": payloadTooLarge,
            ...ADMIN_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/admin/users/{userId}/grants/{grantId}": {
        delete: {
          operationId: "revokePlanGrant",
          summary: "Revoke a plan grant. Requires a platform admin session.",
          security: SESSION_SECURITY,
          parameters: [adminUserIdParameter, adminGrantIdParameter, originParameter],
          responses: {
            "200": successResponse("The revoked grant.", "PlanGrantEnvelope"),
            "409": errorResponse("This grant source does not support admin revocation."),
            "413": payloadTooLarge,
            ...ADMIN_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/account/herdr-alerts": {
        get: {
          operationId: "getHerdrAlertPreferences",
          summary: "Read the Personal owner's unread count preferences.",
          security: SESSION_SECURITY,
          responses: {
            "200": successResponse("Alert preferences.", "HerdrAlertPreferencesEnvelope"),
            ...HERDR_ERRORS,
          },
        },
        patch: {
          operationId: "changeHerdrAlertPreferences",
          summary: "Select the kinds that count as unread.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("ChangeHerdrAlertPreferences"),
          responses: {
            "200": successResponse("Saved preferences.", "HerdrAlertPreferencesEnvelope"),
            ...HERDR_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/account/onboarding": {
        patch: {
          operationId: "setOnboardingPreference",
          summary: "Show or hide Get started for the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("SetOnboardingPreferenceInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Saved preference.", "OnboardingPreferenceEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/account/password": {
        post: {
          operationId: "changePassword",
          summary: "Change the password, rotate the session cookie and end other sessions.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("ChangePasswordInput"),
          responses: {
            "200": successResponse(
              "Counts of ended sessions, terminal tokens and devices. Set-Cookie replaces the session cookie.",
              "PasswordChangeEnvelope",
            ),
            "400": response(
              "Invalid request, wrong current password or unchanged password.",
              jsonContent("PasswordChangeErrorResponse"),
            ),
            "403": errorResponse("The origin is not allowed."),
            "413": payloadTooLarge,
            "429": errorResponse("Too many password change requests."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/account/sessions/revoke-others": {
        post: {
          operationId: "revokeOtherSessions",
          summary: "End all other web sessions for the current account.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          responses: {
            "200": successResponse("Count of ended sessions.", "RevokedSessionsEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "413": payloadTooLarge,
            "429": errorResponse("Too many requests to end sessions."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/account/email-verification": {
        post: {
          operationId: "verifyAccountEmail",
          summary: "Request or confirm a code for the signed-in account's current email.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("AccountEmailVerificationInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse(
              "Code sent or email verified.",
              "AccountEmailVerificationEnvelope",
            ),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "409": errorResponse("The account cannot request a code yet or the code is invalid."),
            "503": errorResponse("Email delivery is unavailable."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/account/billing/checkout": {
        post: {
          operationId: "createBillingCheckoutSession",
          summary: "Open Stripe test-mode Checkout for the signed-in account.",
          security: SESSION_SECURITY,
          parameters: [originParameter, billingRequestIdParameter],
          responses: {
            "200": successResponse("The Checkout session URL.", "BillingSessionEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "409": errorResponse(
              "The account already has the Pro plan. Detail code `already_pro`.",
            ),
            "413": payloadTooLarge,
            "429": errorResponse("The account billing request limit was reached."),
            "502": response(
              "Stripe could not complete the request.",
              jsonContent("BillingProviderErrorResponse"),
            ),
            "503": errorResponse(
              "Billing is not configured. Detail code `billing_not_configured`.",
            ),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/account/billing/portal": {
        post: {
          operationId: "createBillingPortalSession",
          summary: "Open the Stripe test-mode billing portal for the signed-in account.",
          security: SESSION_SECURITY,
          parameters: [originParameter, billingRequestIdParameter],
          responses: {
            "200": successResponse("The billing portal session URL.", "BillingSessionEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The account has no billing customer."),
            "413": payloadTooLarge,
            "429": errorResponse("The account billing request limit was reached."),
            "502": response(
              "Stripe could not complete the request.",
              jsonContent("BillingProviderErrorResponse"),
            ),
            "503": errorResponse(
              "Billing is not configured. Detail code `billing_not_configured`.",
            ),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/team-invitations": {
        get: {
          operationId: "listIncomingTeamInvitations",
          summary: "List invitations for the signed-in account and its current verified email.",
          security: SESSION_SECURITY,
          responses: {
            "200": successResponse("Pending invitations.", "IncomingTeamInvitationsEnvelope"),
            "400": errorResponse("Do not send both cookie and bearer credentials."),
            ...AUTH_ERRORS,
          },
        },
        post: {
          operationId: "acceptTeamInvitation",
          summary: "Accept a pending invitation as a Team Member.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("TeamInvitationAction"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Invitation accepted.", "TeamInvitationResultEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed."),
            "404": errorResponse("The invitation is not available."),
            "409": errorResponse("The user is already a member."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/invitations": {
        get: {
          operationId: "listOutgoingTeamInvitations",
          summary: "List pending invitations for a Team workspace owned by the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse("Pending invitations.", "OutgoingTeamInvitationsEnvelope"),
            "400": errorResponse("The workspace ID is not a UUID."),
            "403": errorResponse("The caller is not the Team Owner."),
            "404": errorResponse("The Team workspace is not available."),
            ...AUTH_ERRORS,
          },
        },
        post: {
          operationId: "issueTeamInvitation",
          summary: "Invite an existing account to a Team workspace.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("IssueTeamInvitation"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("Invitation created.", "TeamInvitationResultEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed or the caller is not the Team Owner."),
            "404": errorResponse("The Team workspace is not available."),
            "409": errorResponse("The recipient is not eligible or a pending limit was reached."),
            ...AUTH_ERRORS,
          },
        },
        delete: {
          operationId: "revokeTeamInvitation",
          summary: "Revoke a pending invitation from a Team workspace.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("TeamInvitationAction"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Invitation revoked.", "TeamInvitationResultEnvelope"),
            "400": errorResponse("The request is not valid."),
            "403": errorResponse("The origin is not allowed or the caller is not the Team Owner."),
            "404": errorResponse("The Team workspace or invitation is not available."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/clients": {
        get: {
          operationId: "listClients",
          summary: "List clients as the workspace Owner.",
          description: "Omit both limit and cursor to return all clients without pagination.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              ...limitParameter,
              description:
                "Page size from 1 to 100. With a cursor and no limit, the page size is 20.",
            },
            cursorParameter,
          ],
          responses: {
            "200": successResponse("The client directory.", "ClientListEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "createClient",
          summary: "Create a client as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("SaveClientInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The new client.", "ClientEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/clients/{clientId}": {
        patch: {
          operationId: "renameClient",
          summary: "Rename a client as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              name: "clientId",
              in: "path",
              required: true,
              schema: parameterSchema(ClientIdParams.shape.clientId),
            },
            originParameter,
          ],
          requestBody: writeBody("SaveClientInput"),
          responses: {
            "413": payloadTooLarge,
            ...PROJECT_ERRORS,
            "200": successResponse("The renamed client.", "ClientEnvelope"),
            "404": errorResponse("The workspace or client was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/search": {
        post: {
          operationId: "searchProjects",
          summary: "Search projects in one Personal or Team workspace.",
          description:
            "Use a browser session and exact Origin. Send filters in JSON only. Search project names and visible repository names with 2 to 100 characters. Only the Owner can filter by budget. Repository and completion sorts put projects without a visible name or tasks last. The first page includes the total number of matches.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("SearchProjectsInput"),
          responses: {
            "200": successResponse("Up to 50 projects.", "ProjectSearchEnvelope"),
            ...PROJECT_ERRORS,
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/projects": {
        get: {
          operationId: "listProjects",
          summary: "List projects in a workspace the signed-in user can access.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...listParameters,
            {
              name: "archived",
              in: "query",
              required: false,
              description: "Set to true to list archived projects. The default is false.",
              schema: parameterSchema(ListProjectsQuery.shape.archived),
            },
          ],
          responses: {
            "200": successResponse("One page of projects.", "ProjectListEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "createProject",
          summary: "Create a project as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("CreateProjectInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The new project.", "ProjectEnvelope"),
            "409": errorResponse("This workspace already has a project with the creation key."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}": {
        get: {
          operationId: "getProject",
          summary: "Get one project. The current workspace Owner also gets its budget.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter],
          responses: {
            "200": successResponse("The project.", "ProjectDetailEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        patch: {
          operationId: "updateProject",
          summary:
            "As the workspace Owner, edit or archive an active project or restore an archived project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("UpdateProjectInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The project.", "ProjectEnvelope"),
            "409": errorResponse(
              "The revision is stale or at its limit, the project state is incorrect, or a timer is unfinished.",
            ),
            ...PROJECT_ERRORS,
            "404": errorResponse("The workspace, project, or client was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/invoices": {
        get: {
          operationId: "listInvoices",
          summary: "List saved invoices for the project as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, invoiceAfterParameter],
          responses: {
            "200": successResponse("One page of saved invoices.", "InvoiceListEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "createInvoice",
          summary: "Save a draft and claim its source time entries.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("CreateInvoiceInput", INVOICE_CREATE_MAX_BODY_BYTES),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The saved draft.", "InvoiceEnvelope"),
            "409": errorResponse("The client changed or at least one entry is ineligible."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/invoices/eligible-entries": {
        get: {
          operationId: "listInvoiceEntries",
          summary: "List eligible time entries for the project as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, invoiceAfterParameter],
          responses: {
            "200": successResponse(
              "The project, client, and one page of entries.",
              "InvoicePickerEnvelope",
            ),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}": {
        get: {
          operationId: "getInvoice",
          summary: "Read a saved invoice as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, invoiceIdParameter],
          responses: {
            "200": successResponse(
              "The saved invoice and its payment history if finalized.",
              "InvoiceDetailEnvelope",
            ),
            ...PROJECT_ERRORS,
          },
        },
        patch: {
          operationId: "finalizeInvoice",
          summary: "Update the due date or line texts of a draft, or finalize the invoice.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            invoiceIdParameter,
            originParameter,
          ],
          requestBody: writeBody("PatchInvoiceInput", INVOICE_PATCH_MAX_BODY_BYTES),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The updated or finalized invoice.", "InvoiceEnvelope"),
            "409": errorResponse(
              "The invoice is finalized, a line is missing or the due date is in the past.",
            ),
            ...PROJECT_ERRORS,
          },
        },
        delete: {
          operationId: "discardInvoice",
          summary: "Discard a draft and release its claims.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            invoiceIdParameter,
            originParameter,
          ],
          requestBody: writeBody("DiscardInvoiceInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The ID of the discarded draft.", "InvoiceIdEnvelope"),
            "409": errorResponse("The invoice is finalized."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}/payments": {
        post: {
          operationId: "recordInvoicePayment",
          summary: "Record a manual payment on a finalized invoice.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            invoiceIdParameter,
            originParameter,
          ],
          requestBody: writeBody("RecordInvoicePaymentInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse(
              "The saved payment, including on retry.",
              "InvoicePaymentEnvelope",
            ),
            "409": errorResponse(
              "The invoice is a draft, the amount exceeds the balance, or the request ID has different values.",
            ),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}/payments/{paymentId}/reversal":
        {
          post: {
            operationId: "reverseInvoicePayment",
            summary: "Record a full reversal of a manual invoice payment.",
            security: SESSION_SECURITY,
            parameters: [
              workspaceIdParameter,
              projectIdParameter,
              invoiceIdParameter,
              {
                name: "paymentId",
                in: "path",
                required: true,
                schema: parameterSchema(InvoicePaymentIdParams.shape.paymentId),
              },
              originParameter,
            ],
            requestBody: writeBody("ReverseInvoicePaymentInput"),
            responses: {
              "413": payloadTooLarge,
              "200": successResponse(
                "The saved reversal, including on retry.",
                "InvoicePaymentReversalEnvelope",
              ),
              "409": errorResponse("The invoice is a draft."),
              ...PROJECT_ERRORS,
            },
          },
        },
      "/api/v1/workspaces/{id}/projects/{projectId}/rates": {
        get: {
          operationId: "listProjectRates",
          summary:
            "List a project's hourly-rate history for the workspace Owner, from newest to oldest.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, ...listParameters],
          responses: {
            "200": successResponse("One page of hourly rates.", "ProjectRateListEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "setProjectRate",
          summary: "Set an hourly rate for an active project as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("SetProjectRateInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The project.", "ProjectEnvelope"),
            "409": errorResponse("The revision is stale or the project is archived."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/tasks": {
        get: {
          operationId: "listTasks",
          summary: "List tasks in one project from newest to oldest.",
          security: TASK_READ_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, ...listParameters],
          responses: {
            "200": successResponse("One page of tasks.", "TaskListEnvelope"),
            ...TASK_ERRORS,
          },
        },
        post: {
          operationId: "createTask",
          summary: "Create a task in an active project as the workspace Owner or a Team Member.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("CreateTaskInput", TASK_WRITE_MAX_BODY_BYTES),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The new task. A Team task has no assignee.", "TaskEnvelope"),
            "409": errorResponse("The creation key is already in use or the project is archived."),
            ...TASK_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}": {
        get: {
          operationId: "getTask",
          summary: "Get one task in a project.",
          security: TASK_READ_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, taskIdParameter],
          responses: {
            "200": successResponse("The task.", "TaskEnvelope"),
            ...TASK_ERRORS,
          },
        },
        patch: {
          operationId: "updateTask",
          summary:
            "Edit a task in an active project as the workspace Owner. The Team Owner can also archive or restore it.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, taskIdParameter, originParameter],
          requestBody: writeBody("UpdateTaskInput", TASK_WRITE_MAX_BODY_BYTES),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The task.", "TaskEnvelope"),
            "409": errorResponse("The revision is stale or the project is archived."),
            ...TASK_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/assignee": {
        patch: {
          operationId: "setTeamTaskAssignee",
          summary: "Assign or clear a Team task as Owner, or claim or release it as Member.",
          description:
            "A Member can claim an unassigned task with their own user ID. Send null to release it. A claim by the current assignee or a release of an unassigned task returns 200 without a change. The Owner can replace any assignee.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, taskIdParameter, originParameter],
          requestBody: writeBody("SetTeamTaskAssigneeInput", 128),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The saved assignee.", "TeamTaskAssignmentEnvelope"),
            ...TASK_ERRORS,
            "403": errorResponse(
              "The role or Origin is not permitted, or a Member sent another user ID or tried to release another user's task.",
            ),
            "409": errorResponse(
              "The project or task is archived, another user holds the task a Member tried to claim, or the Owner selected a user outside the Team.",
            ),
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/status": {
        patch: {
          operationId: "updateTeamTaskStatus",
          summary: "Change the status of a task in an active Team project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, taskIdParameter, originParameter],
          requestBody: writeBody("UpdateTeamTaskStatusInput", 128),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The task.", "TaskEnvelope"),
            "409": errorResponse("The revision is stale or the project is archived."),
            ...TASK_ERRORS,
          },
        },
      },
      "/api/v1/github/callback": {
        get: {
          operationId: "finishGitHubAuthorization",
          summary:
            "Consume one authorization for the initiating session. Supply state and either code or error.",
          security: SESSION_SECURITY,
          parameters: Object.entries(GitHubCallback.shape).map(([name, schema]) => ({
            name,
            in: "query",
            required: name === "state",
            schema: parameterSchema(schema),
          })),
          responses: { "303": githubRedirect },
        },
      },
      "/api/v1/github/setup": {
        get: {
          operationId: "returnFromGitHubSetup",
          summary: "Return to the application after installation.",
          security: SESSION_SECURITY,
          responses: { "303": githubRedirect },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/flow": {
        get: {
          operationId: "getGitHubFlow",
          summary: "Read the current Owner session's repository choice.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter],
          responses: {
            "200": successResponse(
              "The current flow. Failed and partial discoveries report a reason. Retry provider errors. Reduce the installation or repository count for a limit.",
              "GitHubFlowEnvelope",
            ),
            "409": githubConflict,
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "changeGitHubFlow",
          summary:
            "Only the current Owner can start authorization or choose a repository. A Team choice requires sharing. Omit sharing for Personal projects.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("GitHubFlowWrite", 512),
          responses: {
            "200": successResponse(
              "Authorization URL or saved connection.",
              "GitHubFlowResultEnvelope",
            ),
            "413": payloadTooLarge,
            "409": githubConflict,
            "429": githubLimit,
            "503": errorResponse("GitHub verification is temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository": {
        get: {
          operationId: "getGitHubRepositoryConnection",
          summary:
            "Read the saved connection as a Personal Owner or Team Member. A change of Team Owner gives owner_changed and no URL.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter],
          responses: {
            "200": successResponse("The saved connection.", "GitHubRepositoryStateEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "changeGitHubRepositoryConnection",
          summary:
            "Only the current Owner can check or disconnect. Pilot preview and connection require a Personal workspace.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("GitHubRepositoryWrite", 512),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse(
              "The connection state and optional preview.",
              "GitHubRepositoryResultEnvelope",
            ),
            "429": githubLimit,
            "409": errorResponse("The repository or project connection cannot change."),
            "503": errorResponse("GitHub verification is temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/pull-requests": {
        get: {
          operationId: "listGitHubPullRequests",
          description: githubListAccess,
          summary: "List pull requests for the active project's verified GitHub repository.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "revision",
              in: "query",
              required: true,
              description: "The current GitHub repository connection revision.",
              schema: { type: "integer", minimum: 0, maximum: 2147483647 },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: GITHUB_PULL_REQUEST_MAX_PAGE,
                default: 1,
              },
            },
            {
              name: "state",
              in: "query",
              required: false,
              description: "Closed includes merged pull requests. Each item gives its state.",
              schema: { type: "string", enum: ["open", "closed", "all"], default: "open" },
            },
          ],
          responses: {
            "200": successResponse(
              "One page of pull requests. Each linked task includes the link revision for removal. A null review indicates unavailable results. A null decision can accompany approvals.",
              "GitHubPullRequestPageEnvelope",
            ),
            "409": errorResponse(
              "The connection, project, or GitHub permission does not permit listing.",
            ),
            "429": githubLimit,
            "503": errorResponse("GitHub pull requests are temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/branches": {
        get: {
          operationId: "listGitHubBranches",
          description: githubListAccess,
          summary: "List branches for the active project's verified GitHub repository.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "revision",
              in: "query",
              required: true,
              description: "The current GitHub repository connection revision.",
              schema: { type: "integer", minimum: 0, maximum: 2147483647 },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: GITHUB_BRANCH_MAX_PAGE,
                default: 1,
              },
            },
          ],
          responses: {
            "200": successResponse(
              "One page of branches. Unavailable details leave the names complete. A null comparison is not zero commits.",
              "GitHubBranchPageEnvelope",
            ),
            "409": errorResponse(
              "The connection, project, or GitHub permission does not permit listing.",
            ),
            "429": githubLimit,
            "503": errorResponse("GitHub branches are temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/commits": {
        get: {
          operationId: "listGitHubCommits",
          description: githubListAccess,
          summary:
            "List commits of the default or a selected branch for the active project's verified GitHub repository.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "revision",
              in: "query",
              required: true,
              description: "The current GitHub repository connection revision.",
              schema: { type: "integer", minimum: 0, maximum: 2147483647 },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: GITHUB_COMMIT_MAX_PAGE,
                default: 1,
              },
            },
            {
              name: "branch",
              in: "query",
              required: false,
              description:
                "A branch name from the branch list. The default is the default branch. A name that Git or GitHub does not permit gives 400. GitHub resolves the name. A tag with the same name can answer, also if the branch exists. A short commit ID can answer if no branch has this name. That commit can belong to a fork in the same network.",
              schema: { type: "string", minLength: 1, maxLength: 1024 },
            },
          ],
          responses: {
            "200": successResponse(
              "One page of commits. A null author indicates no linked GitHub account.",
              "GitHubCommitPageEnvelope",
            ),
            "409": errorResponse(
              "The connection, project, or GitHub permission does not permit listing, or the selected branch is unavailable.",
            ),
            "429": githubLimit,
            "503": errorResponse("GitHub commits are temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/issues": {
        get: {
          operationId: "listGitHubIssues",
          description: githubListAccess,
          summary:
            "List open and closed issues for the active project's verified GitHub repository.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "revision",
              in: "query",
              required: true,
              description: "The current GitHub repository connection revision.",
              schema: { type: "integer", minimum: 0, maximum: 2147483647 },
            },
            {
              name: "page",
              in: "query",
              required: false,
              schema: {
                type: "integer",
                minimum: 1,
                maximum: GITHUB_ISSUE_MAX_PAGE,
                default: 1,
              },
            },
          ],
          responses: {
            "200": successResponse(
              "One GitHub page with pull requests excluded. Each issue has up to ten labels and assignees with their total counts. An unavailable assignee appears only in the count.",
              "GitHubIssuePageEnvelope",
            ),
            "409": errorResponse(
              "The connection, project, or GitHub permission does not permit listing.",
            ),
            "429": githubLimit,
            "503": errorResponse("GitHub issues are temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/ci-status": {
        get: {
          operationId: "getGitHubCiStatus",
          description:
            "Use a Personal Owner or Team Member session, as for the four lists. This request has its own user limit. The result combines GitHub checks and commit statuses. It contains no names, links or logs.",
          summary: "Read the CI status of commits in the active project's verified repository.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "revision",
              in: "query",
              required: true,
              description: "The current GitHub repository connection revision.",
              schema: { type: "integer", minimum: 0, maximum: 2147483647 },
            },
            {
              name: "sha",
              in: "query",
              required: true,
              description:
                "From 1 to 20 different full commit IDs in lowercase, with commas between.",
              schema: {
                type: "string",
                pattern: `^[a-f0-9]{40}(,[a-f0-9]{40}){0,${GITHUB_CI_STATUS_MAX_COMMITS - 1}}$`,
              },
            },
          ],
          responses: {
            "200": successResponse(
              "One item for each commit in the order of the request. A null ci indicates an ID that GitHub does not know or that is not the ID of a commit. The state none indicates a commit without checks and statuses. The status unavailable has no items and indicates that the CI status is not known.",
              "GitHubCiStatusEnvelope",
            ),
            "409": errorResponse(
              "The connection, project, or GitHub permissions do not permit the request.",
            ),
            "429": githubLimit,
            "503": errorResponse("GitHub is temporarily unavailable."),
            ...PROJECT_ERRORS,
          },
        },
      },
      ...manualLinkPaths("RepositoryLink"),
      ...manualLinkPaths("PullRequestLink"),
      ...githubAttachmentPaths("Task"),
      ...githubAttachmentPaths("CompletedSession"),
      "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links/from-github":
        {
          post: {
            operationId: "createConnectedPullRequestLink",
            summary: "Verify and link an open pull request from the connected repository.",
            description: "In a Team, the Owner or assigned Member can add a link.",
            security: SESSION_SECURITY,
            parameters: [
              workspaceIdParameter,
              projectIdParameter,
              taskIdParameter,
              originParameter,
            ],
            requestBody: writeBody("CreateConnectedPullRequestLinkInput"),
            responses: {
              "413": payloadTooLarge,
              "201": successResponse(
                "The new link or the current link on replay.",
                "ManualLinkEnvelope",
              ),
              "409": errorResponse(
                "The link or connection conflicts, or the pull request is unavailable.",
              ),
              "429": githubLimit,
              "503": errorResponse("GitHub is temporarily unavailable."),
              ...TASK_ERRORS,
            },
          },
        },

      "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions": {
        get: {
          operationId: "listCompletedTimerSessions",
          description:
            "The Owner can use all sessions. Other Team Members can use only their own sessions. A hidden session or cursor gives 404.",
          summary: "List up to 20 completed timer sessions by stop time.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            ...listParameters.filter(({ name }) => name === "cursor"),
          ],
          responses: {
            "200": successResponse(
              "Completed timer sessions.",
              "CompletedTimerSessionListEnvelope",
            ),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}": {
        patch: {
          operationId: "updateCompletedTimerSession",
          description:
            "The response includes canEditDetails. Only the workspace Owner receives entryId and billing fields on each interval.",
          summary: "Change the task or description of your completed timer session.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            completedSessionIdParameter,
            originParameter,
          ],
          requestBody: writeBody("UpdateCompletedTimerSessionInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Completed timer session.", "CompletedTimerSessionEnvelope"),
            "409": errorResponse(
              "Stale revision, archived project or newly selected archived task.",
            ),
            ...PROJECT_ERRORS,
          },
        },
        get: {
          operationId: "getCompletedTimerSession",
          description:
            "Only the Owner and the current Team member who started the timer can read the session. Only the Owner receives entryId and billing fields on each interval. Check canEditDetails before you offer a change.",
          summary: "Read the work intervals and pauses of one completed timer session.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, completedSessionIdParameter],
          responses: {
            "200": successResponse("Completed timer session.", "CompletedTimerSessionReadEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}/pull-request":
        {
          post: {
            operationId: "createCompletedSessionAssociation",
            description:
              "The Owner can use all sessions. Other Team Members can use only their own sessions. A hidden session or cursor gives 404.",
            summary: "Link an open pull request to a completed timer session.",
            security: SESSION_SECURITY,
            parameters: [
              workspaceIdParameter,
              projectIdParameter,
              completedSessionIdParameter,
              originParameter,
            ],
            requestBody: writeBody("CreateConnectedPullRequestLinkInput"),
            responses: {
              "413": payloadTooLarge,
              "201": successResponse(
                "The association creation receipt.",
                "CompletedSessionAssociationEnvelope",
              ),
              "409": errorResponse(
                "The association or connection conflicts, or the pull request is unavailable.",
              ),
              "429": githubLimit,
              "503": errorResponse("GitHub is temporarily unavailable."),
              ...PROJECT_ERRORS,
              "404": errorResponse(
                "The workspace, project, or completed timer session was not found.",
              ),
            },
          },
          delete: {
            operationId: "removeCompletedSessionAssociation",
            description:
              "The Owner can use all sessions. Other Team Members can use only their own sessions. A hidden session or cursor gives 404.",
            summary: "Remove the exact saved pull request association.",
            security: SESSION_SECURITY,
            parameters: [
              workspaceIdParameter,
              projectIdParameter,
              completedSessionIdParameter,
              originParameter,
            ],
            requestBody: writeBody("RemoveCompletedSessionAssociation"),
            responses: {
              "413": payloadTooLarge,
              "200": successResponse(
                "The removed association receipt.",
                "CompletedSessionAssociationEnvelope",
              ),
              "409": errorResponse("The project is archived."),
              ...PROJECT_ERRORS,
              "404": errorResponse(
                "The workspace, project, or completed timer session was not found.",
              ),
            },
          },
        },
      "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}/pull-request/{associationId}":
        {
          get: {
            operationId: "resolveCompletedSessionPullRequest",
            description:
              "The Owner can use all sessions. Other Team Members can use only their own sessions. A hidden session or cursor gives 404.",
            summary: "Verify and open the current destination of the saved pull request.",
            security: SESSION_SECURITY,
            parameters: [
              workspaceIdParameter,
              projectIdParameter,
              completedSessionIdParameter,
              {
                name: "associationId",
                in: "path",
                required: true,
                schema: parameterSchema(CompletedSessionAssociationParams.shape.associationId),
              },
            ],
            responses: {
              "303": {
                description: "The verified GitHub pull request destination.",
                headers: {
                  ...RESPONSE_HEADERS,
                  Location: { schema: { type: "string", format: "uri" } },
                },
              },
              ...PROJECT_ERRORS,
              "404": errorResponse(
                "The workspace, project, completed timer session, or association was not found.",
              ),
              "409": errorResponse("The connection changed or GitHub did not confirm access."),
              "429": githubLimit,
              "503": errorResponse("GitHub is temporarily unavailable."),
            },
          },
        },
      "/api/v1/workspaces/{id}/projects/{projectId}/time-entries": {
        get: {
          operationId: "listTimeEntries",
          summary: "List time entries in one project, newest start first.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, ...listParameters],
          responses: {
            "200": successResponse("One page of time entries.", "TimeEntryListEnvelope"),
            ...TIME_ENTRY_ERRORS,
          },
        },
        post: {
          operationId: "createTimeEntry",
          summary: "Add a manual time entry to an active project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("CreateTimeEntryInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse("The new time entry.", "TimeEntryEnvelope"),
            "409": errorResponse(
              `The creation key is in use, the project is archived, or the interval overlaps. ${timeOverlapDescription}`,
            ),
            ...TIME_ENTRY_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/time-entries/{entryId}": {
        get: {
          operationId: "getTimeEntry",
          summary: "Get one time entry in a project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, entryIdParameter],
          responses: {
            "200": successResponse("The time entry.", "TimeEntryReadEnvelope"),
            ...TIME_ENTRY_ERRORS,
          },
        },
        patch: {
          operationId: "updateTimeEntry",
          summary: "Correct a completed time entry in an active project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, entryIdParameter, originParameter],
          requestBody: writeBody("UpdateTimeEntryInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("The corrected time entry.", "TimeEntryCorrectionEnvelope"),
            "409": errorResponse(
              `The revision is stale, the project is archived, or the interval overlaps. ${timeOverlapDescription}`,
            ),
            ...TIME_ENTRY_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/terminal-tokens": {
        get: {
          operationId: "listProjectTerminalTokens",
          summary: "List project terminal tokens without exposing their secrets.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter],
          responses: {
            "200": successResponse("Token metadata.", "TerminalTokenListEnvelope"),
            ...PROJECT_ERRORS,
          },
        },
        post: {
          operationId: "issueProjectTerminalToken",
          summary: "Issue a terminal token for an active project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, projectIdParameter, originParameter],
          requestBody: writeBody("TerminalTokenIssueInput"),
          responses: {
            "413": payloadTooLarge,
            "201": successResponse(
              "Token metadata and one-time secret.",
              "IssuedTerminalTokenEnvelope",
            ),
            "409": errorResponse("The project is archived or has 20 active tokens."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/projects/{projectId}/terminal-tokens/{tokenId}": {
        delete: {
          operationId: "revokeProjectTerminalToken",
          summary: "Revoke a project terminal token.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            projectIdParameter,
            {
              name: "tokenId",
              in: "path",
              required: true,
              schema: parameterSchema(TerminalTokenSummary.shape.id),
            },
            originParameter,
          ],
          requestBody: writeBody("TerminalTokenWriteInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Revoked token metadata.", "TerminalTokenEnvelope"),
            ...PROJECT_ERRORS,
            "404": errorResponse("The workspace, project, or token was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/timer/details": {
        put: {
          operationId: "setTimerDetails",
          summary: "Set your running or paused timer details without changing its revision.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("SetTimerDetailsInput"),
          responses: {
            "413": payloadTooLarge,
            "200": successResponse("Your current timer.", "TimerEnvelope"),
            "409": errorResponse("Stale revision, idle timer or archived project or task."),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/timer": {
        get: {
          operationId: "getProjectTimer",
          summary: "Read your current timer in this workspace.",
          security: TIMER_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              name: "projectId",
              in: "query",
              required: false,
              description: "Required for bearer requests. Must match the token's active project.",
              schema: parameterSchema(TerminalTimerQuery.shape.projectId),
            },
          ],
          responses: {
            "200": timerResponse("TerminalTimerEnvelope"),
            "409": errorResponse("The bearer token's project is archived."),
            ...PROJECT_ERRORS,
          },
        },
        patch: {
          operationId: "updateProjectTimer",
          summary: "Start, pause, resume, or stop your timer in this workspace.",
          description:
            "Bearer credentials permit start for their project and require gitContext. Control-enabled credentials also permit pause, resume, and stop with projectId. Cookie sessions omit gitContext and can send taskId and description on start. Bearer requests must omit both fields. Do not send both credentials.",
          security: TIMER_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              ...originParameter,
              required: false,
              description:
                "Required with cookie authentication. Must match the configured application origin.",
            },
            {
              name: "projectId",
              in: "query",
              required: false,
              description: "Required for bearer pause, resume, and stop requests.",
              schema: parameterSchema(TerminalTimerQuery.shape.projectId),
            },
          ],
          requestBody: writeBody("UpdateTimerInput"),
          responses: {
            "413": payloadTooLarge,
            "200": timerResponse("TerminalStartEnvelope"),
            "409": errorResponse(
              "The request conflicts with the current timer, a prior request, or saved time.",
            ),
            ...PROJECT_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/invoices/search.csv": {
        post: {
          operationId: "exportWorkspaceInvoicesCsv",
          summary: "Download the matching invoices as the workspace Owner.",
          description:
            "Use a browser session and exact Origin. Send the invoice search filters in JSON only. Omit cursor and limit. Set both local dates or neither.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("ExportWorkspaceInvoicesInput"),
          responses: {
            "200": financeCsvResponse("Up to 10,000 invoices without totals."),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid filters or more than 10,000 matching invoices."),
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/invoices/search": {
        post: {
          operationId: "searchWorkspaceInvoices",
          summary: "Search the saved invoices of a workspace as its Owner.",
          description:
            "Use a browser session and exact Origin. Send filters in JSON only. Set both local dates or neither. The first page includes all-time totals by currency for the selected client, project and currency. Other filters affect only the invoice rows.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("SearchWorkspaceInvoicesInput"),
          responses: {
            "200": successResponse(
              "Up to 50 invoices with payment balances.",
              "WorkspaceInvoicesEnvelope",
            ),
            ...PROJECT_ERRORS,
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/tasks/search": {
        post: {
          operationId: "searchTasks",
          summary: "Search tasks across projects in Personal and Team workspaces.",
          description:
            "Use a browser session and exact Origin. Send all filters in JSON. Search titles with 2 to 100 characters. A member ID requires a Team workspace ID. In Personal, me includes all tasks. The first page includes counts by status without the status filter.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("SearchTasksInput"),
          responses: {
            "200": successResponse("Up to 50 tasks and their saved links.", "TaskSearchEnvelope"),
            ...PROJECT_ERRORS,
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/work-history/search": {
        post: {
          operationId: "searchAllWorkHistory",
          summary: "Search saved work across workspaces or in one workspace.",
          description:
            "Use a browser session and exact Origin. Send filters in JSON. Select up to 366 local dates. The default is 30 dates. Omit view for the list with totals and counts by local end date. Each list item includes github with one saved session target and the count of other targets. The value is null for manual entries and sessions without a target. Set view to intervals or days for owned workspaces only. Both views accept up to 42 local dates. A selected workspace requires Owner access for these views. Only the list and intervals accept a cursor. Billing filters and financial totals apply only to owned workspaces. In other Teams, only the recorder sees the work. A stale access cursor gives work_access_changed.",
          security: SESSION_SECURITY,
          parameters: [originParameter],
          requestBody: writeBody("SearchAllWorkHistoryInput"),
          responses: {
            "200": successResponse(
              "The list by descending end time, up to 50 intervals by ascending start time, or daily totals for up to 100 projects and all remaining projects combined.",
              "AllWorkHistoryEnvelope",
            ),
            ...PROJECT_ERRORS,
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/work-history/search": {
        post: {
          operationId: "searchWorkHistory",
          summary: "Search up to 50 completed sessions and separate entries per page.",
          description:
            "This read-only search requires a browser session and exact Origin. Send all filters and the cursor in JSON. Use up to 366 local dates inclusive. The default is the last 30 days. Search task titles and descriptions with 2 to 100 characters after trimming. Only Owners can use billing filters and read billing fields. Other Team members see only their own work. The first page includes totals.",
          security: SESSION_SECURITY,
          parameters: [originParameter, workspaceIdParameter],
          requestBody: writeBody("SearchWorkHistoryInput"),
          responses: {
            "200": successResponse(
              "Work history in descending end time order.",
              "WorkHistoryEnvelope",
            ),
            ...PROJECT_ERRORS,
            "413": payloadTooLarge,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/time-summary": {
        get: {
          operationId: "getTimeSummary",
          summary: "Read a week of saved time and earnings as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              name: "date",
              in: "query",
              required: false,
              description:
                "Local ISO calendar date from 0000-12-31 through +010000-01-01. The default is today in the owner's time zone.",
              schema: parameterSchema(TimeSummaryQuery.shape.date),
            },
            {
              name: "projectCursor",
              in: "query",
              required: false,
              description: "Opaque cursor from `data.projects.nextCursor` for the same week.",
              schema: parameterSchema(TimeSummaryQuery.shape.projectCursor),
            },
            {
              name: "entryCursor",
              in: "query",
              required: false,
              description:
                "Opaque cursor from `data.selectedDay.entries.nextCursor` for the same date.",
              schema: parameterSchema(TimeSummaryQuery.shape.entryCursor),
            },
            limitParameter,
          ],
          responses: {
            "200": successResponse(
              "Complete totals with one page from each list.",
              "TimeSummaryEnvelope",
            ),
            ...PROJECT_ERRORS,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/account/export.zip": {
        get: {
          operationId: "exportPersonalData",
          summary: "Download the current account's data as a ZIP file.",
          security: SESSION_SECURITY,
          responses: dataExportResponses,
        },
      },
      "/api/v1/workspaces/{id}/export.zip": {
        get: {
          operationId: "exportWorkspaceData",
          summary: "Download workspace data as an Owner or Admin.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            ...dataExportResponses,
            "403": errorResponse("The member does not have the Owner or Admin role."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/timesheet.csv": {
        get: {
          operationId: "exportTimesheetCsv",
          summary: "Download saved time entries as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["start", "end"] as const).map((name) => ({
              name,
              in: "query",
              required: true,
              description: `Inclusive ${name} date in UTC.`,
              schema: parameterSchema(TimesheetCsvQuery.shape[name]),
            })),
          ],
          responses: {
            "200": {
              ...response("A CSV attachment with one row per saved entry.", {
                "text/csv": { schema: { type: "string" } },
              }),
              headers: {
                ...RESPONSE_HEADERS,
                "Content-Disposition": { schema: { type: "string" } },
                "Cache-Control": { schema: { type: "string", const: "no-store" } },
              },
            },
            ...PROJECT_ERRORS,
            "400": errorResponse("The date range is invalid or exceeds an export limit."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/uninvoiced-work": {
        get: {
          operationId: "getUninvoicedWork",
          summary:
            "Read billable work and drafts as the Owner. Supply both local dates or neither. Maximum 366 days.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["projectId", "clientId", "start", "end"] as const).map((name) => ({
              name,
              in: "query",
              required: false,
              schema: parameterSchema(UninvoicedWorkQuery.shape[name]),
            })),
          ],
          responses: {
            "200": successResponse("Project totals.", "UninvoicedWorkEnvelope"),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid query or too many projects."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/daily-work": {
        get: {
          operationId: "getDailyWork",
          summary:
            "Read saved work per project for up to 92 local days. Only Owners see all work and billing groups.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["from", "to", "projectId"] as const).map((name) => ({
              name,
              in: "query",
              required: name !== "projectId",
              schema: parameterSchema(DailyWorkQuery.shape[name]),
            })),
          ],
          responses: {
            "200": successResponse(
              "Daily totals, up to 100 projects and the sum for the other projects.",
              "DailyWorkEnvelope",
            ),
            ...PROJECT_ERRORS,
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/finance-history": {
        get: {
          operationId: "getFinanceHistory",
          summary:
            "Read financial history as the Owner. Up to 92 days for day or 366 days for week and month.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["from", "to", "interval", "projectId", "clientId", "currency"] as const).map(
              (name) => ({
                name,
                in: "query",
                required: ["from", "to", "interval"].includes(name),
                schema: parameterSchema(FinanceHistoryQuery.shape[name]),
              }),
            ),
          ],
          responses: {
            "200": successResponse(
              "Read financial history as the Owner. Up to 92 days for day or 366 days for week and month.",
              "FinanceHistoryEnvelope",
            ),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid query or report limit exceeded."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/client-totals": {
        get: {
          operationId: "getClientTotals",
          summary: "Read all-time totals for up to 500 clients as the Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["currency"] as const).map((name) => ({
              name,
              in: "query",
              required: false,
              schema: parameterSchema(ClientTotalsQuery.shape[name]),
            })),
          ],
          responses: {
            "200": successResponse(
              "Read all-time totals for up to 500 clients as the Owner.",
              "ClientTotalsEnvelope",
            ),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid query or report limit exceeded."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/project-figures": {
        get: {
          operationId: "getProjectFigures",
          summary:
            "Read saved seconds per project for today, this week, this month and all time as the Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            {
              name: "projectId",
              in: "query",
              required: false,
              style: "form",
              explode: true,
              description: "Repeat for up to 100 IDs. Omit to read up to 500 projects.",
              schema: parameterSchema(ProjectFiguresQuery.shape.projectId),
            },
          ],
          responses: {
            "200": successResponse(
              "Saved seconds and inclusive local dates. Null dates have no limit.",
              "ProjectFiguresEnvelope",
            ),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid query or too many projects."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/project-budgets": {
        get: {
          operationId: "getProjectBudgets",
          summary: "Read lifetime budget use as the Owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            ...(["projectId"] as const).map((name) => ({
              name,
              in: "query",
              required: false,
              schema: parameterSchema(ProjectBudgetsQuery.shape[name]),
            })),
          ],
          responses: {
            "200": successResponse("Project totals.", "ProjectBudgetsEnvelope"),
            ...PROJECT_ERRORS,
            "400": errorResponse("Invalid query or too many projects."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/development-cost-report.csv": {
        get: {
          operationId: "exportDevelopmentCostReportCsv",
          summary: "Download the cost report as the workspace Owner.",
          security: SESSION_SECURITY,
          parameters: costReportParameters,
          responses: {
            "200": financeCsvResponse("One row per project and currency for up to 500 projects."),
            ...PROJECT_ERRORS,
            "400": errorResponse("The date range is invalid or exceeds the report limit."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/workspaces/{id}/development-cost-report": {
        get: {
          operationId: "getDevelopmentCostReport",
          summary: "Read time, invoice totals, and balances as the workspace owner.",
          security: SESSION_SECURITY,
          parameters: costReportParameters,
          responses: {
            "200": successResponse("Project totals by currency.", "DevelopmentCostReportEnvelope"),
            ...PROJECT_ERRORS,
            "400": errorResponse("The date range is invalid or exceeds the report limit."),
            "404": errorResponse("The workspace was not found."),
          },
        },
      },
      "/api/v1/reports": {
        post: {
          operationId: "receiveReport",
          summary: "Accept a signed report for the configured project.",
          security: reportSecurity,
          requestBody: writeBody("ReportInput", TASK_WRITE_MAX_BODY_BYTES),
          responses: {
            "200": successResponse("The report was already accepted.", "ReportReceiptEnvelope"),
            "202": successResponse("The report was accepted.", "ReportReceiptEnvelope"),
            ...MACHINE_ERRORS,
            "404": errorResponse("Report intake or its configured project is unavailable."),
          },
        },
      },
      "/api/v1/reports/status": {
        post: {
          operationId: "syncReportStatus",
          summary: "Read the task status for a signed report.",
          security: reportSecurity,
          requestBody: writeBody("ReportStatusInput", REPORT_STATUS_MAX_BODY_BYTES),
          responses: {
            "200": successResponse("The current report status.", "ReportStatusEnvelope"),
            ...MACHINE_ERRORS,
            "403": errorResponse("The configured owner no longer has access."),
            "404": errorResponse("Status sync or the report is unavailable."),
          },
        },
      },
      "/api/v1/herdr/intake": {
        post: {
          operationId: "receiveHerdrSubmission",
          summary: "Accept a submission from an enrolled Herdr device.",
          description:
            "All readings in a submission and stream must have the same provider. The first reading sets the provider. A mixed submission gives 400. A provider change in a stream gives 409.",
          security: herdrSecurity,
          parameters: [
            {
              name: "Herdr-Baseline-Bound",
              in: "header",
              required: false,
              description:
                "Set to 1 to request minimum baseline time checks and conflict recovery. Earlier clients can omit this header.",
              schema: { type: "string", const: "1" },
            },
          ],
          requestBody: writeBody("HerdrSubmissionInput", HERDR_MAX_BODY_BYTES),
          responses: {
            "204": noContent("Submission acknowledged."),
            ...MACHINE_ERRORS,
            "409": {
              ...errorResponse(
                "The submission conflicts with saved data or the allowed time interval.",
              ),
              headers: {
                ...RESPONSE_HEADERS,
                "Herdr-Minimum-Baseline-At": {
                  description:
                    "For a new baseline with Herdr-Baseline-Bound: 1 before the accepted device time or stream bound, the minimum acceptable baseline time for this device. Other conflicts can omit this header.",
                  schema: { type: "string", format: "date-time" },
                },
              },
            },
            "429": errorResponse("The intake limit was reached."),
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-profiles": {
        get: {
          operationId: "listHerdrProfiles",
          summary: "List all matching Personal agent profiles. The default is active profiles.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...queryParameters(HerdrProfileQuery.shape)],
          responses: {
            "200": successResponse(
              "Up to 500 profiles in name and ID order. pagination.nextCursor is always null.",
              "HerdrProfileListEnvelope",
            ),
            ...HERDR_ERRORS,
          },
        },
        post: {
          operationId: "createHerdrProfile",
          summary: "Create an agent profile.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("CreateHerdrProfile"),
          responses: {
            "201": successResponse("Create an agent profile.", "HerdrProfileEnvelope"),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The profile or session conflicts with saved data."),
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-profiles/{profileId}": {
        patch: {
          operationId: "updateHerdrProfile",
          summary: "Edit, archive or restore an agent profile.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, profileIdParameter, originParameter],
          requestBody: writeBody("UpdateHerdrProfile"),
          responses: {
            "200": successResponse(
              "Edit, archive or restore an agent profile.",
              "HerdrProfileEnvelope",
            ),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The profile or session conflicts with saved data."),
          },
        },
        delete: {
          operationId: "deleteHerdrProfile",
          summary: "Delete a profile without sessions.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, profileIdParameter, originParameter],
          requestBody: writeBody("DeleteHerdrProfile"),
          responses: {
            "200": successResponse(
              "Delete a profile without sessions.",
              "DeletedHerdrProfileEnvelope",
            ),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The profile or session conflicts with saved data."),
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-profiles/{profileId}/sessions": {
        get: {
          operationId: "listHerdrProfileSessions",
          summary: "List one page of sessions for one agent profile.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            profileIdParameter,
            ...queryParameters(HerdrSessionQuery.shape),
          ],
          responses: {
            "200": successResponse(
              "Up to 20 sessions by first acceptance time, device ID and session ID in descending order. Use pagination.nextCursor for the next page.",
              "HerdrSessionListEnvelope",
            ),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-profiles/assignments": {
        post: {
          operationId: "changeHerdrAssignments",
          summary: "Assign, move or remove a profile, dismiss a suggestion or confirm suggestions.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          description:
            "For assign, send the optional profileRevision of the selected name. For dismiss, send profileId, profileRevision and previousSessionId together or omit all three. A mismatch gives HTTP 409 with stale_profile for assign or stale_suggestion for dismiss. The server saves no changes.",
          requestBody: writeBody("HerdrAssignmentInput"),
          responses: {
            "200": successResponse(
              "Assign, move or remove a profile, dismiss a suggestion or confirm suggestions.",
              "HerdrAssignmentResultsEnvelope",
            ),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The profile or session conflicts with saved data."),
          },
        },
      },
      "/api/v1/connection-status": {
        get: {
          operationId: "getConnectionStatus",
          security: SESSION_SECURITY,
          summary: "Read saved repository checks and personal device status.",
          description:
            "Omit workspaceId for all accessible workspaces. Each list has at most 50 entries. Totals exclude revoked devices and include entries beyond the list limit. GitHub grants apply for up to 24 hours unless a new check is necessary. verifiedAt gives the time of the last successful check. checkableUnknown counts unknown connections with canCheck set to true.",
          parameters: [
            {
              name: "workspaceId",
              in: "query",
              required: false,
              schema: { type: "string", format: "uuid" },
            },
          ],
          responses: {
            "200": successResponse("Saved checks and device status.", "ConnectionStatusEnvelope"),
            "400": errorResponse("Invalid query."),
            "404": errorResponse("Workspace not found."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/github-activity": {
        get: {
          operationId: "getGitHubActivity",
          security: SESSION_SECURITY,
          summary: "Read GitHub activity for the Personal workspace Owner.",
          description:
            "Use a UTC interval of up to 25 hours. The start is inclusive. The end is exclusive. Only read results include counts and events. See incomplete for omissions.",
          parameters: [
            workspaceIdParameter,
            ...["from", "to"].map((name) => ({
              name,
              in: "query",
              required: true,
              schema: { type: "string", format: "date-time", pattern: "Z$" },
            })),
          ],
          responses: {
            "200": successResponse("Activity by project.", "GitHubActivityEnvelope"),
            "429": githubLimit,
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-devices": {
        get: {
          operationId: "listHerdrDevices",
          summary: "List devices as the Personal workspace owner.",
          description:
            "Reads without Personal setup repair or session refresh. A missing workspace or membership gives 404. A member without the Owner role gets 403.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse("Device list.", "HerdrDeviceListEnvelope"),
            ...HERDR_ERRORS,
          },
        },
        post: {
          operationId: "enrollHerdrDevice",
          summary: "Enroll a device as the Personal workspace owner.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("HerdrEnrollmentInput"),
          responses: {
            "201": successResponse("Device and credential.", "HerdrEnrollmentEnvelope"),
            ...HERDR_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-devices/{deviceId}": {
        patch: {
          operationId: "renameHerdrDevice",
          summary: "Set or clear the name of an active or revoked Personal device.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            { name: "deviceId", in: "path", required: true, schema: parameterSchema(HerdrId) },
            originParameter,
          ],
          requestBody: writeBody("RenameHerdrDeviceInput"),
          responses: {
            "200": successResponse("Renamed device.", "RenamedHerdrDeviceEnvelope"),
            ...HERDR_WRITE_ERRORS,
          },
        },
        delete: {
          operationId: "revokeHerdrDevice",
          summary: "Revoke a device as the Personal workspace owner.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            { name: "deviceId", in: "path", required: true, schema: parameterSchema(HerdrId) },
            originParameter,
          ],
          requestBody: writeBody("EmptyObject"),
          responses: {
            "200": successResponse("Revoked device.", "HerdrDeviceEnvelope"),
            ...HERDR_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-history": {
        get: {
          operationId: "getHerdrHistory",
          summary: "Read Personal agent time by local day, week or month.",
          description:
            "Only the Personal owner can read history. Weeks start on Monday. Dates can go back 13 months. Detail requires a day and retained receipts. A session counts once in totals and in full for each linked project. With projectId, groups and lanes show only that project.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...queryParameters(HerdrHistoryQuery.shape)],
          responses: {
            "200": successResponse("Agent time and observation counts.", "HerdrHistoryEnvelope"),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-alerts": {
        get: {
          operationId: "listHerdrAlerts",
          summary: "List Personal agent alerts from the last 30 days.",
          description:
            "Returns up to 50 alerts in descending receipt time and ID order. Current alerts ignore the inclusive from and to bounds. Use the next cursor with the same filters.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...queryParameters(HerdrAlertsQuery.shape)],
          responses: {
            "200": successResponse("Agent alerts.", "HerdrAlertListEnvelope"),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-alerts/summary": {
        get: {
          operationId: "getHerdrAlertSummary",
          summary: "Count unread and current alerts and get the newest alert ID.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter],
          responses: {
            "200": successResponse("Alert summary.", "HerdrAlertSummaryEnvelope"),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-alerts/read": {
        put: {
          operationId: "readHerdrAlerts",
          summary: "Mark the selected alert and older alerts in the last 30 days as read.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("ReadHerdrAlerts"),
          responses: {
            "200": successResponse("Read through this ID.", "ReadHerdrAlertsEnvelope"),
            ...HERDR_WRITE_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-monitoring": {
        get: {
          operationId: "getHerdrMonitoring",
          summary: "Read Herdr monitoring as the Personal workspace owner.",
          description:
            "Use projectId alone for device status, readings with profiles and links for one project. This option excludes activity, alerts, history and suggestions. Current readings and observation history include the provider. Activity includes finishedTurns for each agent type and linked project. A finished turn is an observed change from Working to Done. Reads without Personal setup repair or session refresh. A missing workspace or membership gives 404. A member without the Owner role gets 403.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...queryParameters(HerdrMonitoringQuery.shape)],
          responses: {
            "200": successResponse(
              "Monitoring data, the device summary or the project monitor.",
              "HerdrMonitoringEnvelope",
            ),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-monitoring/targets": {
        get: {
          operationId: "listHerdrTargets",
          summary: "List targets as the Personal workspace owner.",
          description:
            "Reads without Personal setup repair or session refresh. A missing workspace or membership gives 404. A member without the Owner role gets 403.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, ...queryParameters(HerdrTargetQuery.shape)],
          responses: {
            "200": successResponse("Target options.", "HerdrTargetsEnvelope"),
            ...HERDR_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-monitoring/associations": {
        post: {
          operationId: "createHerdrAssociation",
          summary: "Link a Herdr agent to a target.",
          security: SESSION_SECURITY,
          parameters: [workspaceIdParameter, originParameter],
          requestBody: writeBody("HerdrLinkInput"),
          responses: {
            "201": successResponse("Link ID.", "HerdrAssociationEnvelope"),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The source or target is no longer eligible, or the link exists."),
          },
        },
      },
      "/api/v1/workspaces/{id}/herdr-monitoring/associations/{associationId}": {
        delete: {
          operationId: "removeHerdrAssociation",
          summary: "Remove a Herdr link.",
          security: SESSION_SECURITY,
          parameters: [
            workspaceIdParameter,
            { name: "associationId", in: "path", required: true, schema: parameterSchema(HerdrId) },
            originParameter,
          ],
          requestBody: writeBody("EmptyObject"),
          responses: {
            "200": successResponse("Removed link ID.", "HerdrAssociationEnvelope"),
            ...HERDR_WRITE_ERRORS,
            "409": errorResponse("The target is archived."),
          },
        },
      },
      "/api/v1/openapi.json": {
        get: {
          operationId: "getOpenApiDocument",
          summary: "This document.",
          responses: {
            "200": response("The OpenAPI 3.1 document.", {
              "application/json": { schema: { type: "object" } },
            }),
            ...INTERNAL_ERROR,
          },
        },
      },
    },
    components: {
      schemas: buildComponentSchemas(),
      securitySchemes: {
        reportSignature: {
          type: "apiKey",
          in: "header",
          name: "X-Report-Signature-256",
          description: "Signature for the configured report operation.",
        },
        herdrBearer: {
          type: "http",
          scheme: "bearer",
          description: "An enrolled Herdr device credential.",
        },
        [TERMINAL_BEARER_SCHEME]: {
          type: "http",
          scheme: "bearer",
          description: "A project terminal token. Only the timer endpoints accept this credential.",
        },
        [TASK_READ_BEARER_SCHEME]: {
          type: "http",
          scheme: "bearer",
          description: "A project task read token. Use it to list or get tasks in that project.",
        },
        [SESSION_COOKIE_SCHEME]: {
          type: "apiKey",
          in: "cookie",
          name: sessionCookieName,
          description: "The Better Auth session cookie from `/api/auth/sign-in/email`.",
        },
      },
    },
  };
}
