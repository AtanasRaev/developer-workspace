import { visible, visibleBranch } from "./display";
import type {
  GitHubBranchPage,
  GitHubCommitPage,
  GitHubIssuePage,
  GitHubPullRequestItem,
  GitHubCiStatus,
  GitHubAttachmentTarget,
} from "@devws/contracts";
import {
  writableRepositoryOwner,
  githubCommitUrl,
  githubIssueUrl,
  githubPullRequestUrl,
  isGitHubBranchName,
  isAttachmentBranchName,
  GITHUB_CI_STATUS_MAX_COMMITS,
  GITHUB_PULL_REQUEST_MAX_PAGE,
} from "@devws/contracts/github-repository-values";

export const views = {
  "pull-requests": "Pull requests",
  commits: "Commits",
  branches: "Branches",
  issues: "Issues",
};
export type View = keyof typeof views;
export type Row =
  | GitHubPullRequestItem
  | GitHubCommitPage["items"][number]
  | GitHubBranchPage["items"][number]
  | GitHubIssuePage["items"][number];
export type CI = GitHubCiStatus["items"][number]["ci"];
export type List = {
  items: Row[];
  hasNext: boolean;
  limitReached: boolean;
  filteredPullRequests?: number;
  reviews?: string;
  details?: string;
};

export function commitBranch(name: string | null) {
  return isGitHubBranchName(name) && !/[ ~^:?*[\\]|\.\.|@\{|^refs\/|^[a-fA-F\d]{40}$/.test(name)
    ? name
    : "";
}
export function readView(params: URLSearchParams) {
  const single = (key: string) => (params.getAll(key).length === 1 ? params.get(key) : null);
  const raw = single("view");
  const view = raw && Object.hasOwn(views, raw) ? (raw as View) : "pull-requests";
  const filter = single("state");
  const state =
    view === "pull-requests" && (filter === "closed" || filter === "all") ? filter : "open";
  const n = single("page") ?? "";
  const page = /^[1-9]\d?$/.test(n) && Number(n) <= GITHUB_PULL_REQUEST_MAX_PAGE ? Number(n) : 1;
  const branch = view === "commits" ? commitBranch(single("branch")) : "";
  return { view, page, state, branch };
}
export function query(
  { view, page = 1, state, branch }: Partial<ReturnType<typeof readView>> & { view: View },
  revision?: number,
) {
  const params = new URLSearchParams(
    revision === undefined ? { view } : { revision: String(revision) },
  );
  params.set("page", String(page));
  if (view === "pull-requests") params.set("state", state ?? "open");
  if (view === "commits" && branch) params.set("branch", branch);
  return params.toString();
}
export function sha(row: Row) {
  return "sha" in row
    ? row.sha
    : "headSha" in row
      ? row.headSha
      : "lastCommit" in row
        ? row.lastCommit?.sha
        : null;
}
export function shas(rows: Row[]) {
  return [...new Set(rows.map(sha).filter((id): id is string => !!id))].slice(
    0,
    GITHUB_CI_STATUS_MAX_COMMITS,
  );
}
export function title(row: Row) {
  return "title" in row
    ? `#${row.number} ${row.title}`
    : "subject" in row
      ? row.subject || "No commit subject"
      : row.name;
}
export function visibleTitle(row: Row) {
  return "name" in row ? visibleBranch(row.name) : visible(title(row));
}
export function byTitle(a: Row, b: Row) {
  if ("title" in a && "title" in b) return a.title.localeCompare(b.title) || a.number - b.number;
  return title(a).localeCompare(title(b));
}
export function updated(row: Row) {
  return "updatedAt" in row
    ? row.updatedAt
    : "committedAt" in row
      ? row.committedAt
      : row.lastCommit?.committedAt;
}
export function target(row: Row): GitHubAttachmentTarget | { number: number } {
  if ("draft" in row) return { number: row.number };
  if ("number" in row) return { number: row.number, kind: "ISSUE" };
  if ("name" in row) return { name: row.name, kind: "BRANCH" };
  return { sha: row.sha, kind: "COMMIT" };
}
export function linkable(row: Row, repository: string | null) {
  if (!repository || !writableRepositoryOwner(repository)) return false;
  // A list check can discover a rename after the connection read.
  const url = "url" in row ? row.url : "lastCommit" in row ? row.lastCommit?.url : null;
  if (url && !writableRepositoryOwner(url.split("/")[3]!)) return false;
  if ("draft" in row) return row.state === "open";
  return !("name" in row) || isAttachmentBranchName(row.name);
}
function safeCommit(item: { url: string; sha: string }) {
  return (
    typeof item.url === "string" &&
    item.url === githubCommitUrl(item.url.split("/").slice(3, 5).join("/"), item.sha)
  );
}
// The API checks the schemas. Check destinations again before rendering links in the browser.
export function checkList(data: List, view: View) {
  if (
    !Array.isArray(data.items) ||
    data.items.length > 20 ||
    typeof data.hasNext !== "boolean" ||
    typeof data.limitReached !== "boolean"
  )
    throw new Error();
  for (const item of data.items) {
    if (!Array.isArray(item.linkedWork.tasks) || !Array.isArray(item.linkedWork.sessions))
      throw new Error();
    if ("name" in item) {
      if (
        view !== "branches" ||
        !isGitHubBranchName(item.name) ||
        (item.lastCommit && !safeCommit(item.lastCommit))
      )
        throw new Error();
    } else if ("sha" in item) {
      if (view !== "commits" || !safeCommit(item) || !Number.isFinite(Date.parse(item.committedAt)))
        throw new Error();
    } else {
      const pr = "draft" in item;
      const repo = item.url.split("/").slice(3, 5).join("/");
      if (
        view !== (pr ? "pull-requests" : "issues") ||
        item.url !== (pr ? githubPullRequestUrl : githubIssueUrl)(repo, item.number)
      )
        throw new Error();
    }
  }
  return data;
}
