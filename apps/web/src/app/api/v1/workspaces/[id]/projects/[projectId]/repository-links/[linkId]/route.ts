import {
  ManualLinkItem,
  RemoveManualLinkInput,
  RemovedManualLink,
  RepositoryLinkIdParams,
  UpdateRepositoryLinkInput,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { removeManualLink, updateManualLink } from "@/modules/manual-links";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/repository-links/[linkId]";

export const PATCH = apiHandler({
  route,
  auth: true,
  params: RepositoryLinkIdParams,
  body: UpdateRepositoryLinkInput,
  response: ManualLinkItem,
  async handle({ principal, params, body }) {
    return {
      data: await updateManualLink(
        principal,
        params.id,
        { projectId: params.projectId },
        params.linkId,
        body,
      ),
    };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: RepositoryLinkIdParams,
  body: RemoveManualLinkInput,
  response: RemovedManualLink,
  async handle({ principal, params, body }) {
    return {
      data: await removeManualLink(
        principal,
        params.id,
        { projectId: params.projectId },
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
