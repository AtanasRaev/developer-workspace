import { WorkspaceAccess } from "@/components/app/workspace-access";
import { AppFrame } from "@/components/app/shell/app-frame";
import type { ReactNode } from "react";
import { TeamPresenceActivity } from "@/components/app/team-presence-activity";
import { ApiError } from "@/lib/api/errors";
import FrameError from "@/components/app/shell/frame-error";
import { toPageFailure } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getTeamPresencePreference } from "@/modules/workspaces/presence";

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const preference = await getTeamPresencePreference(principal, workspaceId).catch(
    (error: unknown) => {
      if (error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND") return null;
      toPageFailure(error);
      return undefined;
    },
  );
  if (preference === undefined) return <FrameError />;

  return (
    <WorkspaceAccess>
      <AppFrame workspaceId={workspaceId}>
        {preference ? (
          <TeamPresenceActivity
            userId={principal.userId}
            workspaceId={preference.workspaceId}
            membershipVersion={preference.membershipVersion}
            shareOnlinePresence={preference.shareOnlinePresence}
            shareLastActive={preference.shareLastActive}
          />
        ) : null}
        {children}
      </AppFrame>
    </WorkspaceAccess>
  );
}
