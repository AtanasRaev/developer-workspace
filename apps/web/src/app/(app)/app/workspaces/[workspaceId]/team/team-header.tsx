import { WorkspaceTabs } from "../workspace-tabs";
export function TeamHeader({
  workspaceId,
  userId,
  owner,
  actions,
  current = "team",
}: {
  workspaceId: string;
  userId: string;
  actions?: React.ReactNode;
  owner: boolean;
  current?: string;
}) {
  return (
    <WorkspaceTabs
      heading="Team"
      actions={actions}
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
