import { ClientItem, ListClientsQuery, SaveClientInput, WorkspaceIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createClient, listClientPage, listClients } from "@/modules/clients";

const route = "/api/v1/workspaces/[id]/clients";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: ListClientsQuery,
  response: ClientItem.array(),
  async handle({ principal, params, query }) {
    if (query.limit === undefined && query.cursor === undefined) {
      return { data: await listClients(principal, params.id) };
    }
    const { items, pagination } = await listClientPage(principal, params.id, query);
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: SaveClientInput,
  response: ClientItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createClient(principal, params.id, body.name) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
