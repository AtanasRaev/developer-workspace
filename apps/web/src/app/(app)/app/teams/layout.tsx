import type { ReactNode } from "react";
import { AppFrame } from "@/components/app/shell/app-frame";
import { WorkspaceAccess } from "@/components/app/workspace-access";

export default function TeamsLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceAccess>
      <AppFrame>{children}</AppFrame>
    </WorkspaceAccess>
  );
}
