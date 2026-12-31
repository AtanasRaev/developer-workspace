import { WorkspaceTabs } from "../workspace-tabs";
export function TeamHeader({
  workspaceId,
  userId,
  sharing = false,
}: {
  workspaceId: string;
  userId: string;
  sharing?: boolean;
}) {
  return (
    <WorkspaceTabs
      heading="Team"
      label="Team views"
      tabs={{ team: "Members", "team/sharing": "Sharing" }}
      current={sharing ? "team/sharing" : "team"}
      workspaceId={workspaceId}
      userId={userId}
    />
  );
}
