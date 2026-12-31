import { notFound } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { withPageErrors } from "@/lib/page-errors";
import { teamAccess } from "../access";
import { TeamHeader } from "../team-header";
import { listOutgoingTeamInvitations } from "@/modules/workspaces/invitations";
import { invitationZone } from "@/components/app/teams/zone";
import { Invitations } from "./invitations";

export const metadata = { title: "Team invitations · DevAxis" };
export default async function TeamInvitations({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId, userId, owner, workspace } = await teamAccess(params);
  if (!owner) notFound();
  const principal = await requirePageSession();
  const [items, zone] = await withPageErrors(() =>
    Promise.all([
      listOutgoingTeamInvitations(principal, workspaceId).catch((error: unknown) => {
        if (error instanceof ApiError && ["WORKSPACE_NOT_FOUND", "FORBIDDEN"].includes(error.code))
          notFound();
        throw error;
      }),
      invitationZone(principal),
    ]),
  );
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-6 text-sm wrap-anywhere"
    >
      <TeamHeader userId={userId} workspaceId={workspaceId} owner current="team/invitations" />
      <Invitations
        key={userId}
        workspaceId={workspaceId}
        userId={userId}
        team={workspace.name}
        items={items}
        zone={zone}
      />
    </main>
  );
}
