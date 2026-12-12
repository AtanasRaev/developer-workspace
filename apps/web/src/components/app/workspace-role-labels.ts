import type { WorkspaceRole } from "@devws/contracts";

export const WORKSPACE_ROLE_LABELS = {
  OWNER: "Owner",
  ADMIN: "Admin",
  MEMBER: "Member",
  VIEWER: "Viewer",
} as const satisfies Record<WorkspaceRole, string>;
