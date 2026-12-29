import type { CreateTaskInput, WorkspaceRole } from "@devws/contracts";
import { TaskId, TaskRevision, TaskStatus, MAX_TASK_REVISION } from "@devws/contracts/task-values";
import { sendChange, type Outcome } from "../projects/change";
import { workspaceDenied } from "../projects/workspace-denied";
import { INVALID_MESSAGES, type TaskFields } from "../tasks/task-fields";
import { TASK_STATUS_LABELS } from "../tasks/task-labels";
import type { Task } from "./query";

export function canCreate(role: WorkspaceRole, team: boolean) {
  return role === "OWNER" || (team && role === "MEMBER");
}

export function permissions(task: Task, role: WorkspaceRole | undefined, userId: string) {
  const team = task.workspace.type === "TEAM";
  if (!role || !canCreate(role, team) || task.archivedAt || task.project.archived) return {};
  const mine = task.assignee?.userId === userId;
  return {
    move: (role === "OWNER" || mine) && task.revision < MAX_TASK_REVISION,
    take: team && !task.assignee,
    release: team && mine,
    assign: team && role === "OWNER",
  };
}

export type Edit =
  | { kind: "move"; task: Task; status: TaskStatus }
  | { kind: "take" | "release" | "assign"; task: Task; userId: string | null };
export type Write =
  Edit | { kind: "create"; workspaceId: string; projectId: string; body: CreateTaskInput };
export type Saved = { message: string; id: string; href?: string; assigneeId?: string | null };

export function taskPath(workspace: string, project: string) {
  return "/workspaces/" + workspace + "/projects/" + project + "/tasks";
}

// Conflict responses have no reason code. Only report facts we can still verify.
async function conflict(write: Write, path: string, signal: AbortSignal): Promise<Outcome<Saved>> {
  const fallback =
    write.kind === "create"
      ? "The project was archived or this request was already saved. Check the tasks."
      : "The task or its assignment changed elsewhere, or the task or project was archived.";
  const refused = (message: string) => ({ kind: "refused", message }) as const;
  const project = path.slice(0, -"/tasks".length);
  try {
    for (const url of [project, ...(write.kind === "create" ? [] : [path + "/" + write.task.id])]) {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (response.status === 401) return { kind: "expired" };
      if (await workspaceDenied(response)) return { kind: "denied" };
      if (!response.ok) return refused(fallback);
      const { data } = await response.json();
      if (data.archivedAt)
        return refused(url === project ? "This project is archived." : "This task is archived.");
      if (write.kind === "take" && data.assignee && data.assignee.userId !== write.userId)
        return refused("Another person took this task.");
    }
  } catch {
    return refused(fallback);
  }
  return refused(
    write.kind === "create"
      ? fallback
      : "The task or assignment changed elsewhere. Check the current values.",
  );
}

export function writeTask(write: Write) {
  const collection =
    write.kind === "create"
      ? taskPath(write.workspaceId, write.projectId)
      : taskPath(write.task.workspace.id, write.task.project.id);
  const api = "/api/v1" + collection;
  const path =
    write.kind === "create"
      ? api
      : api +
        "/" +
        write.task.id +
        (write.kind !== "move"
          ? "/assignee"
          : write.task.workspace.type === "TEAM"
            ? "/status"
            : "");
  const body =
    write.kind === "create"
      ? write.body
      : write.kind === "move"
        ? { revision: write.task.revision, status: write.status }
        : { userId: write.userId };
  return sendChange<Saved>(
    path,
    write.kind === "create" ? "POST" : "PATCH",
    body,
    "We could not confirm the change. Reload the tasks to see the result.",
    async (response, signal) => {
      if (response.status === 409) return conflict(write, api, signal);
      // A Member can lose an assignment without losing workspace access.
      if (response.status === 403)
        return { kind: "refused", message: "You do not have permission to make this change." };
      if (response.status === 400) {
        const error = (await response.json().catch(() => null))?.error;
        const field = error?.details?.[0]?.path?.[0];
        if (typeof field === "string" && Object.hasOwn(INVALID_MESSAGES, field))
          return { kind: "refused", field, message: INVALID_MESSAGES[field as keyof TaskFields] };
      }
      if (!response.ok) return;
      const { data } = await response.json();
      if (write.kind === "create" || write.kind === "move") {
        const id = TaskId.parse(data.id);
        TaskRevision.parse(data.revision);
        const status = TaskStatus.parse(data.status);
        if (write.kind === "create")
          return {
            kind: "confirmed",
            id,
            href: "/app" + collection + "/" + id,
            message: "Task created.",
          };
        if (id === write.task.id)
          return { kind: "confirmed", id, message: "Moved to " + TASK_STATUS_LABELS[status] + "." };
        return;
      }
      const saved = data.assignee;
      if (
        saved !== null &&
        (typeof saved?.name !== "string" || !TaskId.safeParse(saved.userId).success)
      )
        return;
      return {
        kind: "confirmed",
        id: write.task.id,
        assigneeId: saved?.userId ?? null,
        message: saved ? "Assigned to " + saved.name + "." : "Task is unassigned.",
      };
    },
  );
}
