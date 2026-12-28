import { ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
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
