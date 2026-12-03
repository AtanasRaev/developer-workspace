import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { TimeEntryId, TimeEntryInstant } from "./time-entry-values";
import { ListWorkspacesQuery } from "./v1";

export const MIN_TIME_SUMMARY_DATE = "0000-12-31";
export const MAX_TIME_SUMMARY_DATE = "+010000-01-01";

/** Local ISO calendar date. A time zone can shift a stored instant to year zero or 10000. */
export const TimeSummaryDate = z
  .string()
  .regex(/^(?:[0-9]{4}|\+010000)-[0-9]{2}-[0-9]{2}$/)
  .refine((value) => {
    const instant = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(instant.getTime()) && instant.toISOString().split("T")[0] === value;
  });

const lowerDate = Date.parse(MIN_TIME_SUMMARY_DATE);
const upperDate = Date.parse(MAX_TIME_SUMMARY_DATE);
export const TimeSummaryQueryDate = TimeSummaryDate.refine((value) => {
  const date = Date.parse(value);
  return date >= lowerDate && date <= upperDate;
});

export const TimeSummaryQuery = z.strictObject({
  date: TimeSummaryQueryDate.optional(),
  projectCursor: z.base64url().max(107).optional(),
  entryCursor: z.base64url().max(107).optional(),
  limit: ListWorkspacesQuery.shape.limit,
});
export type TimeSummaryQuery = z.infer<typeof TimeSummaryQuery>;

const seconds = z.int().nonnegative();
const projectFields = {
  projectId: ProjectId,
  projectName: ProjectName,
  projectArchived: z.boolean(),
};

export const TimeSummary = z.object({
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  today: TimeSummaryDate,
  selectedDate: TimeSummaryDate,
  week: z.object({
    startDate: TimeSummaryDate,
    endDate: TimeSummaryDate,
    previousDate: TimeSummaryDate.nullable(),
    nextDate: TimeSummaryDate.nullable(),
    durationSeconds: seconds,
    days: z.array(z.object({ date: TimeSummaryDate, durationSeconds: seconds })).length(7),
  }),
  selectedDay: z.object({
    durationSeconds: seconds,
    entries: z.object({
      items: z.array(
        z.object({
          ...projectFields,
          id: TimeEntryId,
          startsAt: TimeEntryInstant,
          endsAt: TimeEntryInstant,
          durationSeconds: z.int().positive(),
          contributionSeconds: z.int().positive(),
        }),
      ),
      nextCursor: z.string().nullable(),
    }),
  }),
  projects: z.object({
    items: z.array(
      z.object({ ...projectFields, weekSeconds: z.int().positive(), daySeconds: seconds }),
    ),
    nextCursor: z.string().nullable(),
  }),
});
export type TimeSummary = z.infer<typeof TimeSummary>;
