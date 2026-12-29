import type { ReactNode } from "react";
import { AppFrame } from "@/components/app/shell/app-frame";
import { TaskAccess } from "@/components/app/task-directory/recovery";
import { WorkspaceAccess } from "@/components/app/workspace-access";

export default function TasksLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceAccess>
      <TaskAccess>
        <AppFrame>{children}</AppFrame>
      </TaskAccess>
    </WorkspaceAccess>
  );
}
