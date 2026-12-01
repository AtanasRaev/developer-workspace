import { DEFAULT_PAGE_LIMIT, ListWorkspacesQuery, WorkspaceListItem } from "@devws/contracts";
import { z } from "zod";
import { decodeCursor } from "@/lib/api/cursor";
import { apiHandler } from "@/lib/api/handler";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

export const GET = apiHandler({
  route: "/api/v1/workspaces",
  auth: true,
  query: ListWorkspacesQuery,
  response: z.array(WorkspaceListItem),
  async handle({ principal, query }) {
    const page = await listWorkspacesForUser(principal, {
      limit: query.limit ?? DEFAULT_PAGE_LIMIT,
      after: query.cursor === undefined ? undefined : decodeCursor(query.cursor),
    });
    return { data: page.items, pagination: page.pagination };
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers("/api/v1/workspaces");
