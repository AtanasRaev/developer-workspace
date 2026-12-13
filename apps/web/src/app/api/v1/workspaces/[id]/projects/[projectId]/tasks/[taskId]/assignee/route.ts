import { SetTeamTaskAssigneeInput, TaskIdParams, TeamTaskAssignmentResult } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { setTeamTaskAssignee } from "@/modules/tasks";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/assignee";

export const PATCH = apiHandler({
  route,
  auth: true,
  params: TaskIdParams,
  body: SetTeamTaskAssigneeInput,
  maxBodyBytes: 128,
  response: TeamTaskAssignmentResult,
  async handle({ principal, params, body }) {
    return {
      data: await setTeamTaskAssignee(principal, params.id, params.projectId, params.taskId, body),
    };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "PATCH, OPTIONS",
);
