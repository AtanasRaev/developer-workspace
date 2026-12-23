import {
  CompletedTimerSessionItem,
  CompletedTimerSessionQuery,
  ProjectIdParams,
} from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listCompletedTimerSessions } from "@/modules/github-repositories/completed-sessions";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: ProjectIdParams,
  query: CompletedTimerSessionQuery,
  response: CompletedTimerSessionItem.array(),
  async handle({ principal, params, query }) {
    const { items, pagination, rights } = await listCompletedTimerSessions(
      principal,
      params.id,
      params.projectId,
      query,
    );
    return { data: items, pagination, rights };
  },
});

export const { POST, PATCH, PUT, DELETE, OPTIONS } = getOnlyRouteHandlers(route);
