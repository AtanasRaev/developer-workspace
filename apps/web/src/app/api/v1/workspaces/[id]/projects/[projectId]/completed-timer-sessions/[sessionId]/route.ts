import { CompletedTimerSessionDetail, CompletedTimerSessionParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getCompletedTimerSession } from "@/modules/time-tracking/completed-session";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: CompletedTimerSessionParams,
  response: CompletedTimerSessionDetail,
  async handle({ principal, params }) {
    return {
      data: await getCompletedTimerSession(
        principal,
        params.id,
        params.projectId,
        params.sessionId,
      ),
    };
  },
});

export const { POST, PATCH, PUT, DELETE, OPTIONS } = getOnlyRouteHandlers(route);
