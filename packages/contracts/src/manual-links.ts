import { z } from "zod";
import {
  MANUAL_LINK_LABEL_MAX_LENGTH,
  MANUAL_LINK_URL_MAX_LENGTH,
  ManualLinkId,
  ManualLinkLabel,
  ManualLinkRevision,
  PullRequestLinkUrl,
  RepositoryLinkUrl,
} from "./manual-link-values";
import { ProjectIdParams } from "./projects";
import { TaskIdParams } from "./tasks";

export const RepositoryLinkIdParams = ProjectIdParams.extend({ linkId: ManualLinkId });
export const PullRequestLinkIdParams = TaskIdParams.extend({ linkId: ManualLinkId });

export const GitHubItemRights = z.object({ canAdd: z.boolean(), canRemove: z.boolean() });
export const ManualLinkItem = z.object({
  id: ManualLinkId,
  url: z.string().max(MANUAL_LINK_URL_MAX_LENGTH),
  label: z.string().max(MANUAL_LINK_LABEL_MAX_LENGTH).nullable(),
  revision: ManualLinkRevision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ManualLinkItem = z.infer<typeof ManualLinkItem>;

const label = ManualLinkLabel.nullable().optional();
const creationKey = z.uuid();

export const CreateRepositoryLinkInput = z.strictObject({
  url: RepositoryLinkUrl,
  label,
  creationKey,
});
export type CreateRepositoryLinkInput = z.infer<typeof CreateRepositoryLinkInput>;

export const CreatePullRequestLinkInput = z.strictObject({
  url: PullRequestLinkUrl,
  label,
  creationKey,
});
export type CreatePullRequestLinkInput = z.infer<typeof CreatePullRequestLinkInput>;

export const CreateConnectedPullRequestLinkInput = z.strictObject({
  number: z.int().positive(),
  connectionRevision: z.int().min(0).max(2147483647),
  creationKey,
});
export type CreateConnectedPullRequestLinkInput = z.infer<
  typeof CreateConnectedPullRequestLinkInput
>;

export const UpdateRepositoryLinkInput = z.strictObject({
  url: RepositoryLinkUrl,
  label,
  revision: ManualLinkRevision,
});
export type UpdateRepositoryLinkInput = z.infer<typeof UpdateRepositoryLinkInput>;

export const UpdatePullRequestLinkInput = z.strictObject({
  url: PullRequestLinkUrl,
  label,
  revision: ManualLinkRevision,
});
export type UpdatePullRequestLinkInput = z.infer<typeof UpdatePullRequestLinkInput>;

export const RemoveManualLinkInput = z.strictObject({ revision: ManualLinkRevision });
export type RemoveManualLinkInput = z.infer<typeof RemoveManualLinkInput>;

export const RemovedManualLink = z.object({ id: ManualLinkId, revision: ManualLinkRevision });
export type RemovedManualLink = z.infer<typeof RemovedManualLink>;
