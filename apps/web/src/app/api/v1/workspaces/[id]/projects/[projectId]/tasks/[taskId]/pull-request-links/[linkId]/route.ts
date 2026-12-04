import {
  ManualLinkItem,
  RemoveManualLinkInput,
  RemovedManualLink,
  PullRequestLinkIdParams,
  UpdatePullRequestLinkInput,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { removeManualLink, updateManualLink } from "@/modules/manual-links";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/[linkId]";

export const PATCH = apiHandler({
  route,
  auth: true,
  params: PullRequestLinkIdParams,
  body: UpdatePullRequestLinkInput,
  response: ManualLinkItem,
  async handle({ principal, params, body }) {
    return {
      data: await updateManualLink(
        principal,
        params.id,
        { projectId: params.projectId, taskId: params.taskId },
        params.linkId,
        body,
      ),
    };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: PullRequestLinkIdParams,
  body: RemoveManualLinkInput,
  response: RemovedManualLink,
  async handle({ principal, params, body }) {
    return {
      data: await removeManualLink(
        principal,
        params.id,
        { projectId: params.projectId, taskId: params.taskId },
        params.linkId,
        body.revision,
      ),
    };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH, DELETE",
);
