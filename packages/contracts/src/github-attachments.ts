import { z } from "zod";
import { CompletedTimerSessionParams } from "./completed-timer-sessions";
import { GitHubBranchName, GitHubCommitSha, GitHubRepositoryName } from "./github-repositories";
import { isAttachmentBranchName } from "./github-repository-values";
import { TaskIdParams } from "./tasks";

export const GITHUB_ATTACHMENT_MAX_BODY_BYTES = 8192;
export const GITHUB_ATTACHMENT_LIMIT = 20;
const attachmentId = z.uuid();
export const TaskGitHubAttachmentParams = TaskIdParams.extend({ attachmentId });
export const CompletedSessionGitHubAttachmentParams = CompletedTimerSessionParams.extend({
  attachmentId,
});

const issue = z.strictObject({ kind: z.literal("ISSUE"), number: z.int().positive() });
const branch = z.strictObject({
  kind: z.literal("BRANCH"),
  name: GitHubBranchName.refine(isAttachmentBranchName),
});
const commit = z.strictObject({ kind: z.literal("COMMIT"), sha: GitHubCommitSha });
export const GitHubAttachmentTarget = z.discriminatedUnion("kind", [issue, branch, commit]);
export type GitHubAttachmentTarget = z.infer<typeof GitHubAttachmentTarget>;

const connectionRevision = z.int().nonnegative().max(2147483647);
const request = { creationKey: z.uuid(), connectionRevision };
export const CreateGitHubAttachmentInput = z.discriminatedUnion("kind", [
  issue.extend(request),
  branch.extend(request),
  commit.extend(request),
]);
export type CreateGitHubAttachmentInput = z.infer<typeof CreateGitHubAttachmentInput>;

const item = {
  id: attachmentId,
  repositoryName: GitHubRepositoryName,
  createdAt: z.iso.datetime(),
  canOpen: z.boolean(),
};
export const GitHubAttachmentList = z
  .discriminatedUnion("kind", [
    issue.extend(item),
    branch.extend({ ...item, initialTipSha: GitHubCommitSha }),
    commit.extend(item),
  ])
  .array()
  .max(GITHUB_ATTACHMENT_LIMIT);
export const GitHubAttachmentReceipt = z.object({ id: attachmentId, connectionRevision });
export const RemovedGitHubAttachment = z.object({ id: attachmentId });
