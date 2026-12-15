import { z } from "zod";

const workDate = z.iso
  .date()
  .refine((date) => !date.startsWith("0000-"))
  .meta({ description: "UTC calendar date from 0001-01-01 through 9999-12-31." });

export const SavedEntryDateRange = z.strictObject({
  start: workDate,
  end: workDate,
});
export type SavedEntryDateRange = z.infer<typeof SavedEntryDateRange>;

export const TimesheetCsvQuery = SavedEntryDateRange;
export type TimesheetCsvQuery = SavedEntryDateRange;
