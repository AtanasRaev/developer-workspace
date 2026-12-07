BEGIN;

SET LOCAL lock_timeout = '5s';

-- The operator installs the binding separately. The receiver cannot read or change it.
CREATE TABLE "GitHubWebhookBinding" (
  "singleton" BOOLEAN PRIMARY KEY DEFAULT true CHECK ("singleton"),
  "workspaceId" UUID NOT NULL,
  "installationId" VARCHAR(16) NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL,
  "accountId" VARCHAR(16) NOT NULL,
  "binding" VARCHAR(64) NOT NULL,
  CONSTRAINT "GitHubWebhookBinding_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GitHubWebhookBinding_identity_check"
    CHECK ("installationId" ~ '^[1-9][0-9]{0,15}$' AND "repositoryId" ~ '^[1-9][0-9]{0,15}$'
      AND "accountId" ~ '^[1-9][0-9]{0,15}$' AND "binding" ~ '^[a-f0-9]{64}$')
);
CREATE INDEX "GitHubWebhookBinding_workspace_idx" ON "GitHubWebhookBinding" ("workspaceId");

CREATE TABLE "GitHubWebhookDelivery" (
  "deliveryId" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "bodyDigest" VARCHAR(64) NOT NULL CHECK ("bodyDigest" ~ '^[a-f0-9]{64}$'),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubWebhookDelivery_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubWebhookDelivery_workspace_idx" ON "GitHubWebhookDelivery" ("workspaceId");

CREATE TABLE "GitHubPullRequestMerge" (
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL CHECK ("repositoryId" ~ '^[1-9][0-9]{0,15}$'),
  "number" BIGINT NOT NULL CHECK ("number" BETWEEN 1 AND 9007199254740991),
  "mergedAt" TIMESTAMPTZ(3) NOT NULL CHECK (
    "mergedAt" >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
    AND "mergedAt" < TIMESTAMPTZ '10000-01-01 00:00:00+00'
  ),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubPullRequestMerge_pkey" PRIMARY KEY ("workspaceId", "repositoryId", "number"),
  CONSTRAINT "GitHubPullRequestMerge_project_fkey"
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubPullRequestMerge_project_idx" ON "GitHubPullRequestMerge" ("workspaceId", "projectId");

CREATE INDEX "CompletedTimerSessionPullRequest_active_repository_number_idx"
  ON "CompletedTimerSessionPullRequest" ("workspaceId", "projectId", "repositoryId", "number")
  WHERE "removedAt" IS NULL;

-- The operator installs the ingest function separately. This migration grants no access.

COMMIT;
