import { ProjectResponseName, ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { GitHubRepositoryName } from "./github-repositories";
import { ClientId } from "./client-values";
import {
  projectCurrencyMinorUnitDigits,
  ProjectCurrency,
  ProjectId,
  ProjectName,
  ProjectRateAmount,
  ProjectRevision,
  SUPPORTED_PROJECT_CURRENCIES,
} from "./project-values";
import { TaskStatus } from "./task-values";
import { ListWorkspacesQuery } from "./v1";

export {
  ProjectCurrency,
  ProjectName,
  ProjectRateAmount,
  SUPPORTED_PROJECT_CURRENCIES,
} from "./project-values";

const persistedRateAmount = z.string().regex(/^(?:0|[1-9][0-9]{0,14})\.[0-9]{4}$/);

export const ProjectIdParams = z.object({ id: z.uuid(), projectId: ProjectId });

export const ListProjectsQuery = ListWorkspacesQuery.extend({
  archived: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuery>;

export const ListProjectRatesQuery = ListWorkspacesQuery;
export type ListProjectRatesQuery = z.infer<typeof ListProjectRatesQuery>;

export const ProjectItem = z.object({
  id: ProjectId,
  name: ProjectResponseName,
  ...ProjectDisplay.shape,
  archivedAt: z.iso.datetime().nullable(),
  revision: ProjectRevision,
});
export type ProjectItem = z.infer<typeof ProjectItem>;

const wholeUnitCurrencies = SUPPORTED_PROJECT_CURRENCIES.filter(
  (currency) => projectCurrencyMinorUnitDigits(currency) === 0,
);
const twoDecimalCurrencies = SUPPORTED_PROJECT_CURRENCIES.filter(
  (currency) => projectCurrencyMinorUnitDigits(currency) === 2,
);

const ProjectBudget = z
  .union([
    z.strictObject({
      amount: z.string().regex(/^[1-9][0-9]{0,14}$/),
      currency: z.enum(wholeUnitCurrencies),
    }),
    z.strictObject({
      amount: z.string().regex(/^(?:[1-9][0-9]{0,14}(?:\.[0-9]{1,2})?|0\.(?:[1-9][0-9]?|0[1-9]))$/),
      currency: z.enum(twoDecimalCurrencies),
    }),
  ])
  .describe(
    "A positive decimal string with at most 15 integer digits and the currency's minor unit precision.",
  );

const ProjectReadItem = ProjectItem.extend({ createdAt: z.iso.datetime() });

export const ProjectDetailItem = ProjectReadItem.extend({
  clientId: ClientId.nullable().optional().describe("Available to the workspace owner."),
  budget: ProjectBudget.nullable().optional().describe("Available to the workspace owner."),
});
export type ProjectDetailItem = z.infer<typeof ProjectDetailItem>;

const TaskStatusCounts = z.record(TaskStatus, z.int().nonnegative());
export type TaskStatusCounts = z.infer<typeof TaskStatusCounts>;

export const ProjectListItem = ProjectReadItem.extend({
  updatedAt: z.iso.datetime(),
  repository: z
    .strictObject({
      name: GitHubRepositoryName.nullable(),
      status: z.enum(["connected", "needs_attention"]),
    })
    .nullable(),
  taskStatusCounts: TaskStatusCounts.describe("Counts of tasks that are not archived, by status."),
});
export type ProjectListItem = z.infer<typeof ProjectListItem>;

export const ProjectRateItem = z.object({
  amount: persistedRateAmount,
  currency: ProjectCurrency,
  effectiveAt: z.iso.datetime(),
  revision: ProjectRevision,
});
export type ProjectRateItem = z.infer<typeof ProjectRateItem>;

export const CreateProjectInput = z.strictObject({ name: ProjectName, creationKey: z.uuid() });
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = z.union([
  z
    .strictObject({
      revision: ProjectRevision,
      name: ProjectName.optional(),
      color: ProjectItem.shape.color.optional(),
      icon: ProjectItem.shape.icon.optional(),
    })
    .refine(
      ({ name, color, icon }) => name !== undefined || color !== undefined || icon !== undefined,
    )
    .meta({ minProperties: 2 }),
  z.strictObject({ revision: ProjectRevision, clientId: ClientId.nullable() }),
  z.strictObject({ revision: ProjectRevision, budget: ProjectBudget.nullable() }),
  z.strictObject({
    revision: ProjectRevision,
    archive: z.boolean().describe("Use false to restore an archived project."),
  }),
]);
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

export const SetProjectRateInput = z.strictObject({
  revision: ProjectRevision,
  amount: ProjectRateAmount,
  currency: ProjectCurrency,
});
export type SetProjectRateInput = z.infer<typeof SetProjectRateInput>;
