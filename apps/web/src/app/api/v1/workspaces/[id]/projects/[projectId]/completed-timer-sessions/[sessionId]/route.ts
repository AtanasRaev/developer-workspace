import {
  CompletedTimerSessionDetail,
  WrittenCompletedTimerSession,
  CompletedTimerSessionParams,
  UpdateCompletedTimerSessionInput,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  getCompletedTimerSession,
  updateCompletedTimerSession,
} from "@/modules/time-tracking/completed-session";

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

export const PATCH = apiHandler({
  route,
  auth: true,
  params: CompletedTimerSessionParams,
  body: UpdateCompletedTimerSessionInput,
  response: WrittenCompletedTimerSession,
  async handle({ principal, params, body }) {
    return {
      data: await updateCompletedTimerSession(
        principal,
        params.id,
        params.projectId,
        params.sessionId,
        body,
      ),
    };
  },
});

export const { POST, PUT, DELETE, OPTIONS } = getRouteFallbackHandlers(route, "PATCH");
