CREATE INDEX CONCURRENTLY "CompletedTimerSessionPullRequest_lookup"
    ON "CompletedTimerSessionPullRequest" ("workspaceId", "projectId", "repositoryId", number, id)
    WHERE "removedAt" IS NULL;
