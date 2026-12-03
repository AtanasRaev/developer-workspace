import { TimerSnapshot, UpdateTimerInput, WorkspaceIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getProjectTimer, updateProjectTimer } from "@/modules/time-tracking/timer";

const route = "/api/v1/workspaces/[id]/timer";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  response: TimerSnapshot,
  async handle({ principal, params }) {
    return { data: await getProjectTimer(principal, params.id) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: UpdateTimerInput,
  response: TimerSnapshot,
  async handle({ principal, params, body }) {
    return { data: await updateProjectTimer(principal, params.id, body) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
