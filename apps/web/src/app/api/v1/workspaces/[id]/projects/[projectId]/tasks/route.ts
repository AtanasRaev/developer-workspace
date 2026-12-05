import {
  CreateTaskInput,
  ListTasksQuery,
  ProjectIdParams,
  TaskItem,
  TaskListItem,
} from "@devws/contracts";
import { TASK_WRITE_MAX_BODY_BYTES } from "@devws/contracts/task-values";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createTask, listTasks } from "@/modules/tasks";
import { authenticateTaskReadToken } from "@/modules/terminal-tokens";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateBearer: authenticateTaskReadToken,
  params: ProjectIdParams,
  query: ListTasksQuery,
  response: TaskListItem.array(),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listTasks(principal, params.id, params.projectId, query);
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: CreateTaskInput,
  maxBodyBytes: TASK_WRITE_MAX_BODY_BYTES,
  response: TaskItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createTask(principal, params.id, params.projectId, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
