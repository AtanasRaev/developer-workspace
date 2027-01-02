import { ProjectResponseName, FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectCurrency, ProjectId } from "./project-values";
import { SavedEntryDateRange } from "./timesheet-csv";

export const MAX_DEVELOPMENT_COST_REPORT_PROJECTS = 500;

const decimal = z.string().regex(/^-?\d+(?:\.\d{1,2})?$/);
const seconds = z.int().nonnegative();

const reportDate = SavedEntryDateRange.shape.start.meta({
  description: "Calendar date from 0001-01-01 through 9999-12-31 in UTC or the Owner's local time.",
});
const reportRange = z.strictObject({ start: reportDate, end: reportDate });

export const DevelopmentCostReportQuery = reportRange.extend({
  dates: z.literal("local").optional(),
  projectId: ProjectId.optional(),
});
export type DevelopmentCostReportQuery = z.infer<typeof DevelopmentCostReportQuery>;

export const DevelopmentCostReport = reportRange.extend({
  timeZone: z.string().optional(),
  timeZoneFallback: z.boolean().optional(),
  projects: z.array(
    z.object({
      projectId: z.uuid(),
      ...FlatProjectDisplay.shape,
      projectName: ProjectResponseName,
      projectLabel: z.string(),
      duplicateName: z.boolean(),
      archived: z.boolean(),
      trackedSeconds: seconds,
      unratedBillableSeconds: seconds,
      currencies: z.array(
        z.object({
          currency: ProjectCurrency,
          pricedBillableSeconds: seconds,
          billableAmount: decimal,
          finalizedInvoiceTotal: decimal,
          netPaid: decimal,
          outstanding: decimal,
          budget: z.object({ amount: decimal, usagePercent: decimal }).nullable(),
        }),
      ),
    }),
  ),
});
export type DevelopmentCostReport = z.infer<typeof DevelopmentCostReport>;
