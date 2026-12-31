import { teamAccess } from "./access";
import { TeamHeader } from "./team-header";
import { Members } from "./members";

export const metadata = { title: "Team members · DevAxis" };

export default async function TeamPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { owner, workspaceId, userId, workspace } = await teamAccess(params);
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <TeamHeader owner={owner} workspaceId={workspaceId} userId={userId} />
      <Members owner={owner} team={workspace.name} workspaceId={workspaceId} userId={userId} />
    </main>
  );
}
