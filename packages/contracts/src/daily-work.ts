import { ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { TimeSummaryDate, TimeSummaryQueryDate } from "./time-summary";

export const DAILY_WORK_MAX_DAYS = 92;
export const DAILY_WORK_MAX_PROJECTS = 100;

export const DailyWorkQuery = z.strictObject({
  from: TimeSummaryQueryDate,
  to: TimeSummaryQueryDate,
  projectId: ProjectId.optional(),
});
export type DailyWorkQuery = z.infer<typeof DailyWorkQuery>;

const seconds = z.int().nonnegative();
const day = z.object({
  date: TimeSummaryDate,
  seconds,
  billableSeconds: seconds.optional(),
  nonBillableSeconds: seconds.optional(),
  undecidedSeconds: seconds.optional(),
});
const days = z.array(day).max(DAILY_WORK_MAX_DAYS);

export const DailyWork = z.object({
  from: TimeSummaryDate,
  to: TimeSummaryDate,
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  totals: days.min(1),
  projects: z
    .array(
      z.object({
        id: ProjectId,
        name: ProjectName,
        ...ProjectDisplay.shape,
        archived: z.boolean(),
        days,
      }),
    )
    .max(DAILY_WORK_MAX_PROJECTS),
  otherProjects: days,
});
export type DailyWork = z.infer<typeof DailyWork>;
