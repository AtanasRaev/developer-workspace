BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "GitHubConnectionFlow" (
    "id" UUID PRIMARY KEY,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "appId" VARCHAR(16) NOT NULL,
    "revision" INTEGER NOT NULL CHECK ("revision" >= 0),
    "stateHash" VARCHAR(64) UNIQUE CHECK ("stateHash" ~ '^[a-f0-9]{64}$'),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "result" JSONB CHECK ("stateHash" IS NULL AND jsonb_typeof("result") = 'object' OR "result" IS NULL),
    UNIQUE ("workspaceId", "projectId", "userId"),
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("workspaceId", "userId") REFERENCES "WorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubConnectionFlow_sessionId_idx" ON "GitHubConnectionFlow" ("sessionId");
CREATE INDEX "GitHubConnectionFlow_expiresAt_idx" ON "GitHubConnectionFlow" ("expiresAt");

DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "GitHubConnectionFlow" TO devws_app_runtime;
        GRANT SELECT ("installationId", "accountId", "accountType", "visibility", "lossReason"),
            INSERT ("appId", "installationId", "accountId", "accountType", "visibility",
                "connectedBy", "githubUserId", "githubLogin", "repositoryRole", "lossReason"),
            UPDATE ("appId", "installationId", "accountId", "accountType", "visibility",
                "connectedBy", "githubUserId", "githubLogin", "repositoryRole", "lossReason")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
