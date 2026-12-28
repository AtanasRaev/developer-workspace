import "server-only";
import { flatProjectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import { MAX_DEVELOPMENT_COST_REPORT_PROJECTS } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { labelByName } from "@/lib/name-labels";

export async function reportProjects(
  db: Prisma.TransactionClient,
  workspaceId: string,
  where: Prisma.ProjectWhereInput,
) {
  const projects = await db.project.findMany({
    where: { ...where, workspaceId },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: MAX_DEVELOPMENT_COST_REPORT_PROJECTS + 1,
    select: {
      id: true,
      ...projectDisplaySelect,
      archivedAt: true,
      client: { select: { id: true, name: true } },
      budgetAmount: true,
      budgetCurrency: true,
    },
  });
  if (projects.length > MAX_DEVELOPMENT_COST_REPORT_PROJECTS)
    throw new ApiError("DEVELOPMENT_COST_REPORT_LIMIT");
  return labelByName(projects).map(
    ({ id, name, color, icon, label, archivedAt, client, budgetAmount, budgetCurrency }) => ({
      project: {
        projectId: id,
        ...flatProjectDisplay({ name, color, icon }),
        projectLabel: label,
        duplicateName: label !== name,
        archived: archivedAt !== null,
        client,
      },
      budgetAmount,
      budgetCurrency,
    }),
  );
}

export function groupByProject<T extends { projectId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.projectId);
    if (group) group.push(row);
    else groups.set(row.projectId, [row]);
  }
  if (groups.size > MAX_DEVELOPMENT_COST_REPORT_PROJECTS)
    throw new ApiError("DEVELOPMENT_COST_REPORT_LIMIT");
  return groups;
}
