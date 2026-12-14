import { z } from "zod";
import { GitHubRepositoryName } from "./github-repositories";
import { ProjectIdParams } from "./projects";
import { GitContext } from "./terminal";

export const CompletedTimerSessionQuery = z.strictObject({
  cursor: z.base64url().max(64).optional(),
});
export type CompletedTimerSessionQuery = z.infer<typeof CompletedTimerSessionQuery>;

export const CompletedTimerSessionParams = ProjectIdParams.extend({ sessionId: z.uuid() });

export const CompletedSessionAssociationParams = CompletedTimerSessionParams.extend({
  associationId: z.uuid(),
});

export const CompletedTimerSessionItem = z.object({
  id: z.uuid(),
  stoppedAt: z.iso.datetime(),
  gitContext: GitContext.nullable(),
  pullRequest: z
    .object({
      id: z.uuid(),
      repositoryName: GitHubRepositoryName,
      number: z.int().positive(),
      canOpen: z.boolean(),
      mergedAt: z.iso.datetime().nullable(),
      mergeStatus: z.enum(["merged", "pending", "delayed"]).nullable(),
    })
    .nullable(),
});
export type CompletedTimerSessionItem = z.infer<typeof CompletedTimerSessionItem>;

export const CompletedSessionAssociationResult = z.object({
  id: z.uuid(),
  revision: z.int().min(0).max(2147483647),
});

export const RemoveCompletedSessionAssociation = z.strictObject({ associationId: z.uuid() });
