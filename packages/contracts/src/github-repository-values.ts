const REPOSITORY_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export const GITHUB_BRANCH_PAGE_SIZE = 20;
export const GITHUB_BRANCH_MAX_PAGE = 50;

export const GITHUB_PULL_REQUEST_PAGE_SIZE = 20;
export const GITHUB_PULL_REQUEST_MAX_PAGE = 50;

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

export function githubRepositoryUrl(name: string | null, url: string | null): string | null {
  if (name === null || !isGitHubRepositoryName(name)) return null;
  return url === `https://github.com/${name}` ? url : null;
}

export function githubPullRequestUrl(name: string | null, number: number): string | null {
  if (name === null || !isGitHubRepositoryName(name) || !Number.isSafeInteger(number) || number < 1)
    return null;
  return `https://github.com/${name}/pull/${number}`;
}
