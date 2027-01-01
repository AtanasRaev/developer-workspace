import { ConnectionStatus, ConnectionStatusQuery } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readConnectionStatus } from "@/modules/connection-status";

const route = "/api/v1/connection-status";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  query: ConnectionStatusQuery,
  response: ConnectionStatus,
  async handle({ principal, query }) {
    return { data: await readConnectionStatus(principal, query.workspaceId) };
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
