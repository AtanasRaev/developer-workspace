import { z } from "zod";
import { GitHubRepositoryName, GitHubRepositoryState } from "./github-repositories";

export const GitHubLogin = z.string().regex(/^[A-Za-z0-9_-]{1,39}$/);
export const GitHubVisibility = z.enum(["public", "private", "internal"]);
const id = z.int().positive();
export const GitHubCandidate = z.object({
  repositoryId: id,
  name: GitHubRepositoryName,
  visibility: GitHubVisibility,
  role: z.enum(["write", "maintain", "admin"]),
  installationId: id,
  accountId: id,
  accountType: z.enum(["User", "Organization"]),
});
export type GitHubCandidate = z.infer<typeof GitHubCandidate>;
export const GITHUB_TEAM_SHARING = {
  version: 1,
  text: "All Members of this Team will see the pull requests, branches, commits, issues and CI status of this repository, even without access on GitHub. As the Owner, I confirm that I am allowed to share it.",
} as const;
const flowId = z.uuid();
export const GitHubFlowWrite = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start") }),
  z.strictObject({
    action: z.literal("choose"),
    repositoryId: id,
    flowId,
    sharing: z
      .strictObject({ confirmed: z.literal(true), version: z.literal(GITHUB_TEAM_SHARING.version) })
      .meta({ description: GITHUB_TEAM_SHARING.text })
      .optional(),
  }),
]);
export type GitHubFlowWrite = z.infer<typeof GitHubFlowWrite>;
export const GitHubFlowResult = z.union([
  z.object({ authorizeUrl: z.url() }),
  // Keep the existing choice receipt. GET github-repository returns capabilities.
  z.object({ state: GitHubRepositoryState.omit({ capabilities: true }) }),
]);
export const GitHubCallback = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(512).optional(),
  error: z.string().min(1).max(128).optional(),
});
export type GitHubCallback = z.infer<typeof GitHubCallback>;
const discoveryReason = z.enum(["provider", "limit", "suspended", "permissions", "below_write"]);
export const GitHubDiscovery = z.object({
  status: z.literal("choose"),
  githubUserId: id,
  githubLogin: GitHubLogin,
  candidates: z.array(GitHubCandidate).max(300),
  reason: discoveryReason.optional(),
  incomplete: z.boolean(),
  omittedBelowWrite: z.boolean(),
});
export const GitHubFlow = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("expired") }),
  z.object({
    status: z.literal("failed"),
    omittedBelowWrite: z.boolean().optional(),
    incomplete: z.boolean().optional(),
    reason: discoveryReason.or(z.enum(["denied", "authorization"])),
  }),
  z.object({ status: z.literal("install_required"), installUrl: z.url(), incomplete: z.boolean() }),
  GitHubDiscovery.extend({ flowId }),
]);
export type GitHubFlow = z.infer<typeof GitHubFlow>;
