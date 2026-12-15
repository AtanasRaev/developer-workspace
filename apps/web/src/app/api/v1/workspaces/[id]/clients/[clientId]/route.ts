import { ClientIdParams, ClientItem, SaveClientInput } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { renameClient } from "@/modules/clients";

const route = "/api/v1/workspaces/[id]/clients/[clientId]";

export const PATCH = apiHandler({
  route,
  auth: true,
  params: ClientIdParams,
  body: SaveClientInput,
  response: ClientItem,
  async handle({ principal, params, body }) {
    return { data: await renameClient(principal, params.id, params.clientId, body.name) };
  },
});

export const { OPTIONS, GET, HEAD, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH",
);
