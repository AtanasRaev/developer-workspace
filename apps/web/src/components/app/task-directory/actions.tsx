import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { Icon } from "@/components/ui/icon";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type DragEvent,
} from "react";
import type { TaskStatus } from "@devws/contracts/task-values";
import { Button } from "@/components/ui/button";
import { Menu } from "../projects/menus";
import { sameTabLink } from "../same-tab-link";
import { TASK_STATUS_LABELS } from "../tasks/task-labels";
import { useHydrated } from "../use-hydrated";
import { AccessDenied } from "../workspace-access";
import { canCreate, permissions, repeatMessage, writeTask, type Write, type Saved } from "./change";
import { statuses, type Task, type Controls } from "./query";
import type { Props, Result } from "./use-tasks";
import { TaskRecovery } from "./recovery";

type Target = Task | "create";
type LoadedDialog = typeof import("./task-dialog").TaskDialog;
const dragType = "application/x-task";

type Notice = Saved & { failed?: boolean };
export type Actions = ReturnType<typeof useActions>;
export function useActions(
  { scope, memberships, userId, controls }: Props & { controls: Controls },
  results: Result[],
  reload: () => void,
) {
  const ready = useHydrated();
  const deny = useContext(AccessDenied);
  const access = useContext(TaskRecovery);
  const shown = access?.shown;
  const [dialog, setDialog] = useState<Target>();
  const [TaskDialog, setComponent] = useState<LoadedDialog>();
  const [opening, setOpening] = useState<Target>();
  const [failed, setFailed] = useState<Target>();
  const waiting = useRef<{ link: HTMLAnchorElement; href: string } | null>(null);
  const loadError = useRef<HTMLParagraphElement>(null);

  async function open(target: Target) {
    access?.shown();
    setFailed(undefined);
    if (!TaskDialog) {
      setOpening(target);
      try {
        const loaded = await import("./task-dialog");
        setComponent(() => loaded.TaskDialog);
      } catch {
        setFailed(target);
        return;
      } finally {
        setOpening(undefined);
      }
    }
    setDialog(target);
  }
  useLayoutEffect(() => {
    if (failed) loadError.current?.focus();
  }, [failed]);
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

  // A refresh replaces the card and can prevent its dragend event.
  if (drag && !results.some(({ page }) => page.items.includes(drag))) setDrag(undefined);

  useLayoutEffect(() => {
    if (!pending) shown?.();
  }, [shown, pending]);

  function clearWaiting() {
    waiting.current?.link.removeAttribute("aria-busy");
    waiting.current = null;
  }

  useLayoutEffect(() => {
    if (!pending) return;
    // Clear the previous selection before a link handles its own click.
    function cancel(event: MouseEvent) {
      if (sameTabLink(event)) clearWaiting();
    }
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener("click", cancel, { capture: true, signal });
    // The Navigation API also covers Back and Forward to another document.
    if (window.navigation) window.navigation.addEventListener("navigate", clearWaiting, { signal });
    else window.addEventListener("popstate", clearWaiting, { signal });
    return () => {
      controller.abort();
      clearWaiting();
    };
  }, [pending]);

  function waitForSave(event: ReactMouseEvent) {
    if (!pending || event.defaultPrevented) return;
    const link = sameTabLink(event.nativeEvent);
    if (!link) return;
    event.preventDefault();
    waiting.current = { link, href: link.href };
    link.setAttribute("aria-busy", "true");
  }

  async function save(write: Write, retry = false) {
    setPending(write.kind === "create" ? "create" : write.task.id);
    setNotice(undefined);
    const response = writeTask(write);
    access?.track(write.kind, response, retry);
    const result = await response;
    const destination = waiting.current;
    clearWaiting();
    if (access?.denied.current) return;
    if (destination && result.kind === "confirmed") {
      setPending(undefined);
      changeDocument("assign", destination.href);
      return;
    }
    if (result.kind === "expired" || result.kind === "denied") {
      deny?.(result.kind === "expired" ? "You are signed out. Sign in again." : "Checking access…");
      return;
    }
    reload();
    setPending(undefined);
    if (result.kind === "confirmed") setNotice(result);
    else if (write.kind === "create") {
      return retry ? { kind: result.kind, message: repeatMessage(result) } : result;
    } else setNotice({ failed: true, message: result.message, id: write.task.id });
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
    const { move, take, release, assign, archive } = allowed(task);
    if (!move && !take && !release && !assign && !archive) return null;
    return (
      <Menu title={"Actions for " + task.title} button={<span aria-hidden="true">•••</span>}>
        {move &&
          statuses
            .filter((status) => status !== task.status)
            .map((status) => (
              <button
                key={status}
                disabled={!!pending || !!opening}
                onClick={() => save({ kind: "move", task, status })}
              >
                Move to {TASK_STATUS_LABELS[status]}
              </button>
            ))}
        {take && (
          <button
            disabled={!!pending || !!opening}
            onClick={() => save({ kind: "take", task, userId })}
          >
            Take task
          </button>
        )}
        {release && (
          <button
            disabled={!!pending || !!opening}
            onClick={() => save({ kind: "release", task, userId: null })}
          >
            Give back
          </button>
        )}
        {assign && (
          <button disabled={!!pending || !!opening} onClick={() => open(task)}>
            Assign task
          </button>
        )}
        {archive && (
          <button disabled={!!pending || !!opening} onClick={() => save({ kind: "archive", task })}>
            {task.archivedAt ? "Restore" : "Archive"}
          </button>
        )}
      </Menu>
    );
  }
  function card(task: Task) {
    if (!ready || pending || opening || !allowed(task).move) return {};
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        if (event.target !== event.currentTarget) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(dragType, task.id);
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
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types.includes(dragType)) event.preventDefault();
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        setDrag(undefined);
        if (event.dataTransfer.getData(dragType) !== task.id) return;
        void save({ kind: "move", task, status });
      },
    };
  }
  const assign = dialog === "create" ? undefined : dialog;
  const absent =
    !found && !loading && results.every((r) => r.state === "ready" || r.state === "changed");
  return {
    waitForSave,
    menu,
    card,
    column,
    create: workspace && (
      <Button
        aria-live="polite"
        disabled={!ready || !!pending}
        aria-disabled={!!opening}
        onClick={() => !opening && open("create")}
      >
        <Icon name="plus" className="size-4" />
        {opening === "create" ? "Loading…" : "New task"}
      </Button>
    ),
    feedback: (
      <>
        {opening && opening !== "create" && <p role="status">Loading…</p>}
        {failed && (
          <p ref={loadError} tabIndex={-1} role="alert">
            Could not load the task dialog.{" "}
            <Button disabled={!!pending} onClick={() => open(failed)}>
              Try again
            </Button>
          </p>
        )}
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
        {TaskDialog && dialog && workspace && (
          <TaskDialog
            task={assign}
            personal={scope.personal}
            workspaces={workspaces}
            initialWorkspace={assign?.workspace.id ?? workspace.id}
            filter={
              controls.project
                ? (scope.projects?.find((item) => item.id === controls.project) ?? null)
                : new URLSearchParams(location.search).has("project")
                  ? null
                  : undefined
            }
            save={save}
            close={(uncertain) => {
              access?.shown();
              setDialog(undefined);
              if (uncertain)
                setNotice({
                  id: "",
                  failed: true,
                  message:
                    "We could not confirm that the task was created. Check the list before you create it again.",
                });
            }}
          />
        )}
      </>
    ),
  };
}
