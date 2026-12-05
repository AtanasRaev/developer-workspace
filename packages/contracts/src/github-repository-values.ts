const REPOSITORY_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export function isGitHubRepositoryName(name: string): boolean {
  return REPOSITORY_NAME.exec(name)?.[0] === name;
}

export function githubRepositoryUrl(name: string | null, url: string | null): string | null {
  if (name === null || !isGitHubRepositoryName(name)) return null;
  return url === `https://github.com/${name}` ? url : null;
}
