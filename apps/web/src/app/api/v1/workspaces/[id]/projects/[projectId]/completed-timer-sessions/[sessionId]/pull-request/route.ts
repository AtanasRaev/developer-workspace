import {
  CompletedSessionAssociationResult,
  CompletedTimerSessionParams,
  CreateConnectedPullRequestLinkInput,
  RemoveCompletedSessionAssociation,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  createCompletedSessionAssociation,
  removeCompletedSessionAssociation,
} from "@/modules/github-repositories/completed-sessions";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/pull-request";

export const POST = apiHandler({
  route,
  auth: true,
  params: CompletedTimerSessionParams,
  body: CreateConnectedPullRequestLinkInput,
  response: CompletedSessionAssociationResult,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await createCompletedSessionAssociation(
        principal,
        params.id,
        params.projectId,
        params.sessionId,
        body,
      ),
    };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: CompletedTimerSessionParams,
  body: RemoveCompletedSessionAssociation,
  response: CompletedSessionAssociationResult,
  async handle({ principal, params, body }) {
    return {
      data: await removeCompletedSessionAssociation(
        principal,
        params.id,
        params.projectId,
        params.sessionId,
        body.associationId,
      ),
    };
  },
});

export const { GET, HEAD, PATCH, PUT, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "POST, DELETE, OPTIONS",
);
