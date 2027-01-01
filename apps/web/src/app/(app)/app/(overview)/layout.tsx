import { WorkspaceAccess } from "@/components/app/workspace-access";
import type { ReactNode } from "react";
import { OverviewFocus } from "@/components/app/overview-focus";
import { AppFrame } from "@/components/app/shell/app-frame";

export default function OverviewLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceAccess>
      <AppFrame>
        <OverviewFocus />
        {children}
      </AppFrame>
    </WorkspaceAccess>
  );
}
