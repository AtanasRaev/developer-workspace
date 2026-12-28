import { FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectCurrency, ProjectId, ProjectName } from "./project-values";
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
  ...FlatProjectDisplay.shape,
  projectName: ProjectName,
  projectArchived: z.boolean(),
};

export const EarningsTotal = z.object({
  billableSeconds: seconds,
  noRateSeconds: seconds,
  amounts: z.array(
    z.object({
      currency: ProjectCurrency,
      amount: z.string().regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]{2})?$/),
    }),
  ),
});
export type EarningsTotal = z.infer<typeof EarningsTotal>;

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
    earnings: EarningsTotal,
    days: z.array(z.object({ date: TimeSummaryDate, durationSeconds: seconds })).length(7),
  }),
  selectedDay: z.object({
    durationSeconds: seconds,
    earnings: EarningsTotal,
    entries: z.object({
      items: z.array(
        z.object({
          ...projectFields,
          id: TimeEntryId,
          startsAt: TimeEntryInstant,
          endsAt: TimeEntryInstant,
          durationSeconds: z.int().positive(),
          contributionSeconds: z.int().positive(),
          billable: z.boolean().nullable(),
          hasMissingRate: z.boolean(),
        }),
      ),
      nextCursor: z.string().nullable(),
    }),
  }),
  projects: z.object({
    items: z.array(
      z.object({
        ...projectFields,
        weekSeconds: z.int().positive(),
        daySeconds: seconds,
        weekEarnings: EarningsTotal,
        dayEarnings: EarningsTotal,
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
});
export type TimeSummary = z.infer<typeof TimeSummary>;
