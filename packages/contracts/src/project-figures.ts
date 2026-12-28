import { z } from "zod";
import { MAX_DEVELOPMENT_COST_REPORT_PROJECTS } from "./development-cost-report";
import { ProjectId } from "./project-values";
import { TimeSummaryDate } from "./time-summary";

export const ProjectFiguresQuery = z.strictObject({
  projectId: z.array(ProjectId).min(1).max(100).optional(),
});
export type ProjectFiguresQuery = z.infer<typeof ProjectFiguresQuery>;

const range = z.object({ from: TimeSummaryDate, to: TimeSummaryDate });
const seconds = z.int().nonnegative();

export const ProjectFigures = z.object({
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  ranges: z.object({
    today: range,
    week: range,
    month: range,
    allTime: z.object({ from: z.null(), to: z.null() }),
  }),
  projects: z
    .array(
      z.object({
        projectId: ProjectId,
        trackedSeconds: z.object({
          today: seconds,
          week: seconds,
          month: seconds,
          allTime: seconds,
        }),
      }),
    )
    .max(MAX_DEVELOPMENT_COST_REPORT_PROJECTS),
});
export type ProjectFigures = z.infer<typeof ProjectFigures>;
