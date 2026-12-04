import {
  TerminalStartResult,
  TerminalTimerQuery,
  TerminalTimerSnapshot,
  TimerSnapshot,
  UpdateTimerInput,
  WorkspaceIdParams,
} from "@devws/contracts";
import { z } from "zod";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler, apiQuery } from "@/lib/api/handler";
import { authenticateTerminalToken } from "@/modules/terminal-tokens";
import {
  getProjectTimer,
  getTerminalProjectTimer,
  startTerminalProjectTimer,
  updateProjectTimer,
} from "@/modules/time-tracking/timer";

const route = "/api/v1/workspaces/[id]/timer";
const readTerminalQuery = apiQuery(TerminalTimerQuery);

export const GET = apiHandler({
  route,
  auth: true,
  authenticateBearer: authenticateTerminalToken,
  params: WorkspaceIdParams,
  response: z.union([TimerSnapshot, TerminalTimerSnapshot]),
  async handle({ principal, params, request }) {
    const data =
      principal.authMethod === "token"
        ? await getTerminalProjectTimer(principal, params.id, readTerminalQuery(request).projectId)
        : await getProjectTimer(principal, params.id);
    return { data };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  authenticateBearer: authenticateTerminalToken,
  params: WorkspaceIdParams,
  body: UpdateTimerInput,
  response: z.union([TimerSnapshot, TerminalStartResult]),
  async handle({ principal, params, body }) {
    const data =
      principal.authMethod === "token"
        ? await startTerminalProjectTimer(principal, params.id, body)
        : await updateProjectTimer(principal, params.id, body);
    return { data };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
