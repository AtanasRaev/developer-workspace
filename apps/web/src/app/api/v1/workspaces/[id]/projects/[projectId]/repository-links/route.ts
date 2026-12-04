import { CreateRepositoryLinkInput, ManualLinkItem, ProjectIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createManualLink, listRepositoryLinks } from "@/modules/manual-links";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/repository-links";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  response: ManualLinkItem.array(),
  async handle({ principal, params }) {
    return { data: await listRepositoryLinks(principal, params.id, params.projectId) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: CreateRepositoryLinkInput,
  response: ManualLinkItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await createManualLink(principal, params.id, { projectId: params.projectId }, body),
    };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
