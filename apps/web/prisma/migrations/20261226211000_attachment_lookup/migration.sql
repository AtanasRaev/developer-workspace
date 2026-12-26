CREATE INDEX CONCURRENTLY "GitHubAttachment_lookup"
    ON "GitHubAttachment" ("workspaceId", "projectId", "repositoryId", "accountId", kind, "targetKey", id);
