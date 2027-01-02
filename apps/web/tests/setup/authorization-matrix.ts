import { buildOpenApiDocument, type ErrorCode } from "@devws/contracts";

// Each column describes the caller's relation to the requested resource. The two platform
// role columns assume that the caller has no membership of the requested workspace.
export type SessionPrincipal =
  | "unrelated"
  | "personalOwner"
  | "teamOwner"
  | "teamAdmin"
  | "teamMember"
  | "teamViewer"
  | "removedMember"
  | "platformAdmin"
  | "demotedAdmin";

type SessionOutcome =
  "allowed" | "pendingInvitation" | "assignedMember" | "selfAssignment" | 401 | 403 | 404 | 409;
type SessionOutcomes = Record<SessionPrincipal, SessionOutcome>;

const account: SessionOutcomes = {
  unrelated: "allowed",
  personalOwner: "allowed",
  teamOwner: "allowed",
  teamAdmin: "allowed",
  teamMember: "allowed",
  teamViewer: "allowed",
  removedMember: "allowed",
  platformAdmin: "allowed",
  demotedAdmin: "allowed",
};
const hidden: SessionOutcomes = {
  unrelated: 404,
  personalOwner: 404,
  teamOwner: 404,
  teamAdmin: 404,
  teamMember: 404,
  teamViewer: 404,
  removedMember: 404,
  platformAdmin: 404,
  demotedAdmin: 404,
};

export const sessionAccess = {
  public: account,
  account,
  invitation: {
    unrelated: "pendingInvitation",
    personalOwner: "pendingInvitation",
    teamOwner: "pendingInvitation",
    teamAdmin: "pendingInvitation",
    teamMember: "pendingInvitation",
    teamViewer: "pendingInvitation",
    removedMember: "pendingInvitation",
    platformAdmin: "pendingInvitation",
    demotedAdmin: "pendingInvitation",
  },
  member: {
    ...hidden,
    personalOwner: "allowed",
    teamOwner: "allowed",
    teamAdmin: "allowed",
    teamMember: "allowed",
    teamViewer: "allowed",
  },
  owner: {
    ...hidden,
    personalOwner: "allowed",
    teamOwner: "allowed",
    teamAdmin: 403,
    teamMember: 403,
    teamViewer: 403,
  },
  profileOwner: { ...hidden, personalOwner: "allowed" },
  personalOwner: {
    ...hidden,
    personalOwner: "allowed",
    teamAdmin: 403,
    teamMember: 403,
    teamViewer: 403,
  },
  teamOwner: { ...hidden, teamOwner: "allowed", teamAdmin: 403, teamMember: 403, teamViewer: 403 },
  teamMember: {
    ...hidden,
    teamOwner: "allowed",
    teamAdmin: "allowed",
    teamMember: "allowed",
    teamViewer: "allowed",
  },
  leaveTeam: {
    ...hidden,
    teamOwner: 409,
    teamAdmin: 409,
    teamMember: "allowed",
    teamViewer: 409,
  },
  taskCreator: {
    ...hidden,
    personalOwner: "allowed",
    teamOwner: "allowed",
    teamAdmin: 403,
    teamMember: "allowed",
    teamViewer: 403,
  },
  teamAssignment: {
    ...hidden,
    teamOwner: "allowed",
    teamAdmin: 403,
    teamMember: "selfAssignment",
    teamViewer: 403,
  },
  assigned: {
    ...hidden,
    teamOwner: "allowed",
    teamAdmin: 403,
    teamMember: "assignedMember",
    teamViewer: 403,
  },
  itemWriter: {
    ...hidden,
    personalOwner: "allowed",
    teamOwner: "allowed",
    teamAdmin: 403,
    teamViewer: 403,
    teamMember: "assignedMember",
  },
  // A workspace Admin membership also permits export. Platform administration alone does not.
  workspaceExport: {
    ...hidden,
    personalOwner: "allowed",
    teamOwner: "allowed",
    teamAdmin: "allowed",
    teamMember: 403,
    teamViewer: 403,
  },
  platformAdmin: { ...hidden, platformAdmin: "allowed" },
  none: {
    unrelated: 401,
    personalOwner: 401,
    teamOwner: 401,
    teamAdmin: 401,
    teamMember: 401,
    teamViewer: 401,
    removedMember: 401,
    platformAdmin: 401,
    demotedAdmin: 401,
  },
} as const satisfies Record<string, SessionOutcomes>;

type SessionAccess = keyof typeof sessionAccess;
type MachineAccess = "timer" | "timerControl" | "taskRead" | "herdr" | "report" | "reportStatus";

interface AccessRule {
  session: SessionAccess;
  machine?: MachineAccess;
  anonymous: ErrorCode | 200 | 303;
}

const session = (access: Exclude<SessionAccess, "public" | "none">): AccessRule => ({
  session: access,
  anonymous: access === "platformAdmin" ? "NOT_FOUND" : "UNAUTHENTICATED",
});
const publicAccess: AccessRule = { session: "public", anonymous: 200 };
const machineOnly = (machine: MachineAccess): AccessRule => ({
  session: "none",
  machine,
  anonymous: "UNAUTHENTICATED",
});

// External provider callbacks use their own verified credentials outside the client API.
export const externalWebhookAuthorizationMatrix = {
  stripeWebhook: {
    path: "/api/stripe/webhook",
    method: "POST",
    signatureHeader: "Stripe-Signature",
    origin: "Exempt",
    anonymous: "VALIDATION_ERROR",
    cookie: "UNAUTHENTICATED",
  },
} as const;

// One reviewed entry for each published operationId. An entry describes access to a valid
// resource, subject to the business rules for that operation (for example revision checks).
export const apiAuthorizationMatrix: Record<string, AccessRule> = {
  getHealth: publicAccess,
  getReady: publicAccess,
  getOpenApiDocument: publicAccess,
  getMe: session("account"),
  changeDisplayName: session("account"),
  changePreferences: session("account"),
  listWorkspaces: session("account"),
  createTeamWorkspace: session("account"),
  getWorkspace: session("member"),
  renameTeamWorkspace: session("teamOwner"),
  listTeamOverview: session("teamMember"),
  listTeamMembers: session("teamOwner"),
  removeTeamMember: session("teamOwner"),
  transferTeamOwnership: session("teamOwner"),
  leaveTeam: session("leaveTeam"),
  getWorkStatusSharing: session("teamMember"),
  setWorkStatusSharing: session("teamMember"),
  listSharedWorkStatuses: session("teamMember"),
  getTeamLastActivePreference: session("teamMember"),
  getTeamPresencePreference: session("teamMember"),
  setTeamLastActivePreference: session("teamMember"),
  setTeamPresencePreference: session("teamMember"),
  recordTeamPresence: session("teamMember"),
  listOnlineTeamMembers: session("teamMember"),
  submitFeedback: session("account"),
  listAdminFeedback: session("platformAdmin"),
  getAdminFeedback: session("platformAdmin"),
  updateAdminFeedback: session("platformAdmin"),
  listAdminUsers: session("platformAdmin"),
  listPlanGrants: session("platformAdmin"),
  createPlanGrant: session("platformAdmin"),
  revokePlanGrant: session("platformAdmin"),
  setOnboardingPreference: session("account"),
  changePassword: session("account"),
  revokeOtherSessions: session("account"),
  verifyAccountEmail: session("account"),
  createBillingCheckoutSession: session("account"),
  createBillingPortalSession: session("account"),
  listIncomingTeamInvitations: session("account"),
  acceptTeamInvitation: session("invitation"),
  listOutgoingTeamInvitations: session("teamOwner"),
  issueTeamInvitation: session("teamOwner"),
  revokeTeamInvitation: session("teamOwner"),
  listClients: session("owner"),
  createClient: session("owner"),
  renameClient: session("owner"),
  searchProjects: session("member"),
  listProjects: session("member"),
  createProject: session("owner"),
  getProject: session("member"),
  updateProject: session("owner"),
  searchWorkspaceInvoices: session("owner"),
  exportWorkspaceInvoicesCsv: session("owner"),
  exportDevelopmentCostReportCsv: session("owner"),
  listInvoices: session("owner"),
  createInvoice: session("owner"),
  listInvoiceEntries: session("owner"),
  getInvoice: session("owner"),
  finalizeInvoice: session("owner"),
  discardInvoice: session("owner"),
  recordInvoicePayment: session("owner"),
  reverseInvoicePayment: session("owner"),
  listProjectRates: session("owner"),
  setProjectRate: session("owner"),
  listTasks: { ...session("member"), machine: "taskRead" },
  createTask: session("taskCreator"),
  getTask: { ...session("member"), machine: "taskRead" },
  updateTask: session("owner"),
  setTeamTaskAssignee: session("teamAssignment"),
  updateTeamTaskStatus: session("assigned"),
  getGitHubFlow: session("owner"),
  changeGitHubFlow: session("owner"),
  finishGitHubAuthorization: { session: "account", anonymous: 303 },
  returnFromGitHubSetup: { session: "account", anonymous: 303 },
  getGitHubRepositoryConnection: session("member"),
  changeGitHubRepositoryConnection: session("owner"),
  listGitHubPullRequests: session("member"),
  listGitHubBranches: session("member"),
  listGitHubCommits: session("member"),
  listGitHubIssues: session("member"),
  getGitHubCiStatus: session("member"),
  listRepositoryLinks: session("personalOwner"),
  createRepositoryLink: session("personalOwner"),
  updateRepositoryLink: session("personalOwner"),
  removeRepositoryLink: session("personalOwner"),
  listPullRequestLinks: session("member"),
  createPullRequestLink: session("personalOwner"),
  updatePullRequestLink: session("personalOwner"),
  removePullRequestLink: session("itemWriter"),
  createConnectedPullRequestLink: session("itemWriter"),
  updateCompletedTimerSession: session("member"),
  setTimerDetails: session("member"),
  getCompletedTimerSession: session("member"),
  listCompletedTimerSessions: session("member"),
  listTaskGitHubAttachments: session("member"),
  createTaskGitHubAttachment: session("itemWriter"),
  openTaskGitHubAttachment: session("member"),
  removeTaskGitHubAttachment: session("itemWriter"),
  listCompletedSessionGitHubAttachments: session("member"),
  createCompletedSessionGitHubAttachment: session("member"),
  openCompletedSessionGitHubAttachment: session("member"),
  removeCompletedSessionGitHubAttachment: session("member"),
  createCompletedSessionAssociation: session("member"),
  removeCompletedSessionAssociation: session("member"),
  resolveCompletedSessionPullRequest: session("member"),
  listTimeEntries: session("owner"),
  createTimeEntry: session("owner"),
  getTimeEntry: session("owner"),
  updateTimeEntry: session("owner"),
  listProjectTerminalTokens: session("personalOwner"),
  issueProjectTerminalToken: session("personalOwner"),
  revokeProjectTerminalToken: session("personalOwner"),
  getProjectTimer: { ...session("member"), machine: "timer" },
  updateProjectTimer: { ...session("member"), machine: "timerControl" },
  searchTasks: session("account"),
  searchAllWorkHistory: session("account"),
  searchWorkHistory: session("member"),
  getDailyWork: session("member"),
  getTimeSummary: session("owner"),
  exportPersonalData: session("account"),
  exportWorkspaceData: session("workspaceExport"),
  exportTimesheetCsv: session("owner"),
  getUninvoicedWork: session("owner"),
  getFinanceHistory: session("owner"),
  getClientTotals: session("owner"),
  getProjectFigures: session("owner"),
  getProjectBudgets: session("owner"),
  getDevelopmentCostReport: session("owner"),
  receiveReport: machineOnly("report"),
  syncReportStatus: machineOnly("reportStatus"),
  receiveHerdrSubmission: machineOnly("herdr"),
  listHerdrProfiles: session("profileOwner"),
  createHerdrProfile: session("profileOwner"),
  updateHerdrProfile: session("profileOwner"),
  deleteHerdrProfile: session("profileOwner"),
  listHerdrProfileSessions: session("profileOwner"),
  changeHerdrAssignments: session("profileOwner"),
  getGitHubActivity: session("personalOwner"),
  getConnectionStatus: session("account"),
  listHerdrDevices: session("personalOwner"),
  enrollHerdrDevice: session("personalOwner"),
  renameHerdrDevice: session("personalOwner"),
  revokeHerdrDevice: session("personalOwner"),
  listHerdrAlerts: session("personalOwner"),
  getHerdrHistory: session("personalOwner"),
  readHerdrAlerts: session("personalOwner"),
  getHerdrAlertSummary: session("personalOwner"),
  getHerdrAlertPreferences: session("account"),
  changeHerdrAlertPreferences: session("account"),
  getHerdrMonitoring: session("personalOwner"),
  listHerdrTargets: session("personalOwner"),
  createHerdrAssociation: session("personalOwner"),
  removeHerdrAssociation: session("personalOwner"),
};

// Tokens have a purpose and a project binding. A device has its own workspace binding.
// A valid credential of another type does not grant access. A report replay with the same
// content is an authorized retry. Content conflicts and stale requests have their own rules.
type MachinePrincipal =
  | "timerReadStart"
  | "timerControl"
  | "taskRead"
  | "revokedToken"
  | "activeDevice"
  | "revokedDevice"
  | "otherWorkspaceDevice"
  | "signedReport"
  | "badSignature"
  | "reportReplay";
type MachineOutcome = "allowed" | "startOnly" | "boundWorkspaceOnly" | "exactRetryOnly" | 401;
type MachineOutcomes = Record<MachinePrincipal, MachineOutcome>;
const rejectedMachine: MachineOutcomes = {
  timerReadStart: 401,
  timerControl: 401,
  taskRead: 401,
  revokedToken: 401,
  activeDevice: 401,
  revokedDevice: 401,
  otherWorkspaceDevice: 401,
  signedReport: 401,
  badSignature: 401,
  reportReplay: 401,
};

export const machineAccess = {
  timer: {
    scheme: "terminalBearer",
    outcomes: { ...rejectedMachine, timerReadStart: "allowed", timerControl: "allowed" },
  },
  timerControl: {
    scheme: "terminalBearer",
    outcomes: { ...rejectedMachine, timerReadStart: "startOnly", timerControl: "allowed" },
  },
  taskRead: {
    scheme: "taskReadBearer",
    outcomes: { ...rejectedMachine, taskRead: "allowed" },
  },
  herdr: {
    scheme: "herdrBearer",
    outcomes: {
      ...rejectedMachine,
      activeDevice: "boundWorkspaceOnly",
      otherWorkspaceDevice: "boundWorkspaceOnly",
    },
  },
  report: {
    scheme: "reportSignature",
    outcomes: { ...rejectedMachine, signedReport: "allowed", reportReplay: "exactRetryOnly" },
  },
  reportStatus: {
    scheme: "reportSignature",
    outcomes: { ...rejectedMachine, signedReport: "allowed", reportReplay: "exactRetryOnly" },
  },
} as const satisfies Record<MachineAccess, { scheme: string; outcomes: MachineOutcomes }>;

// The session columns describe requests with a valid workspace, resource and operation input.
// A missing workspace membership and a hidden admin resource have different error codes.
export function sessionDenialCode(
  operation: Pick<ReturnType<typeof publishedOperations>[number], "operationId" | "path">,
  principal: SessionPrincipal | "anonymous",
): ErrorCode | undefined {
  const rule = apiAuthorizationMatrix[operation.operationId];
  if (!rule) throw new Error("Missing operation access rule");
  if (principal === "anonymous")
    return typeof rule.anonymous === "number" ? undefined : rule.anonymous;
  switch (sessionAccess[rule.session][principal]) {
    case "allowed":
    case "assignedMember":
    case "selfAssignment":
    case "pendingInvitation":
      return undefined;
    case 401:
      return "UNAUTHENTICATED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return operation.path.includes("/workspaces/{id}") ? "WORKSPACE_NOT_FOUND" : "NOT_FOUND";
    case 409:
      return "CONFLICT";
    default:
      throw new Error("Missing session outcome");
  }
}

interface PublishedOperation {
  operationId: string;
  security?: Record<string, unknown>[];
  responses: Record<string, unknown>;
}

export function publishedOperations() {
  const document = buildOpenApiDocument("better-auth.session_token");
  const paths = document.paths as Record<string, Record<string, PublishedOperation>>;
  return Object.entries(paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([method, operation]) => ({
      path,
      method: method.toUpperCase(),
      ...operation,
    })),
  );
}
