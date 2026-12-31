import { useContext, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TaskDialog } from "@/components/app/task-directory/task-dialog";
import { writeTask, repeatMessage } from "@/components/app/task-directory/change";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { AccessDenied } from "@/components/app/workspace-access";
import type { Scope } from "./read";

export function NewTask({
  scope,
  workspaceName,
  checkAccess,
  refresh,
}: {
  scope: Scope;
  workspaceName: string;
  checkAccess: (signal: AbortSignal) => Promise<void>;
  refresh: () => void;
}) {
  const {
    access: { workspaceId },
    team,
    project,
  } = scope;
  const deny = useContext(AccessDenied);
  const button = useRef<HTMLButtonElement>(null);
  const [destination, open] = useState<{ workspaceId: string; id: string; name: string }>();
  const [dirty, edit] = useState(false);
  const [notice, setNotice] = useState<{ text: string; href?: string }>();
  useLeaveWarning(dirty, "Unsaved task details will be lost.");
  function finish() {
    edit(false);
    open(undefined);
    button.current?.focus();
  }
  return (
    <div onChangeCapture={() => edit(true)}>
      <Button
        ref={button}
        variant="outline"
        onClick={() => {
          setNotice(undefined);
          open({ workspaceId, id: project.id, name: project.name });
        }}
      >
        New task
      </Button>
      {notice && (
        <p role="status">
          {notice.text}{" "}
          {notice.href && (
            <a className="underline" href={notice.href}>
              View task
            </a>
          )}
        </p>
      )}
      {destination && (
        <TaskDialog
          expectedUserId={scope.access.userId}
          filter={destination}
          personal={team ? "" : workspaceId}
          initialWorkspace={workspaceId}
          workspaces={[{ id: workspaceId, name: team ? workspaceName : "Personal" }]}
          close={(uncertain) => {
            if (dirty && !window.confirm("Discard your task details?")) return;
            finish();
            if (uncertain) {
              setNotice({ text: "The task may already exist. Check the task list." });
              refresh();
            }
          }}
          save={async (write, retry) => {
            try {
              await checkAccess(AbortSignal.timeout(15000));
            } catch {
              return { kind: "refused", message: "Could not check access. Try again." };
            }
            const result = await writeTask(write);
            if (result.kind === "denied" || result.kind === "expired") {
              deny?.(
                result.kind === "expired"
                  ? "You are signed out. Sign in again."
                  : "Checking access…",
              );
              return;
            }
            if (result.kind !== "confirmed")
              return retry ? { kind: "unknown", message: repeatMessage(result) } : result;
            finish();
            setNotice({ text: result.message, href: result.href });
            refresh();
          }}
        />
      )}
    </div>
  );
}
