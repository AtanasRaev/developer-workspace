export const REPOSITORY_NAME =
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export const GITHUB_BRANCH_PAGE_SIZE = 20;
export const GITHUB_BRANCH_MAX_PAGE = 50;

export const GITHUB_COMMIT_PAGE_SIZE = 20;
export const GITHUB_COMMIT_MAX_PAGE = 50;
export const GITHUB_COMMIT_SUBJECT_LIMIT = 256;

export const GITHUB_ISSUE_PAGE_SIZE = 20;
export const GITHUB_ISSUE_MAX_PAGE = 50;
export const GITHUB_ISSUE_TITLE_LIMIT = 256;

export const GITHUB_PULL_REQUEST_PAGE_SIZE = 20;
export const GITHUB_PULL_REQUEST_MAX_PAGE = 50;

export const GITHUB_CI_STATUS_MAX_COMMITS = 20;

export function isGitHubBranchName(name: unknown): name is string {
  if (typeof name !== "string" || name.length < 1 || name.length > 1024) return false;
  for (const character of name) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)) return false;
  }
  return true;
}

export function isGitHubRepositoryName(name: string): boolean {
  return REPOSITORY_NAME.exec(name)?.[0] === name;
}

export function writableRepositoryOwner(name: string) {
  return !name.split("/", 1)[0]!.includes("_");
}

export function githubRepositoryUrl(name: string | null, url: string | null): string | null {
  if (name === null || !isGitHubRepositoryName(name)) return null;
  return url === `https://github.com/${name}` ? url : null;
}

export function githubPullRequestUrl(name: string | null, number: number): string | null {
  if (name === null || !isGitHubRepositoryName(name) || !Number.isSafeInteger(number) || number < 1)
    return null;
  return `https://github.com/${name}/pull/${number}`;
}

export function isGitHubCommitSha(value: unknown): value is string {
  return typeof value === "string" && value.length === 40 && /^[a-f0-9]{40}$/.test(value);
}

export function githubCommitUrl(name: string, sha: string): string | null {
  if (!isGitHubRepositoryName(name) || !isGitHubCommitSha(sha)) return null;
  return `https://github.com/${name}/commit/${sha}`;
}

export function githubIssueUrl(name: string, number: number): string | null {
  if (!isGitHubRepositoryName(name) || !Number.isSafeInteger(number) || number < 1) return null;
  return `https://github.com/${name}/issues/${number}`;
}

// Keep the exact ref. The shared list validator checks UTF-16 length and unpaired surrogates.
export function isAttachmentBranchName(value: unknown): value is string {
  if (!isGitHubBranchName(value)) return false;
  if (value === "HEAD" || value.startsWith("-") || value.endsWith(".")) return false;
  if (
    value.includes("..") ||
    value.includes("@{") ||
    /[\p{Cc}\p{Bidi_Control} ~^:?*\[\\]/u.test(value)
  )
    return false;
  return value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}
