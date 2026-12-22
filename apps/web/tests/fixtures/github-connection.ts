export function savedConnection(workspaceId: string, projectId: string, connectedBy: string) {
  return {
    workspaceId,
    projectId,
    connectedBy,
    revision: 1,
    binding: "app",
    appId: "11",
    installationId: "22",
    accountId: "33",
    accountType: "User",
    visibility: "private",
    repositoryId: "44",
    name: "Synthetic/Repo",
    url: "https://github.com/Synthetic/Repo",
    githubUserId: "55",
    githubLogin: "synthetic-connector",
    repositoryRole: "admin",
    verifiedAt: new Date("2026-01-02T03:04:05.000Z"),
  };
}

export function sharingConfirmation(userId: string) {
  return {
    sharingConfirmedBy: userId,
    sharingConfirmedAt: new Date("2026-01-02T03:04:06.000Z"),
    sharingTextVersion: 1,
  };
}
