import { expect } from "vitest";

// Export format v1. Keep this list independent of the database selections and schemas.
const personal = {
  profile: "id name email emailVerified image createdAt updatedAt",
  preferences:
    "userId timezone currency appearance notifyAttention notifyErrors notifyFinished onboardingHidden createdAt updatedAt",
  sessions: "id createdAt updatedAt expiresAt ipAddress userAgent",
  memberships:
    "workspaceId userId role createdAt updatedAt shareWorkStatus shareWorkProject shareOnlinePresence shareLastActive workspace",
  timeEntries:
    "id workspaceId projectId startsAt endsAt billable timerUserId createdAt updatedAt taskId description",
  personalTimers: "workspaceId projectId revision runningSince lastTransitionAt taskId description",
  personalTimerSegments: "workspaceId projectId startsAt endsAt",
  teamTimers:
    "workspaceId userId projectId revision runningSince lastTransitionAt taskId description",
  teamTimerSegments: "workspaceId userId projectId startsAt endsAt",
  completedTimerSessions: "id workspaceId projectId stoppedAt taskId description",
  assignedTasks:
    "id workspaceId projectId title description type priority status archivedAt createdAt updatedAt",
  cliTokens: "id workspaceId projectId purpose control createdAt expiresAt revokedAt",
  feedback: "id userId category message pagePath appVersion status createdAt updatedAt",
  herdrHistoryDays: "workspaceId deviceId deviceName date timeZone startAt endAt complete savedAt",
  herdrHistorySessions:
    "workspaceId deviceId deviceName date timeZone startAt endAt agentSessionId streamId agentType part firstAt lastAt workingMs waitingMs idleMs doneMs noDataMs observations finishedTurns attentionEvents profileName projects",
  herdrAlerts:
    "id workspaceId deviceId agentSessionId legacyStreamId agentType provider kind receiptId position observedAt receivedAt resolvedAt readAt",
  herdrDevices: "id name workspaceId userId createdAt revokedAt freshAt",
};

const workspace = {
  workspace: "id name slug type ownerId createdAt updatedAt",
  projects: "id workspaceId name color icon clientId archivedAt createdAt updatedAt",
  clients: "id workspaceId name updatedAt",
  rates: "id workspaceId projectId revision amount currency effectiveAt",
  tasks:
    "id workspaceId projectId title description type priority status archivedAt createdAt updatedAt completedAssignees",
  taskAssignments: "workspaceId projectId taskId userId",
  timeEntries:
    "id workspaceId projectId startsAt endsAt billable timerUserId createdAt updatedAt taskId description",
  timeEntryPriceSegments: "workspaceId entryId startsAt endsAt rateAmount currency rateRevision",
  invoices:
    "id workspaceId projectId clientId projectName clientName currency total number finalizedAt createdAt dueDate",
  invoiceLines:
    "workspaceId sourceEntryId invoiceId sourceRevision startsAt endsAt durationSeconds amount rateBreakdown text",
  payments: "id workspaceId invoiceId amount paymentDate recordedAt",
  paymentReversals: "id workspaceId invoiceId paymentId recordedAt",
  members: "workspaceId userId role user",
  githubRepositories: "workspaceId projectId revision repositoryId name url verifiedAt accessLost",
  repositoryLinks: "id workspaceId projectId url label createdAt updatedAt removedAt",
  taskPullRequestLinks: "id workspaceId projectId taskId url label createdAt updatedAt removedAt",
  completedTimerSessions: "id workspaceId projectId stoppedAt taskId description",
  completedTimerSessionPullRequests:
    "id workspaceId projectId sessionId repositoryId repositoryName number connectionRevision removedAt",
  herdrAssociations:
    "id workspaceId userId deviceId streamId agentSessionId agentType projectId taskId workSessionId",
  budgets: "id workspaceId budgetAmount budgetCurrency",
};

const nested = {
  herdrHistorySessions: { projects: "id name archived" },
  memberships: { workspace: "name type" },
  tasks: { completedAssignees: "userId name" },
  invoiceLines: { rateBreakdown: "hourlyRate billableSeconds amount" },
  members: { user: "name" },
} satisfies Record<string, Record<string, string>>;

const csv = {
  "timeEntries.csv": "Project,Work date (UTC),Duration (seconds),Billable",
  "invoices.csv":
    "Invoice ID,Number,Project,Client,Currency,Total,Created at (UTC),Finalized at (UTC),Due date",
};

export function expectExportFields(
  scope: "personal" | "workspace",
  archives: Record<string, string>[],
) {
  const keys = scope === "personal" ? personal : workspace;
  const csvFiles =
    scope === "personal"
      ? (["timeEntries.csv"] as const)
      : (["timeEntries.csv", "invoices.csv"] as const);
  for (const files of archives) {
    const entities = Object.keys(keys);
    if (scope === "workspace" && JSON.parse(files["workspace.json"]!)[0].type === "PERSONAL") {
      entities.push("githubAttachments", "herdrProfiles", "herdrProfileCounts");
    }
    expect(Object.keys(files).sort()).toEqual(
      ["manifest.json", ...csvFiles, ...entities.map((entity) => `${entity}.json`)].sort(),
    );
    const manifest = JSON.parse(files["manifest.json"]!);
    expect(Object.keys(manifest).sort()).toEqual([
      "appVersion",
      "counts",
      "exportedAt",
      "schemaVersion",
      "scope",
    ]);
    expect(Object.keys(manifest.counts).sort()).toEqual([...entities].sort());
    for (const file of csvFiles) {
      expect(files[file]!.split("\r\n")[0]).toBe(csv[file]);
    }
  }
  for (const [entity, fields] of Object.entries(keys)) {
    const rows = archives.flatMap(
      (files) => JSON.parse(files[`${entity}.json`]!) as Record<string, unknown>[],
    );
    expect(rows.length, entity).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row).sort(), entity).toEqual(fields.split(" ").sort());
    }
    const children: Record<string, string> | undefined = nested[entity as keyof typeof nested];
    for (const [field, childFields] of Object.entries(children ?? {})) {
      const objects = rows.flatMap((row) => row[field] ?? []);
      expect(objects.length, `${entity}.${field}`).toBeGreaterThan(0);
      for (const object of objects) {
        expect(Object.keys(object).sort(), `${entity}.${field}`).toEqual(
          childFields.split(" ").sort(),
        );
      }
    }
  }
}
