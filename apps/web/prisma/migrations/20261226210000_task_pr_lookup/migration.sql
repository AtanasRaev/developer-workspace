CREATE INDEX CONCURRENTLY "TaskPullRequestLink_lookup"
    ON "TaskPullRequestLink" ("workspaceId", "projectId", url, id);
