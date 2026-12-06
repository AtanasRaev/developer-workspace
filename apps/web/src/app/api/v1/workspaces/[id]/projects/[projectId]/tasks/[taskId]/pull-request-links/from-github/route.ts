import {
  CreateConnectedPullRequestLinkInput,
  ManualLinkItem,
  TaskIdParams,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createConnectedPullRequestLink } from "@/modules/manual-links";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/from-github";

export const POST = apiHandler({
  route,
  auth: true,
  params: TaskIdParams,
  body: CreateConnectedPullRequestLinkInput,
  response: ManualLinkItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await createConnectedPullRequestLink(
        principal,
        params.id,
        { projectId: params.projectId, taskId: params.taskId },
        body,
      ),
    };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
