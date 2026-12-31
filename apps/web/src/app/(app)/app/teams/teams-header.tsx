import { WorkspaceTabs } from "../workspaces/[workspaceId]/workspace-tabs";
export function TeamsHeader({ userId, incoming = false }: { userId: string; incoming?: boolean }) {
  return (
    <WorkspaceTabs
      userId={userId}
      heading="Teams"
      label="Teams views"
      tabs={{ teams: "My teams", "teams/invitations": "Incoming invitations" }}
      current={incoming ? "teams/invitations" : "teams"}
    />
  );
}
