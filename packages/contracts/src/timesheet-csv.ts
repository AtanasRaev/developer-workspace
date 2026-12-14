import { z } from "zod";

const workDate = z.iso
  .date()
  .refine((date) => !date.startsWith("0000-"))
  .meta({ description: "UTC calendar date from 0001-01-01 through 9999-12-31." });

export const TimesheetCsvQuery = z.strictObject({
  start: workDate,
  end: workDate,
});
export type TimesheetCsvQuery = z.infer<typeof TimesheetCsvQuery>;
