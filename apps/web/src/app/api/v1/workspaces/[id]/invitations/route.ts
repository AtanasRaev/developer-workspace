import {
  IssueTeamInvitation,
  OutgoingTeamInvitation,
  TeamInvitationAction,
  TeamInvitationResult,
  WorkspaceIdParams,
} from "@devws/contracts";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  issueTeamInvitation,
  listOutgoingTeamInvitations,
  revokeTeamInvitation,
} from "@/modules/workspaces/invitations";

const route = "/api/v1/workspaces/[id]/invitations";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  response: z.array(OutgoingTeamInvitation),
  async handle({ principal, params }) {
    return { data: await listOutgoingTeamInvitations(principal, params.id) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: IssueTeamInvitation,
  response: TeamInvitationResult,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await issueTeamInvitation(principal, params.id, body.email) };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: TeamInvitationAction,
  response: TeamInvitationResult,
  async handle({ principal, params, body }) {
    return { data: await revokeTeamInvitation(principal, params.id, body.invitationId) };
  },
});

export const { OPTIONS, PUT, PATCH } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, POST, DELETE",
);
