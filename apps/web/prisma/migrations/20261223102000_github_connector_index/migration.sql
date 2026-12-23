CREATE INDEX CONCURRENTLY "ProjectGitHubRepository_connectedBy_workspaceId_projectId_idx"
    ON "ProjectGitHubRepository" ("connectedBy", "workspaceId", "projectId");
