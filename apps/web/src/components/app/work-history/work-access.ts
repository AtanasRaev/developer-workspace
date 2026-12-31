import type { WorkspaceDetail, WorkspaceRole } from "@devws/contracts";
import { useContext } from "react";
import { directoryReader } from "../directory-read";
import { AccessDenied } from "../workspace-access";

export type WorkAccess = {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  owner: boolean;
};
export function matchesTimerAccess(
  page: Pick<WorkAccess, "userId" | "role" | "owner">,
  userId: string,
  workspace: Pick<WorkspaceDetail, "role" | "ownerId">,
) {
  return (
    page.userId === userId &&
    page.role === workspace.role &&
    (!page.owner || workspace.ownerId === userId)
  );
}

export function useWorkAccess({ workspaceId, userId, role, owner }: WorkAccess) {
  const deny = useContext(AccessDenied);
  async function checkAccess(signal: AbortSignal, preferences?: (zone: string | null) => void) {
    const read = directoryReader(signal, deny);
    const [me, workspace] = await Promise.all([
      read("/api/v1/me").then((response) => response.json()),
      read("/api/v1/workspaces/" + workspaceId).then((response) => response.json()),
    ]);
    signal.throwIfAborted();
    if (!matchesTimerAccess({ userId, role, owner }, me.data.user.id, workspace.data)) {
      deny?.("Checking access…");
      throw new Error("Workspace access changed.");
    }
    preferences?.(me.data.preferences?.timezone ?? null);
  }

  return checkAccess;
}
