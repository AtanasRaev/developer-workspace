import { teamAccess } from "../access";
import { TeamHeader } from "../team-header";
import { Sharing } from "./sharing";

export const metadata = { title: "Team sharing · DevAxis" };

export default async function SharingPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const { owner, workspaceId, userId, workspace } = await teamAccess(params);
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <TeamHeader owner={owner} workspaceId={workspaceId} userId={userId} current="team/sharing" />
      <Sharing workspaceId={workspaceId} userId={userId} name={workspace.name} />
    </main>
  );
}
