import {
  ListWorkspacesQuery,
  RemoveTeamMemberInput,
  RemoveTeamMemberResult,
  TeamMemberItem,
  TransferTeamOwnershipInput,
  TransferTeamOwnershipResult,
  WorkspaceIdParams,
} from "@devws/contracts";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  listTeamMembers,
  removeTeamMember,
  transferTeamOwnership,
} from "@/modules/workspaces/members";

const route = "/api/v1/workspaces/[id]/members";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: ListWorkspacesQuery,
  response: z.array(TeamMemberItem),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listTeamMembers(principal, params.id, query);
    return { data: items, pagination };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: RemoveTeamMemberInput,
  response: RemoveTeamMemberResult,
  async handle({ principal, params, body }) {
    return { data: await removeTeamMember(principal, params.id, body) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: TransferTeamOwnershipInput,
  response: TransferTeamOwnershipResult,
  async handle({ principal, params, body }) {
    return { data: await transferTeamOwnership(principal, params.id, body) };
  },
});

export const { OPTIONS, POST, PUT } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, PATCH, DELETE",
);
