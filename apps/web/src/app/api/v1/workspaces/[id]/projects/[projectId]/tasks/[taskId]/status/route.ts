import { TaskIdParams, TaskItem, UpdateTeamTaskStatusInput } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { updateTeamTaskStatus } from "@/modules/tasks";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/status";

export const PATCH = apiHandler({
  route,
  auth: true,
  params: TaskIdParams,
  body: UpdateTeamTaskStatusInput,
  maxBodyBytes: 128,
  response: TaskItem,
  async handle({ principal, params, body }) {
    return {
      data: await updateTeamTaskStatus(principal, params.id, params.projectId, params.taskId, body),
    };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "PATCH, OPTIONS",
);
