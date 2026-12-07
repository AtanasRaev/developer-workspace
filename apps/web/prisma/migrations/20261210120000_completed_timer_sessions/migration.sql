BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE "CompletedTimerSession" (
  "id" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "startRequestKey" UUID NOT NULL,
  "stoppedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "CompletedTimerSession_project_fkey"
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CompletedTimerSession_start_fkey"
    FOREIGN KEY ("workspaceId", "startRequestKey") REFERENCES "ProjectTimerRequest" ("workspaceId", "requestKey")
    ON DELETE NO ACTION ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CompletedTimerSession_start_key"
  ON "CompletedTimerSession" ("workspaceId", "startRequestKey");
CREATE UNIQUE INDEX "CompletedTimerSession_scope_key"
  ON "CompletedTimerSession" ("workspaceId", "projectId", "id");
CREATE INDEX "CompletedTimerSession_page_idx"
  ON "CompletedTimerSession" ("workspaceId", "projectId", "stoppedAt", "id");

CREATE TABLE "CompletedTimerSessionPullRequest" (
  "id" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL,
  "repositoryName" VARCHAR(140) NOT NULL,
  "number" BIGINT NOT NULL,
  "connectionRevision" INTEGER NOT NULL,
  "creationKey" UUID NOT NULL,
  "removedAt" TIMESTAMPTZ(3),
  CONSTRAINT "CompletedTimerSessionPullRequest_session_fkey"
    FOREIGN KEY ("workspaceId", "projectId", "sessionId")
    REFERENCES "CompletedTimerSession" ("workspaceId", "projectId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CompletedTimerSessionPullRequest_identity_check"
    CHECK ("number" BETWEEN 1 AND 9007199254740991 AND "connectionRevision" >= 0
      AND "repositoryId" ~ '^[1-9][0-9]{0,15}$')
);

CREATE UNIQUE INDEX "CompletedTimerSessionPullRequest_creation_key"
  ON "CompletedTimerSessionPullRequest" ("workspaceId", "projectId", "sessionId", "creationKey");
CREATE UNIQUE INDEX "CompletedTimerSessionPullRequest_active_key"
  ON "CompletedTimerSessionPullRequest" ("workspaceId", "projectId", "sessionId")
  WHERE "removedAt" IS NULL;

COMMIT;
