import { useContext, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import type { TaskStatus } from "@devws/contracts/task-values";
import { Button } from "@/components/ui/button";
import { Menu } from "../projects/menus";
import { TASK_STATUS_LABELS } from "../tasks/task-labels";
import { useHydrated } from "../use-hydrated";
import { AccessDenied } from "../workspace-access";
import { canCreate, permissions, writeTask, type Write, type Saved } from "./change";
import { statuses, type Task, type Controls } from "./query";
import type { Props, Result } from "./use-tasks";
import { TaskDialog } from "./task-dialog";

type Notice = Saved & { failed?: boolean };
export type Actions = ReturnType<typeof useActions>;
export function useActions(
  { scope, memberships, userId, controls }: Props & { controls: Controls },
  results: Result[],
  reload: () => void,
) {
  const ready = useHydrated();
  const deny = useContext(AccessDenied);
  const [dialog, setDialog] = useState<Task | "create">();
  const [pending, setPending] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [drag, setDrag] = useState<Task>();
  const feedback = useRef<HTMLParagraphElement>(null);
  const focused = useRef<Notice>(undefined);
  const roles = new Map(memberships.map((m) => [m.id, m.role]));
  const workspaces = [{ id: scope.personal, name: "Personal" }, ...scope.teams].filter(({ id }) => {
    const role = roles.get(id);
    return role && canCreate(role, id !== scope.personal);
  });
  const workspace = workspaces.find((item) => item.id === controls.team) ?? workspaces[0];
  const loading = results.some((result) => result.state === "loading");
  const found = results.some((result) => result.page.items.some((task) => task.id === notice?.id));
  useLayoutEffect(() => {
    if (!notice || notice === focused.current || loading) return;
    focused.current = notice;
    const task = notice.id && !notice.href ? document.getElementById("task-" + notice.id) : null;
    (task ?? feedback.current)?.focus();
  }, [notice, loading]);

  async function save(write: Write) {
    setPending(write.kind === "create" ? "create" : write.task.id);
    setNotice(undefined);
    const result = await writeTask(write);
    reload();
    if (result.kind === "expired" || result.kind === "denied") {
      deny?.(result.kind === "expired" ? "You are signed out. Sign in again." : "Checking access…");
      return;
    }
    setPending(undefined);
    if (result.kind !== "confirmed") {
      if (write.kind === "create") return result;
      setNotice({ failed: true, message: result.message, id: write.task.id });
    } else {
      setNotice(result);
    }
    setDialog(undefined);
  }
  function allowed(task: Task) {
    return permissions(task, roles.get(task.workspace.id), userId);
  }
  function menu(task: Task) {
    if (!ready) return null;
    if (pending === task.id)
      return (
        <span role="status" className="font-medium text-foreground">
          Saving…
        </span>
      );
    const { move, take, release, assign } = allowed(task);
    if (!move && !take && !release && !assign) return null;
    return (
      <Menu title={"Actions for " + task.title} button={<span aria-hidden="true">•••</span>}>
        {move &&
          statuses
            .filter((status) => status !== task.status)
            .map((status) => (
              <button
                key={status}
                disabled={!!pending}
                onClick={() => save({ kind: "move", task, status })}
              >
                Move to {TASK_STATUS_LABELS[status]}
              </button>
            ))}
        {take && (
          <button disabled={!!pending} onClick={() => save({ kind: "take", task, userId })}>
            Take task
          </button>
        )}
        {release && (
          <button
            disabled={!!pending}
            onClick={() => save({ kind: "release", task, userId: null })}
          >
            Give back
          </button>
        )}
        {assign && (
          <button disabled={!!pending} onClick={() => setDialog(task)}>
            Assign task
          </button>
        )}
      </Menu>
    );
  }
  function card(task: Task) {
    if (!ready || pending || !allowed(task).move) return {};
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        if (event.target !== event.currentTarget) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-task", "move");
        setDrag(task);
      },
      onDragEnd: () => setDrag(undefined),
    };
  }
  function column(status: TaskStatus) {
    if (!drag || pending || drag.status === status) return {};
    const task = drag;
    return {
      "data-target": true,
      onDragOver: (event: DragEvent) => event.preventDefault(),
      onDrop(event: DragEvent) {
        event.preventDefault();
        setDrag(undefined);
        void save({ kind: "move", task, status });
      },
    };
  }
  const assign = dialog === "create" ? undefined : dialog;
  const absent =
    !found && !loading && results.every((r) => r.state === "ready" || r.state === "changed");
  return {
    menu,
    card,
    column,
    create: workspace && (
      <Button disabled={!ready || !!pending} onClick={() => setDialog("create")}>
        New task
      </Button>
    ),
    feedback: (
      <>
        {notice && (
          <p
            ref={feedback}
            role={notice.failed ? "alert" : "status"}
            tabIndex={-1}
            className={
              "rounded-lg border bg-card p-3 text-sm wrap-anywhere " +
              (notice.failed ? "text-destructive" : "")
            }
          >
            {notice.message}{" "}
            {notice.href ? (
              <>
                <a className="font-medium underline" href={notice.href}>
                  Open task
                </a>
                {absent && " This task is outside the current tab, filters or page."}
              </>
            ) : (
              absent &&
              controls.tab === "my" &&
              notice.assigneeId !== undefined &&
              notice.assigneeId !== userId &&
              "No longer in My tasks."
            )}
          </p>
        )}
        {dialog && workspace && (
          <TaskDialog
            task={assign}
            personal={scope.personal}
            workspaces={workspaces}
            initialWorkspace={assign?.workspace.id ?? workspace.id}
            initialProject={controls.project}
            save={save}
            close={() => setDialog(undefined)}
          />
        )}
      </>
    ),
  };
}
