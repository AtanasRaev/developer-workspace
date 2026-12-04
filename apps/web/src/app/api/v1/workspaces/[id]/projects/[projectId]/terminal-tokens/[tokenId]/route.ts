import { ProjectIdParams, TerminalTokenSummary, TerminalTokenWriteInput } from "@devws/contracts";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { revokeProjectTerminalToken } from "@/modules/terminal-tokens";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/[tokenId]";

export const DELETE = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams.extend({ tokenId: z.uuid() }),
  body: TerminalTokenWriteInput,
  response: TerminalTokenSummary,
  async handle({ principal, params }) {
    return {
      data: await revokeProjectTerminalToken(
        principal,
        params.id,
        params.projectId,
        params.tokenId,
      ),
    };
  },
});

export const { OPTIONS, GET, HEAD, POST, PUT, PATCH } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, DELETE",
);
