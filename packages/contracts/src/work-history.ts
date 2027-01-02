import { DailyWork, DAILY_WORK_MAX_PROJECTS } from "./daily-work";
import { ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { GitHubBranchName, GitHubCommitSha, GitHubRepositoryName } from "./github-repositories";
import { EntryInvoice } from "./time-entries";
import { TaskId } from "./task-values";
import { EarningsTotal, TimeSummaryDate, TimeSummaryQueryDate } from "./time-summary";
import { WorkDescription, WorkTask } from "./work-details";

export const SearchWorkHistoryInput = z.strictObject({
  from: TimeSummaryQueryDate.optional(),
  to: TimeSummaryQueryDate.optional(),
  projectId: ProjectId.optional(),
  taskId: TaskId.optional(),
  q: z
    .string()
    .trim()
    .refine((value) => {
      const length = [...value].length;
      return length >= 2 && length <= 100 && !value.includes("\0");
    })
    .optional(),
  billable: z.boolean().optional(),
  missingRate: z.literal(true).optional(),
  cursor: z.base64url().min(1).max(192).optional(),
});
export type SearchWorkHistoryInput = z.infer<typeof SearchWorkHistoryInput>;

const seconds = z.int().nonnegative();
const pricing = {
  amounts: EarningsTotal.shape.amounts.optional(),
  hasMissingRate: z.boolean().optional(),
};
const WorkHistoryRow = z.object({
  kind: z.enum(["session", "entry"]),
  id: z.uuid(),
  project: z.object({
    id: ProjectId,
    name: ProjectName,
    ...ProjectDisplay.shape,
    archived: z.boolean(),
  }),
  task: WorkTask.extend({ archived: z.boolean() }).nullable(),
  description: WorkDescription,
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  workedSeconds: seconds,
  pausedSeconds: seconds,
  inRangeSeconds: seconds,
  intervalCount: z.int().positive(),
  // A session needs one invoice for all intervals. For partial or separate claims,
  // the value is null. Check each interval in the session detail.
  invoice: EntryInvoice.optional(),
  billable: z.boolean().nullable().optional(),
  ...pricing,
});
export const WorkHistory = z.object({
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  from: TimeSummaryDate,
  to: TimeSummaryDate,
  items: z.array(WorkHistoryRow).max(50),
  nextCursor: z.base64url().nullable(),
  totals: z.object({ rows: z.int().nonnegative(), inRangeSeconds: seconds, ...pricing }).optional(),
});
export type WorkHistory = z.infer<typeof WorkHistory>;

export const SearchAllWorkHistoryInput = SearchWorkHistoryInput.extend({
  workspaceId: z.uuid().optional(),
  view: z.enum(["intervals", "days"]).optional(),
}).refine(({ view, cursor }) => view !== "days" || cursor === undefined, { path: ["cursor"] });
export type SearchAllWorkHistoryInput = z.infer<typeof SearchAllWorkHistoryInput>;

const historyWorkspace = z.object({ id: z.uuid(), name: z.string() });
const savedTarget = { repositoryName: GitHubRepositoryName, more: z.int().nonnegative() };
const github = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("PR"), ...savedTarget, number: z.int().positive() }),
    z.strictObject({ kind: z.literal("ISSUE"), ...savedTarget, number: z.int().positive() }),
    z.strictObject({
      kind: z.literal("BRANCH"),
      ...savedTarget,
      repositoryName: GitHubRepositoryName.nullable(),
      name: GitHubBranchName,
    }),
    z.strictObject({ kind: z.literal("COMMIT"), ...savedTarget, sha: GitHubCommitSha }),
  ])
  .nullable();
const historyItem = WorkHistoryRow.extend({ github });
const ownWork = historyItem
  .omit({
    invoice: true,
    billable: true,
    amounts: true,
    hasMissingRate: true,
  })
  .extend({ workspace: historyWorkspace.extend({ owner: z.literal(false) }) })
  .strict();
const ownerWork = historyItem.required().extend({
  workspace: historyWorkspace.extend({ owner: z.literal(true) }),
  mixedBilling: z.boolean(),
});
const workCounts = z.object({ rows: seconds, inRangeSeconds: seconds });
export const AllWorkHistory = WorkHistory.extend({
  items: z.array(z.union([ownerWork, ownWork])).max(50),
  days: z.array(workCounts.extend({ date: TimeSummaryDate })),
  totals: workCounts.extend({
    owned: EarningsTotal.extend({
      nonBillableSeconds: seconds,
      undecidedSeconds: seconds,
      hasMissingRate: z.boolean(),
    }).optional(),
  }),
  totalsKey: z.base64url(),
});
export type AllWorkHistory = z.infer<typeof AllWorkHistory>;

export const WORK_VIEW_MAX_DAYS = 42;
const ownedRange = WorkHistory.pick({
  from: true,
  to: true,
  timeZone: true,
  timeZoneFallback: true,
}).extend({
  scope: z.literal("owned"),
});
const interval = WorkHistoryRow.pick({
  kind: true,
  id: true,
  project: true,
  task: true,
  description: true,
  startedAt: true,
  endedAt: true,
}).extend({
  date: TimeSummaryDate,
  workspace: historyWorkspace,
  seconds: z.int().positive(),
  billable: z.boolean().nullable(),
});
export const WorkIntervals = ownedRange.extend({
  view: z.literal("intervals"),
  items: z.array(interval).max(50),
  nextCursor: WorkHistory.shape.nextCursor,
});
export type WorkIntervals = z.infer<typeof WorkIntervals>;

const workDays = z.array(DailyWork.shape.totals.element).max(WORK_VIEW_MAX_DAYS);
export const WorkDays = ownedRange.extend({
  view: z.literal("days"),
  totals: workDays.min(1),
  projects: z
    .array(
      DailyWork.shape.projects.element.extend({
        workspace: historyWorkspace,
        days: workDays,
      }),
    )
    .max(DAILY_WORK_MAX_PROJECTS),
  otherProjects: workDays,
});
export type WorkDays = z.infer<typeof WorkDays>;

export const WorkHistoryResult = z.union([AllWorkHistory, WorkIntervals, WorkDays]);
export type WorkHistoryResult = z.infer<typeof WorkHistoryResult>;
