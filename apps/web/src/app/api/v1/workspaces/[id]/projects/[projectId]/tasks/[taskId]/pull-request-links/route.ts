import { CreatePullRequestLinkInput, ManualLinkItem, TaskIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createManualLink, listPullRequestLinks } from "@/modules/manual-links";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TaskIdParams,
  response: ManualLinkItem.array(),
  async handle({ principal, params }) {
    return {
      data: await listPullRequestLinks(principal, params.id, params.projectId, params.taskId),
    };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: TaskIdParams,
  body: CreatePullRequestLinkInput,
  response: ManualLinkItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await createManualLink(
        principal,
        params.id,
        { projectId: params.projectId, taskId: params.taskId },
        body,
      ),
    };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
