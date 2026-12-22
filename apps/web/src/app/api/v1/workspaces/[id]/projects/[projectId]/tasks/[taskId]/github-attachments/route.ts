import {
  CreateGitHubAttachmentInput,
  GitHubAttachmentList,
  GitHubAttachmentReceipt,
  GITHUB_ATTACHMENT_MAX_BODY_BYTES,
  TaskIdParams,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  listGitHubAttachments,
  verifyAndCreateGitHubAttachment,
} from "@/modules/github-repositories/attachments";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/github-attachments";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TaskIdParams,
  response: GitHubAttachmentList,
  async handle({ principal, params }) {
    return {
      data: await listGitHubAttachments(principal, {
        workspaceId: params.id,
        projectId: params.projectId,
        taskId: params.taskId,
      }),
    };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TaskIdParams,
  body: CreateGitHubAttachmentInput,
  maxBodyBytes: GITHUB_ATTACHMENT_MAX_BODY_BYTES,
  response: GitHubAttachmentReceipt,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return {
      data: await verifyAndCreateGitHubAttachment(
        principal,
        { workspaceId: params.id, projectId: params.projectId, taskId: params.taskId },
        body,
      ),
    };
  },
});

export const { PUT, PATCH, DELETE, OPTIONS } = getRouteFallbackHandlers(route, "POST");
