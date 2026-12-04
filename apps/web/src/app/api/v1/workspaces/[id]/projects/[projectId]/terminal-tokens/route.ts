import {
  IssuedTerminalToken,
  ProjectIdParams,
  TerminalTokenList,
  TerminalTokenIssueInput,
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
  body: TerminalTokenIssueInput,
  response: IssuedTerminalToken,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await issueProjectTerminalToken(principal, params.id, params.projectId, body.control),
    };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
