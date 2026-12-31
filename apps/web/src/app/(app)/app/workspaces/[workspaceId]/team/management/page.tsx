import { teamAccess } from "../access";
import { TeamHeader } from "../team-header";
import { Management } from "./management";
import { getUserName } from "@/modules/identity/me";
import { requirePageSession } from "@/lib/page-session";
import { withPageErrors } from "@/lib/page-errors";

export const metadata = { title: "Team management · DevAxis" };
export default async function ManagementPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { workspaceId, userId, workspace, role, owner, membershipVersion } =
    await teamAccess(params);
  const principal = await requirePageSession();
  const name = await withPageErrors(() => getUserName(principal));
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-6 text-sm wrap-anywhere"
    >
      <TeamHeader
        workspaceId={workspaceId}
        userId={userId}
        owner={owner}
        current="team/management"
      />
      <Management
        key={userId + role}
        workspaceId={workspaceId}
        userId={userId}
        team={workspace.name}
        viewer={{ userId, name, role, membershipVersion }}
        owner={owner}
      />
    </main>
  );
}
