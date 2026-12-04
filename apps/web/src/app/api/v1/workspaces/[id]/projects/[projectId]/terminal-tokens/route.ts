import {
  IssuedTerminalToken,
  ProjectIdParams,
  TerminalTokenList,
  TerminalTokenWriteInput,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { issueProjectTerminalToken, listProjectTerminalTokens } from "@/modules/terminal-tokens";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  response: TerminalTokenList,
  async handle({ principal, params }) {
    return { data: await listProjectTerminalTokens(principal, params.id, params.projectId) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: TerminalTokenWriteInput,
  response: IssuedTerminalToken,
  successStatus: 201,
  async handle({ principal, params }) {
    return { data: await issueProjectTerminalToken(principal, params.id, params.projectId) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
