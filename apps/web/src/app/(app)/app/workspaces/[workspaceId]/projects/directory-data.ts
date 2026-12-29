import "server-only";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { listSharedWorkStatuses } from "@/modules/workspaces/work-status";
import { getProjectFigures } from "@/modules/time-tracking/project-figures";
import { getProjectBudgets } from "@/modules/finance/project-budgets";
import { projectDetails } from "@/components/app/projects/directory";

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

function unavailable(error: unknown) {
  if (
    error instanceof ApiError &&
    ["WORKSPACE_NOT_FOUND", "FORBIDDEN", "NOT_FOUND", "UNAUTHENTICATED"].includes(error.code)
  )
    throw error;
  return null;
}

export async function details(
  { principal, id, owner, team }: Awaited<ReturnType<typeof directoryWorkspace>>,
  ids: string[],
) {
  if (!ids.length) return {};
  const [figures, budgets, statuses] = await Promise.all([
    owner ? getProjectFigures(principal, id, { projectId: ids }).catch(unavailable) : null,
    owner ? getProjectBudgets(principal, id, {}).catch(unavailable) : null,
    team ? listSharedWorkStatuses(principal, id).catch(unavailable) : null,
  ]);
  return projectDetails(ids, { figures, budgets, statuses });
}
