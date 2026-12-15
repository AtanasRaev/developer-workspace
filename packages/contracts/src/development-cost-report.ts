import { z } from "zod";
import { ProjectCurrency } from "./project-values";
import { SavedEntryDateRange } from "./timesheet-csv";

const decimal = z.string().regex(/^-?\d+(?:\.\d{1,2})?$/);
const seconds = z.int().nonnegative();

export const DevelopmentCostReport = SavedEntryDateRange.extend({
  projects: z.array(
    z.object({
      projectId: z.uuid(),
      projectName: z.string(),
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
