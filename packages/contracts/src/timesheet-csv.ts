import { z } from "zod";

export const TimesheetCsvQuery = z.strictObject({
  start: z.iso.date(),
  end: z.iso.date(),
});
export type TimesheetCsvQuery = z.infer<typeof TimesheetCsvQuery>;
