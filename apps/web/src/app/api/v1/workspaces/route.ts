import {
  CreateTeamWorkspaceInput,
  DEFAULT_PAGE_LIMIT,
  ListWorkspacesQuery,
  WorkspaceDetail,
  WorkspaceListItem,
} from "@devws/contracts";
import { z } from "zod";
import { decodeCursor } from "@/lib/api/cursor";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createTeamWorkspace } from "@/modules/workspaces/create-team";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

const route = "/api/v1/workspaces";

export const GET = apiHandler({
  route,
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

export const POST = apiHandler({
  route,
  auth: true,
  body: CreateTeamWorkspaceInput,
  response: WorkspaceDetail,
  successStatus: 201,
  async handle({ principal, body }) {
    return { data: await createTeamWorkspace(principal, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
