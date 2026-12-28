import { z } from "zod";
import { ClientItem } from "./clients";
import { DevelopmentCostReportQuery } from "./development-cost-report";
import { ProjectCurrency, ProjectId } from "./project-values";

const date = DevelopmentCostReportQuery.shape.start;
export const ProjectBudgetsQuery = z.strictObject({ projectId: ProjectId.optional() });
export type ProjectBudgetsQuery = z.infer<typeof ProjectBudgetsQuery>;
export const UninvoicedWorkQuery = ProjectBudgetsQuery.extend({
  clientId: z.uuid().optional(),
  start: date.optional(),
  end: date.optional(),
}).refine((q) => !!q.start === !!q.end);
export type UninvoicedWorkQuery = z.infer<typeof UninvoicedWorkQuery>;

const project = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  projectLabel: z.string(),
  duplicateName: z.boolean(),
  archived: z.boolean(),
  client: ClientItem.nullable(),
});
const count = z.int().nonnegative();
const decimal = z.string().regex(/^-?\d+(?:\.\d{1,2})?$/);
const work = z.object({ seconds: count, amount: decimal });
const blocked = z.object({ seconds: count, entries: count });
export const UninvoicedWork = z.object({
  start: date.nullable(),
  end: date.nullable(),
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  projects: z.array(
    project.extend({
      currencies: z.array(
        z.object({
          currency: ProjectCurrency,
          ready: work,
          draft: work.extend({ invoices: count }),
        }),
      ),
      blocked: z.object({ noRate: blocked, mixedCurrency: blocked }),
    }),
  ),
});
export type UninvoicedWork = z.infer<typeof UninvoicedWork>;

const money = z.object({ currency: ProjectCurrency, amount: decimal });
export const ProjectBudgets = z.object({
  projects: z.array(
    project.extend({
      budget: money,
      used: decimal,
      remaining: decimal,
      usagePercent: decimal.nullable(),
      otherCurrencies: z.array(money),
      unratedSeconds: count,
    }),
  ),
});
export type ProjectBudgets = z.infer<typeof ProjectBudgets>;
