import { z } from "zod";
import {
  GITHUB_BRANCH_MAX_PAGE,
  GITHUB_BRANCH_PAGE_SIZE,
  GITHUB_PULL_REQUEST_MAX_PAGE,
  GITHUB_PULL_REQUEST_PAGE_SIZE,
  githubPullRequestUrl,
  isGitHubBranchName,
  isGitHubRepositoryName,
} from "./github-repository-values";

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

const queryInteger = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})(?![\s\S])/)
  .transform(Number);

export const GitHubPullRequestQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_PULL_REQUEST_MAX_PAGE)).default(1),
});
export type GitHubPullRequestQuery = z.infer<typeof GitHubPullRequestQuery>;

export const GitHubPullRequestItem = z
  .object({
    number: z.int().positive(),
    title: z.string().min(1).max(256),
    draft: z.boolean(),
    url: z.string().max(181),
  })
  .refine(({ number, url }) => {
    const name = url.split("/").slice(3, 5).join("/");
    return githubPullRequestUrl(name, number) === url;
  });
export type GitHubPullRequestItem = z.infer<typeof GitHubPullRequestItem>;

export const GitHubPullRequestPage = z.object({
  items: GitHubPullRequestItem.array().max(GITHUB_PULL_REQUEST_PAGE_SIZE),
  hasNext: z.boolean(),
});
export type GitHubPullRequestPage = z.infer<typeof GitHubPullRequestPage>;

export const GitHubBranchQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_BRANCH_MAX_PAGE)).default(1),
});
export type GitHubBranchQuery = z.infer<typeof GitHubBranchQuery>;

export const GitHubBranchName = z.string().min(1).max(1024).refine(isGitHubBranchName);

export const GitHubBranchPage = z.object({
  names: GitHubBranchName.array().max(GITHUB_BRANCH_PAGE_SIZE),
  hasNext: z.boolean(),
  limitReached: z.boolean(),
});
export type GitHubBranchPage = z.infer<typeof GitHubBranchPage>;
