import "server-only";
import { ProjectFiguresQuery, WorkspaceIdParams } from "@devws/contracts";
import { requirePageSession } from "@/lib/page-session";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { listSharedWorkStatuses } from "@/modules/workspaces/work-status";
import { getProjectFigures } from "@/modules/time-tracking/project-figures";
import { getProjectBudgets } from "@/modules/finance/project-budgets";
import type { Details } from "@/components/app/projects/directory";
import { loadProjectPage } from "./page-data";

export async function directoryWorkspace(id: string) {
  const principal = await requirePageSession({ readOnly: true });
  const access = await requireWorkspaceMember(principal, id);
  const workspace = await getWorkspaceSummary(access);
  return {
    principal,
    id: access.workspaceId,
    owner: access.role === "OWNER" && workspace.ownerId === principal.userId,
    team: workspace.type === "TEAM",
    name: workspace.name,
  };
}

export async function details(
  { principal, id, owner, team }: Awaited<ReturnType<typeof directoryWorkspace>>,
  ids: string[],
) {
  const result: Record<string, Details> = {};
  if (!ids.length) return result;
  const [figures, budgets, statuses] = await Promise.all([
    owner ? getProjectFigures(principal, id, { projectId: ids }).catch(() => null) : null,
    owner ? getProjectBudgets(principal, id, {}).catch(() => null) : null,
    team ? listSharedWorkStatuses(principal, id).catch(() => null) : null,
  ]);
  for (const key of ids) {
    const row: Details = {};
    if (owner) {
      row.tracked = figures?.projects.find((p) => p.projectId === key)?.trackedSeconds;
      if (budgets) {
        const item = budgets.projects.find((p) => p.projectId === key);
        row.budget = item
          ? {
              budget: item.budget,
              used: item.used,
              usagePercent: item.usagePercent,
              unratedSeconds: item.unratedSeconds,
              otherCurrencies: item.otherCurrencies,
            }
          : null;
      }
    }
    if (statuses)
      row.shared = statuses
        .filter((s) => s.project?.id === key)
        .map(({ name, state }) => ({ name, state }));
    result[key] = row;
  }
  return result;
}

// A page read for subsequent search results. Never accept role or membership from the browser.
export async function readDetails(workspaceId: string, ids: string[]) {
  "use server";
  const { id } = WorkspaceIdParams.parse({ id: workspaceId });
  const { projectId } = ProjectFiguresQuery.parse({ projectId: ids });
  if (!projectId) return {};
  return loadProjectPage(async () => details(await directoryWorkspace(id), projectId));
}
