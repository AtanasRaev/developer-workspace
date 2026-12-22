import {
  WorkStatusPreference,
  WorkStatusSettings,
  WorkStatusSharing,
  WorkspaceIdParams,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getWorkStatusSharing, setWorkStatusSharing } from "@/modules/workspaces/work-status";

const route = "/api/v1/workspaces/[id]/work-status";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  response: WorkStatusSettings,
  async handle({ principal, params }) {
    const { shareWorkStatus, shareWorkProject, membershipVersion } = await getWorkStatusSharing(
      principal,
      params.id,
    );
    return { data: { shareWorkStatus, shareWorkProject, membershipVersion } };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: WorkStatusPreference,
  response: WorkStatusSharing,
  async handle({ principal, params, body }) {
    return { data: await setWorkStatusSharing(principal, params.id, body) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, PATCH",
);
