CREATE INDEX CONCURRENTLY "TimeEntry_session_idx"
    ON "TimeEntry" ("workspaceId", "projectId", "completedSessionId", "startsAt");
