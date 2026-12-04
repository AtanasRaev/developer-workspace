BEGIN;

-- Acquire the existing parent table locks in the same order as task writes.
LOCK TABLE "Project", "Task" IN SHARE ROW EXCLUSIVE MODE;

CREATE UNIQUE INDEX "Task_workspaceId_projectId_id_key" ON "Task"("workspaceId", "projectId", "id");

CREATE TABLE "ProjectRepositoryLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "creationKey" UUID NOT NULL,
    "creationFingerprint" VARCHAR(64) NOT NULL,
    "url" VARCHAR(512),
    "label" VARCHAR(120),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "removedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ProjectRepositoryLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectRepositoryLink_revision_check" CHECK ("revision" >= 0),
    CONSTRAINT "ProjectRepositoryLink_fingerprint_check" CHECK ("creationFingerprint" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ProjectRepositoryLink_removal_check" CHECK (
        ("removedAt" IS NULL AND "url" IS NOT NULL) OR
        ("removedAt" IS NOT NULL AND "url" IS NULL AND "label" IS NULL)
    ),
    CONSTRAINT "ProjectRepositoryLink_workspaceId_projectId_fkey"
        FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project"("workspaceId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ProjectRepositoryLink_scope_creationKey_key"
    ON "ProjectRepositoryLink"("workspaceId", "projectId", "creationKey");
CREATE UNIQUE INDEX "ProjectRepositoryLink_scope_url_key"
    ON "ProjectRepositoryLink"("workspaceId", "projectId", "url");
CREATE INDEX "ProjectRepositoryLink_scope_removedAt_createdAt_id_idx"
    ON "ProjectRepositoryLink"("workspaceId", "projectId", "removedAt", "createdAt", "id");

CREATE TABLE "TaskPullRequestLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "creationKey" UUID NOT NULL,
    "creationFingerprint" VARCHAR(64) NOT NULL,
    "url" VARCHAR(512),
    "label" VARCHAR(120),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "removedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TaskPullRequestLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TaskPullRequestLink_revision_check" CHECK ("revision" >= 0),
    CONSTRAINT "TaskPullRequestLink_fingerprint_check" CHECK ("creationFingerprint" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "TaskPullRequestLink_removal_check" CHECK (
        ("removedAt" IS NULL AND "url" IS NOT NULL) OR
        ("removedAt" IS NOT NULL AND "url" IS NULL AND "label" IS NULL)
    ),
    CONSTRAINT "TaskPullRequestLink_workspaceId_projectId_taskId_fkey"
        FOREIGN KEY ("workspaceId", "projectId", "taskId") REFERENCES "Task"("workspaceId", "projectId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TaskPullRequestLink_scope_creationKey_key"
    ON "TaskPullRequestLink"("workspaceId", "projectId", "taskId", "creationKey");
CREATE UNIQUE INDEX "TaskPullRequestLink_scope_url_key"
    ON "TaskPullRequestLink"("workspaceId", "projectId", "taskId", "url");
CREATE INDEX "TaskPullRequestLink_scope_removedAt_createdAt_id_idx"
    ON "TaskPullRequestLink"("workspaceId", "projectId", "taskId", "removedAt", "createdAt", "id");

COMMIT;
