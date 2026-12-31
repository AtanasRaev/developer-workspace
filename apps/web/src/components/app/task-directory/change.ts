import type { CreateTaskInput, WorkspaceRole } from "@devws/contracts";
import type { TaskStatus } from "@devws/contracts/task-values";
import { sendChange, type Outcome } from "../projects/send-change";
import { workspaceDenied } from "../projects/workspace-denied";
import { archiveNotice } from "../tasks/archive";
import type { TaskFields } from "../tasks/task-fields";
import { TASK_STATUS_LABELS } from "../tasks/task-labels";
import { isId, statuses, type Task } from "./query";

// Validate write results without loading the form schemas on the first page.
const MAX_TASK_REVISION = 2147483647;

export function canCreate(role: WorkspaceRole, team: boolean) {
  return role === "OWNER" || (team && role === "MEMBER");
}

export function permissions(task: Task, role: WorkspaceRole | undefined, userId: string) {
  const team = task.workspace.type === "TEAM";
  if (!role || !canCreate(role, team) || task.project.archived) return {};
  const archive = role === "OWNER" && task.revision < MAX_TASK_REVISION;
  if (task.archivedAt) return { archive };
  const mine = task.assignee?.userId === userId;
  return {
    archive,
    move: (role === "OWNER" || mine) && task.revision < MAX_TASK_REVISION,
    take: team && !task.assignee,
    release: team && mine,
    assign: team && role === "OWNER",
  };
}

export type Edit =
  | { kind: "archive"; task: Task }
  | { kind: "move"; task: Task; status: TaskStatus }
  | { kind: "take" | "release" | "assign"; task: Task; userId: string | null };
export type Creation = {
  kind: "create";
  expectedUserId: string;
  workspaceId: string;
  projectId: string;
  body: CreateTaskInput & TaskFields;
};
export type Write = Edit | Creation;
export type Saved = { message: string; id: string; href?: string; assigneeId?: string | null };

export function taskPath(workspace: string, project: string) {
  return "/workspaces/" + workspace + "/projects/" + project + "/tasks";
}

// Conflict responses have no reason code. Only report facts we can still verify.
async function conflict(write: Write, path: string, signal: AbortSignal): Promise<Outcome<Saved>> {
  const assignment = write.kind === "assign" && write.userId;
  const reason = "The server reported a conflict.";
  const fallback =
    reason + (assignment ? " This person may no longer be a member of the Team." : "");
  const refused = (message: string) => ({ kind: "refused", message }) as const;
  const project = path.slice(0, -"/tasks".length);
  try {
    for (const url of [project, ...(write.kind === "create" ? [] : [path + "/" + write.task.id])]) {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (response.status === 401) return { kind: "expired" };
      if (await workspaceDenied(response)) return { kind: "denied" };
      if (!response.ok) return refused(fallback);
      const { data } = await response.json();
      if (
        data.archivedAt &&
        (url === project || write.kind !== "archive" || !write.task.archivedAt)
      )
        return refused(url === project ? "This project is archived." : "This task is archived.");
      if (write.kind === "take" && data.assignee && data.assignee.userId !== write.userId)
        return refused("This task is assigned to another person.");
    }
    if (assignment) {
      const params = new URLSearchParams({ limit: "50" });
      for (;;) {
        const response = await fetch(
          "/api/v1/workspaces/" + write.task.workspace.id + "/members?" + params,
          { signal, cache: "no-store" },
        );
        if (response.status === 401) return { kind: "expired" };
        if (await workspaceDenied(response)) return { kind: "denied" };
        if (!response.ok) return refused(fallback);
        const { data, pagination } = await response.json();
        if (data.some((item: { userId: string }) => item.userId === assignment)) break;
        if (pagination.nextCursor === null)
          return refused("This person is no longer a member of the Team.");
        if (!pagination.nextCursor) return refused(fallback);
        params.set("cursor", pagination.nextCursor);
      }
    }
  } catch {
    return refused(fallback);
  }
  return refused(reason);
}

export function recoveryMessage(kind: Write["kind"], result: Outcome<Saved>) {
  if (result.kind === "unknown") return "We could not confirm the change.";
  if (result.kind !== "confirmed") return "The change was refused.";
  switch (kind) {
    case "create":
      return "The task was created.";
    case "move":
    case "archive":
      return result.message;
    case "assign":
    case "take":
    case "release":
      return "The assignment was saved.";
    default:
      return kind satisfies never;
  }
}

export function repeatMessage(result: Outcome<Saved>) {
  if (result.kind === "confirmed") return result.message;
  const reason =
    result.kind === "expired"
      ? "You are signed out."
      : result.kind === "denied"
        ? "Your workspace access changed."
        : result.kind === "unknown"
          ? "We could not confirm the repeat request."
          : result.message;
  return "The first request may already have created the task. " + reason;
}

export function writeTask(write: Write) {
  const collection =
    write.kind === "create"
      ? taskPath(write.workspaceId, write.projectId)
      : taskPath(write.task.workspace.id, write.task.project.id);
  const api = "/api/v1" + collection;
  const suffix =
    "userId" in write
      ? "/assignee"
      : write.kind === "move" && write.task.workspace.type === "TEAM"
        ? "/status"
        : "";
  const path = write.kind === "create" ? api : api + "/" + write.task.id + suffix;
  const body =
    write.kind === "create"
      ? write.body
      : "userId" in write
        ? { userId: write.userId }
        : write.kind === "move"
          ? { revision: write.task.revision, status: write.status }
          : { revision: write.task.revision, archive: !write.task.archivedAt };
  return sendChange<Saved>(
    path,
    write.kind === "create" ? "POST" : "PATCH",
    body,
    write.kind === "create"
      ? "We could not confirm that the task was created. Try again to send the same request."
      : "We could not confirm the change. Reload the tasks to see the result.",
    async (response, signal) => {
      if (response.status === 409) return conflict(write, api, signal);
      // A Member can lose an assignment without losing workspace access.
      if (response.status === 403)
        return { kind: "refused", message: "You do not have permission to make this change." };
      if (response.status === 400) {
        const error = (await response.json().catch(() => null))?.error;
        const field = error?.details?.[0]?.path?.[0];
        if (typeof field === "string" && write.kind === "create")
          return { kind: "refused", field, message: "Check the values and try again." };
      }
      if (!response.ok) return;
      const { data } = await response.json();
      if (write.kind === "archive") {
        const message = archiveNotice(write.task, data);
        if (message) return { kind: "confirmed", id: write.task.id, message };
        return;
      }
      if (write.kind === "create" || write.kind === "move") {
        const { id, revision, status }: { id: unknown; revision: number; status: TaskStatus } =
          data;
        if (
          !isId(id) ||
          !Number.isInteger(revision) ||
          revision < 0 ||
          revision > MAX_TASK_REVISION ||
          !statuses.includes(status)
        )
          return;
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
      if (saved !== null && (typeof saved?.name !== "string" || !isId(saved.userId))) return;
      return {
        kind: "confirmed",
        id: write.task.id,
        assigneeId: saved?.userId ?? null,
        message: saved ? "Assigned to " + saved.name + "." : "Task is unassigned.",
      };
    },
    write.kind === "create" ? write.expectedUserId : undefined,
  );
}
