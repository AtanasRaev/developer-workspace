import { z } from "zod";
import { ManualLinkRevision } from "./manual-link-values";
import { TaskStatus, TaskTitle } from "./task-values";
import { GitContext } from "./terminal";
import {
  GITHUB_BRANCH_MAX_PAGE,
  GITHUB_BRANCH_PAGE_SIZE,
  GITHUB_CI_STATUS_MAX_COMMITS,
  GITHUB_COMMIT_MAX_PAGE,
  GITHUB_COMMIT_PAGE_SIZE,
  GITHUB_COMMIT_SUBJECT_LIMIT,
  GITHUB_ISSUE_MAX_PAGE,
  GITHUB_ISSUE_PAGE_SIZE,
  GITHUB_ISSUE_TITLE_LIMIT,
  GITHUB_PULL_REQUEST_MAX_PAGE,
  GITHUB_PULL_REQUEST_PAGE_SIZE,
  githubIssueUrl,
  githubPullRequestUrl,
  githubCommitUrl,
  isAttachmentBranchName,
  isGitHubBranchName,
  isGitHubCommitSha,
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

const availability = z.enum(["available", "permission_missing", "unknown"]);
export const GitHubRepositoryState = z.object({
  capabilities: z
    .object({
      canCheck: z.boolean(),
      pullRequests: availability,
      branches: availability,
      commits: availability,
      issues: availability,
      ci: availability,
    })
    .optional(),
  lossReason: z
    .enum([
      "installation_removed",
      "installation_suspended",
      "repository_removed",
      "repository_deleted",
      "repository_transferred",
      "visibility_changed",
      "role_lost",
      "owner_changed",
      "access_denied",
    ])
    .nullable()
    .optional(),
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
  state: z.enum(["open", "closed", "all"]).optional(),
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_PULL_REQUEST_MAX_PAGE)).default(1),
});
export type GitHubPullRequestQuery = z.infer<typeof GitHubPullRequestQuery>;

const actor = z.object({
  type: z.enum(["user", "bot"]),
  login: z.string().min(1).max(100),
});
const reviewer = actor.extend({
  type: z.enum(["user", "bot", "team"]),
  requested: z.boolean(),
  result: z.enum(["APPROVED", "CHANGES_REQUESTED", "DISMISSED", "COMMENTED", "PENDING"]).nullable(),
});
const label = z.object({
  name: z
    .string()
    .min(1)
    .max(GITHUB_ISSUE_TITLE_LIMIT * 2),
  color: z
    .string()
    .regex(/^[a-fA-F0-9]{6}$/)
    .nullable(),
});

export const GitHubCommitSha = z.string().length(40).refine(isGitHubCommitSha);

export const GITHUB_LINKED_WORK_LIMIT = 5;
const link = { id: z.uuid(), linkId: z.uuid(), canRemove: z.boolean() };
const linkedTask = z.object({
  ...link,
  title: TaskTitle,
  status: TaskStatus,
  archived: z.boolean(),
});
const linkedWork = z.object({
  tasks: linkedTask.array().max(GITHUB_LINKED_WORK_LIMIT),
  hasMoreTasks: z.boolean(),
  sessions: z
    .object({ ...link, stoppedAt: z.iso.datetime(), gitContext: GitContext.nullable() })
    .array()
    .max(GITHUB_LINKED_WORK_LIMIT),
  hasMoreSessions: z.boolean(),
});
export type GitHubLinkedWork = z.infer<typeof linkedWork>;
const dates = { createdAt: z.iso.datetime().nullable(), updatedAt: z.iso.datetime().nullable() };
const branchRef = z.string().min(1).max(1024).refine(isAttachmentBranchName).nullable();

export const GitHubPullRequestItem = z
  .object({
    number: z.int().positive(),
    title: z.string().min(1).max(256),
    draft: z.boolean(),
    state: z.enum(["open", "closed", "merged"]),
    mergedAt: z.iso.datetime().nullable(),
    closedAt: z.iso.datetime().nullable(),
    linkedWork: linkedWork.extend({
      tasks: linkedTask
        .extend({ revision: ManualLinkRevision })
        .array()
        .max(GITHUB_LINKED_WORK_LIMIT),
    }),
    ...dates,
    headBranch: branchRef,
    baseBranch: branchRef,
    isFork: z.boolean().nullable(),
    headSha: GitHubCommitSha.nullable(),
    author: actor.nullable(),
    labels: label.array().max(10),
    labelCount: z.int().nonnegative(),
    reviewers: reviewer.array().max(10),
    reviewerCount: z.int().nonnegative(),
    review: z
      .object({
        decision: z.enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]).nullable(),
        approvals: z.int().nonnegative(),
        changesRequested: z.int().nonnegative(),
        totalCount: z.int().nonnegative(),
      })
      .nullable(),
    url: z.string().max(181),
  })
  .refine(({ number, url }) => {
    const name = url.split("/").slice(3, 5).join("/");
    return githubPullRequestUrl(name, number) === url;
  });
export type GitHubPullRequestItem = z.infer<typeof GitHubPullRequestItem>;

export const GitHubPullRequestPage = z.object({
  reviews: z.enum(["available", "unavailable"]),
  items: GitHubPullRequestItem.array().max(GITHUB_PULL_REQUEST_PAGE_SIZE),
  hasNext: z.boolean(),
  limitReached: z.boolean(),
});
export type GitHubPullRequestPage = z.infer<typeof GitHubPullRequestPage>;

export const GitHubBranchQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_BRANCH_MAX_PAGE)).default(1),
});
export type GitHubBranchQuery = z.infer<typeof GitHubBranchQuery>;

export const GitHubBranchName = z.string().min(1).max(1024).refine(isGitHubBranchName);

export const GitHubCommitQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_COMMIT_MAX_PAGE)).default(1),
  // GitHub resolves this value as a revision. Refuse syntax that no branch name can have:
  // Git revision operators, a full object ID and the refs/ prefix.
  branch: GitHubBranchName.refine(
    (name) => !/[ ~^:?*[\\]|\.\.|@\{|^refs\/|^[a-fA-F\d]{40}$/.test(name),
  ).optional(),
});
export type GitHubCommitQuery = z.infer<typeof GitHubCommitQuery>;

const GitHubCommitItem = z
  .object({
    sha: GitHubCommitSha,
    subject: z.string().max(GITHUB_COMMIT_SUBJECT_LIMIT * 2),
    committedAt: z.iso.datetime(),
    author: actor.nullable(),
    url: z.string().max(207),
  })
  .refine(({ sha, url }) => {
    const name = url.split("/").slice(3, 5).join("/");
    return githubCommitUrl(name, sha) === url;
  });

export const GitHubCommitPage = z.object({
  items: GitHubCommitItem.safeExtend({ linkedWork }).array().max(GITHUB_COMMIT_PAGE_SIZE),
  hasNext: z.boolean(),
  limitReached: z.boolean(),
});
export type GitHubCommitPage = z.infer<typeof GitHubCommitPage>;

export const GitHubBranchPage = z.object({
  names: GitHubBranchName.array().max(GITHUB_BRANCH_PAGE_SIZE),
  items: z
    .object({
      name: GitHubBranchName,
      linkedWork,
      isDefault: z.boolean().nullable(),
      lastCommit: GitHubCommitItem.nullable(),
      comparison: z
        .object({ aheadBy: z.int().nonnegative(), behindBy: z.int().nonnegative() })
        .nullable(),
    })
    .array()
    .max(GITHUB_BRANCH_PAGE_SIZE),
  details: z.enum(["available", "unavailable"]),
  hasNext: z.boolean(),
  limitReached: z.boolean(),
});
export type GitHubBranchPage = z.infer<typeof GitHubBranchPage>;

export const GitHubIssueQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  page: queryInteger.pipe(z.int().min(1).max(GITHUB_ISSUE_MAX_PAGE)).default(1),
});
export type GitHubIssueQuery = z.infer<typeof GitHubIssueQuery>;

const GitHubIssueItem = z
  .object({
    number: z.int().positive(),
    title: z
      .string()
      .min(1)
      .max(GITHUB_ISSUE_TITLE_LIMIT * 2),
    state: z.enum(["open", "closed"]),
    labels: label.array().max(10),
    labelCount: z.int().nonnegative(),
    linkedWork,
    ...dates,
    author: actor.nullable(),
    assignees: actor.array().max(10),
    assigneeCount: z.int().nonnegative(),
    url: z.string().max(184),
  })
  .refine(({ number, url }) => {
    const name = url.split("/").slice(3, 5).join("/");
    return githubIssueUrl(name, number) === url;
  });

export const GitHubIssuePage = z.object({
  items: GitHubIssueItem.array().max(GITHUB_ISSUE_PAGE_SIZE),
  filteredPullRequests: z.int().min(0).max(GITHUB_ISSUE_PAGE_SIZE),
  hasNext: z.boolean(),
  limitReached: z.boolean(),
});
export type GitHubIssuePage = z.infer<typeof GitHubIssuePage>;

export const GitHubCiStatusQuery = z.strictObject({
  revision: queryInteger.pipe(revision),
  // One comma list, because the API refuses a repeated parameter.
  sha: z
    .string()
    .max(GITHUB_CI_STATUS_MAX_COMMITS * 41 - 1)
    .transform((list) => list.split(","))
    .pipe(GitHubCommitSha.array().refine((list) => new Set(list).size === list.length)),
});
export type GitHubCiStatusQuery = z.infer<typeof GitHubCiStatusQuery>;

const count = z.int().nonnegative();
export const GitHubCiStatus = z.object({
  status: z.enum(["available", "unavailable"]),
  items: z
    .object({
      sha: GitHubCommitSha,
      ci: z
        .object({
          state: z.enum(["none", "pending", "success", "failure", "error"]),
          counts: z
            .object({
              total: count,
              passed: count,
              failed: count,
              pending: count,
              skippedOrNeutral: count,
            })
            .nullable(),
        })
        .nullable(),
    })
    .array()
    .max(GITHUB_CI_STATUS_MAX_COMMITS),
});
export type GitHubCiStatus = z.infer<typeof GitHubCiStatus>;
