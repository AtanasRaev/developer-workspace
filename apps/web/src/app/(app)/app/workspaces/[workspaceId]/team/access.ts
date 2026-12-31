import { notFound, redirect } from "next/navigation";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getTeamPresencePreference } from "@/modules/workspaces/presence";

export async function teamAccess(params: Promise<{ workspaceId: string }>) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const team = await withPageErrors(() =>
    Promise.all([
      getTeamPresencePreference(principal, workspaceId),
      requireWorkspaceMember(principal, workspaceId).then((access) => getWorkspaceSummary(access)),
    ]).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND") notFound();
      throw error;
    }),
  );

  const [preference, summary] = team;
  return {
    ...preference,
    role: summary.role,
    owner: summary.role === "OWNER" && summary.ownerId === principal.userId,
  };
}

export async function SharingRedirect({ params }: { params: Promise<{ workspaceId: string }> }) {
  const team = await teamAccess(params);
  redirect(`/app/workspaces/${team.workspaceId}/team/sharing`);
}
