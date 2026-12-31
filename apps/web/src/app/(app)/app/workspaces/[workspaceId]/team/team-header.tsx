import { WorkspaceTabs } from "../workspace-tabs";
export function TeamHeader({
  workspaceId,
  userId,
  owner,
  current = "team",
}: {
  workspaceId: string;
  userId: string;
  owner: boolean;
  current?: string;
}) {
  return (
    <WorkspaceTabs
      heading="Team"
      label="Team views"
      tabs={{
        team: "Members",
        ...(owner ? { "team/invitations": "Invitations" } : {}),
        "team/sharing": "Sharing",
        "team/management": "Management",
      }}
      current={current}
      workspaceId={workspaceId}
      userId={userId}
    />
  );
}
