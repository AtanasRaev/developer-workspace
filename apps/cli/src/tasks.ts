import {
  TASK_DESCRIPTION_MAX_CODE_POINTS,
  TASK_TITLE_MAX_LENGTH,
  TaskId,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPES,
} from "@devws/contracts/task-values";
import { field, requestJson } from "./api.ts";
import { CliError } from "./error.ts";
import type { Target } from "./state.ts";

type TasksCommand = { kind: "list"; cursor?: string } | { kind: "show"; id: string };
const pageLimit = 20;
const maxResponse = 64 * 1024;
const invalidResponse = "The task server did not return valid task data.";

function isCursor(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export function parseTasks(args: readonly string[]): TasksCommand {
  if (args.length === 0) return { kind: "list" };
  if (args.length === 2) {
    const [option, value] = args;
    if (option === "--cursor") {
      if (!isCursor(value)) throw new CliError("Specify a valid task page cursor.");
      return { kind: "list", cursor: value };
    }
    if (option === "show") {
      const taskId = TaskId.safeParse(value);
      if (!taskId.success) throw new CliError("Specify a valid task UUID.");
      return { kind: "show", id: taskId.data.toLowerCase() };
    }
  }
  throw new CliError("Use workspace tasks [--cursor <cursor>] or workspace tasks show <task-id>.");
}

function taskText(value: string, token: string) {
  return value
    .replaceAll(token, "[redacted]")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (character) => {
      return `\\u{${character.codePointAt(0)!.toString(16)}}`;
    });
}

function taskFields(value: unknown, token: string) {
  const id = TaskId.safeParse(field(value, "id"));
  const title = field(value, "title");
  const type = field(value, "type");
  const priority = field(value, "priority");
  const status = field(value, "status");
  if (
    !id.success ||
    typeof title !== "string" ||
    title.length === 0 ||
    title.length > TASK_TITLE_MAX_LENGTH ||
    !TASK_TYPES.some((allowed) => allowed === type) ||
    !TASK_PRIORITIES.some((allowed) => allowed === priority) ||
    !TASK_STATUSES.some((allowed) => allowed === status)
  ) {
    throw new CliError(invalidResponse);
  }
  return { id: id.data, title: taskText(title, token), type, priority, status };
}

function rejection(status: number, body: unknown) {
  const code = field(field(body, "error"), "code");
  if (status === 401 && code === "UNAUTHENTICATED") {
    return new CliError("The task token is invalid, expired, or revoked.");
  }
  if (status === 403 && code === "FORBIDDEN") {
    return new CliError("This token does not have task read permission for the mapped project.");
  }
  if (status === 404 && (code === "WORKSPACE_NOT_FOUND" || code === "NOT_FOUND")) {
    return new CliError("The mapped workspace, project, or task was not found.");
  }
  if (status === 400 && code === "VALIDATION_ERROR") {
    return new CliError("The task server rejected the request as invalid.");
  }
  return new CliError("The task server could not complete the request.");
}

function taskUrl(target: Target, taskId?: string) {
  const path = `/api/v1/workspaces/${target.workspace}/projects/${target.project}/tasks`;
  return new URL(taskId ? `${path}/${taskId}` : path, target.server);
}

async function taskResponse(url: URL, token: string) {
  const { status, body } = await requestJson(url, token, "task", maxResponse);
  if (status !== 200) throw rejection(status, body);
  return body;
}

async function taskPage(target: Target, token: string, limit: number, next?: string) {
  const url = taskUrl(target);
  url.searchParams.set("limit", String(limit));
  if (next !== undefined) url.searchParams.set("cursor", next);
  const body = await taskResponse(url, token);
  const data = field(body, "data");
  const cursor = field(field(body, "pagination"), "nextCursor");
  if (!Array.isArray(data) || data.length > limit || (cursor !== null && !isCursor(cursor))) {
    throw new CliError(invalidResponse);
  }
  return { tasks: data.map((item: unknown) => taskFields(item, token)), cursor };
}

export async function checkTaskToken(target: Target, token: string) {
  await taskPage(target, token, 1);
}

export async function readTasks(
  target: Target,
  token: string,
  command: TasksCommand,
  output: (message: string) => void,
  useSaved = false,
) {
  if (command.kind === "show") {
    const body = await taskResponse(taskUrl(target, command.id), token);
    const data = field(body, "data");
    const task = taskFields(data, token);
    const description = field(data, "description");
    if (
      task.id.toLowerCase() !== command.id ||
      (description !== null &&
        (typeof description !== "string" ||
          [...description].length > TASK_DESCRIPTION_MAX_CODE_POINTS))
    ) {
      throw new CliError(invalidResponse);
    }
    const lines = [
      `Task ${task.id}`,
      `Title: ${task.title}`,
      `Type: ${task.type}`,
      `Priority: ${task.priority}`,
      `Status: ${task.status}`,
      "Description:",
    ];
    if (description === null || description === "") lines.push("  No description.");
    else for (const line of description.split("\n")) lines.push(`  ${taskText(line, token)}`);
    output(lines.join("\n"));
    return;
  }

  const { tasks, cursor } = await taskPage(target, token, pageLimit, command.cursor);
  const rows = tasks.map(
    (task) => `${task.id}  ${task.type}  ${task.priority}  ${task.status}  ${task.title}`,
  );
  if (!rows.length) rows.push("No tasks on this page.");
  if (cursor !== null) {
    rows.push(`Next page: workspace tasks --cursor ${cursor}${useSaved ? " --saved" : ""}`);
  }
  output(rows.join("\n"));
}
