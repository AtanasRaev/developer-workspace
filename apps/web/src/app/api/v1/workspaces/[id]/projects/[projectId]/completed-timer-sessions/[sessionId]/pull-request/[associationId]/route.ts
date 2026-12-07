import { CompletedSessionAssociationParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { resolveCompletedSessionPullRequest } from "@/modules/github-repositories/completed-sessions";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/pull-request/[associationId]";

export const GET = apiHandler({
  route,
  auth: true,
  params: CompletedSessionAssociationParams,
  async handle({ principal, params }) {
    const url = await resolveCompletedSessionPullRequest(
      principal,
      params.id,
      params.projectId,
      params.sessionId,
      params.associationId,
    );
    return new Response(null, {
      status: 303,
      headers: { location: url, "referrer-policy": "no-referrer" },
    });
  },
});

export const { POST, PATCH, PUT, DELETE, OPTIONS } = getOnlyRouteHandlers(route);
