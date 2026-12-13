import { TaskIdParams, TaskItem, UpdateTaskInput } from "@devws/contracts";
import { TASK_WRITE_MAX_BODY_BYTES } from "@devws/contracts/task-values";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getTask, updateTask } from "@/modules/tasks";
import { authenticateTaskReadToken } from "@/modules/terminal-tokens";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateBearer: authenticateTaskReadToken,
  params: TaskIdParams,
  response: TaskItem,
  async handle({ principal, params }) {
    const { task } = await getTask(principal, params.id, params.projectId, params.taskId);
    return { data: task };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: TaskIdParams,
  body: UpdateTaskInput,
  maxBodyBytes: TASK_WRITE_MAX_BODY_BYTES,
  response: TaskItem,
  async handle({ principal, params, body }) {
    return { data: await updateTask(principal, params.id, params.projectId, params.taskId, body) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
