import { SetTimerDetailsInput, TimerSnapshot, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { setTimerDetails } from "@/modules/time-tracking/timer";

const route = "/api/v1/workspaces/[id]/timer/details";

export const PUT = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: SetTimerDetailsInput,
  response: TimerSnapshot,
  async handle({ principal, params, body }) {
    return { data: await setTimerDetails(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, POST, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PUT",
);
