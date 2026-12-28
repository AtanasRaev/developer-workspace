import { LastActivePreference, LastActiveSharing, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  getTeamPresencePreference,
  setTeamLastActivePreference,
} from "@/modules/workspaces/presence";

const route = "/api/v1/workspaces/[id]/last-active";

export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: WorkspaceIdParams,
  response: LastActivePreference,
  async handle({ principal, params }) {
    const { shareLastActive, membershipVersion } = await getTeamPresencePreference(
      principal,
      params.id,
    );
    return { data: { shareLastActive, membershipVersion } };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: WorkspaceIdParams,
  body: LastActivePreference,
  response: LastActiveSharing,
  async handle({ principal, params, body }) {
    return { data: await setTeamLastActivePreference(principal, params.id, body) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, PATCH",
);
