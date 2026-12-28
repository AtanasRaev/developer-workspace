import "server-only";
import { ProjectFiguresQuery, WorkspaceIdParams } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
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

function lostAccess(error: unknown) {
  return (
    error instanceof ApiError &&
    ["WORKSPACE_NOT_FOUND", "FORBIDDEN", "NOT_FOUND"].includes(error.code)
  );
}

function unavailable(error: unknown) {
  if (lostAccess(error) || (error instanceof ApiError && error.code === "UNAUTHENTICATED"))
    throw error;
  return null;
}

export async function details(
  { principal, id, owner, team }: Awaited<ReturnType<typeof directoryWorkspace>>,
  ids: string[],
) {
  const result: Record<string, Details> = {};
  if (!ids.length) return result;
  const [figures, budgets, statuses] = await Promise.all([
    owner ? getProjectFigures(principal, id, { projectId: ids }).catch(unavailable) : null,
    owner ? getProjectBudgets(principal, id, {}).catch(unavailable) : null,
    team ? listSharedWorkStatuses(principal, id).catch(unavailable) : null,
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
  return loadProjectPage(async () => {
    try {
      return await details(await directoryWorkspace(id), projectId);
    } catch (error) {
      // The client must clear the workspace frame before it reloads the page.
      if (lostAccess(error)) return null;
      throw error;
    }
  });
}
