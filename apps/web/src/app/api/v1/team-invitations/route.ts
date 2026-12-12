import {
  IncomingTeamInvitation,
  TeamInvitationAction,
  TeamInvitationResult,
} from "@devws/contracts";
import { z } from "zod";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  acceptTeamInvitation,
  listIncomingTeamInvitations,
} from "@/modules/workspaces/invitations";

const route = "/api/v1/team-invitations";

export const GET = apiHandler({
  route,
  auth: true,
  response: z.array(IncomingTeamInvitation),
  async handle({ principal }) {
    return { data: await listIncomingTeamInvitations(principal) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  body: TeamInvitationAction,
  response: TeamInvitationResult,
  async handle({ principal, body }) {
    return { data: await acceptTeamInvitation(principal, body.invitationId) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
