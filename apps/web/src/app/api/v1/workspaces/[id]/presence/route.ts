import {
  PresenceActivity,
  PresencePreference,
  PresenceSharing,
  WorkspaceIdParams,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  getTeamPresencePreference,
  recordTeamPresence,
  setTeamPresencePreference,
} from "@/modules/workspaces/presence";

const route = "/api/v1/workspaces/[id]/presence";

export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: WorkspaceIdParams,
  response: PresencePreference,
  async handle({ principal, params }) {
    const { shareOnlinePresence, membershipVersion } = await getTeamPresencePreference(
      principal,
      params.id,
    );
    return { data: { shareOnlinePresence, membershipVersion } };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: WorkspaceIdParams,
  body: PresencePreference,
  response: PresenceSharing,
  async handle({ principal, params, body }) {
    return { data: await setTeamPresencePreference(principal, params.id, body) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params: WorkspaceIdParams,
  body: PresenceActivity,
  async handle({ principal, params, body }) {
    await recordTeamPresence(principal, params.id, body);
    return new Response(null, { status: 204 });
  },
});

export const { OPTIONS, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, PATCH, POST",
);
