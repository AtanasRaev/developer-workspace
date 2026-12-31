import { githubDestination } from "@/lib/api/github-destination";
import { TaskGitHubAttachmentParams, RemovedGitHubAttachment } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  openGitHubAttachment,
  removeGitHubAttachment,
} from "@/modules/github-repositories/attachments";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/github-attachments/[attachmentId]";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TaskGitHubAttachmentParams,
  async handle({ request, principal, params }) {
    const location = await openGitHubAttachment(
      principal,
      { workspaceId: params.id, projectId: params.projectId, taskId: params.taskId },
      params.attachmentId,
    );
    return githubDestination(request, location);
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TaskGitHubAttachmentParams,
  maxBodyBytes: 0,
  response: RemovedGitHubAttachment,
  async handle({ principal, params }) {
    return {
      data: await removeGitHubAttachment(
        principal,
        { workspaceId: params.id, projectId: params.projectId, taskId: params.taskId },
        params.attachmentId,
      ),
    };
  },
});

export const { POST, PUT, PATCH, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, DELETE",
);
