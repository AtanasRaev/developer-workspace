import { z } from "zod";
import { isGitHubRepositoryName } from "./github-repository-values";

export const GitHubRepositoryName = z.string().max(140).refine(isGitHubRepositoryName);

const revision = z.int().min(0).max(2147483647);
const confirmation = z.string().regex(/^[a-f0-9]{64}$/);

export const GitHubRepositoryWrite = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), revision }),
  z.strictObject({ action: z.literal("connect"), revision, confirmation }),
  z.strictObject({ action: z.literal("check"), revision }),
  z.strictObject({ action: z.literal("disconnect"), revision }),
]);
export type GitHubRepositoryWrite = z.infer<typeof GitHubRepositoryWrite>;

export const GitHubRepositoryState = z.object({
  revision,
  canVerify: z.boolean(),
  status: z.enum(["disconnected", "verified", "access_lost", "binding_changed"]),
  name: GitHubRepositoryName.nullable(),
  url: z.string().max(159).nullable(),
  verifiedAt: z.iso.datetime().nullable(),
});
export type GitHubRepositoryState = z.infer<typeof GitHubRepositoryState>;

export const GitHubRepositoryResult = z.object({
  state: GitHubRepositoryState,
  preview: z.object({ name: GitHubRepositoryName, confirmation }).optional(),
});
export type GitHubRepositoryResult = z.infer<typeof GitHubRepositoryResult>;
