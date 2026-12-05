CREATE TABLE "ProjectGitHubRepository" (
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "binding" VARCHAR(64),
    "repositoryId" VARCHAR(16),
    "name" VARCHAR(140),
    "url" VARCHAR(159),
    "verifiedAt" TIMESTAMPTZ(3),
    "accessLost" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ProjectGitHubRepository_pkey" PRIMARY KEY ("workspaceId", "projectId"),
    CONSTRAINT "ProjectGitHubRepository_project_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "Project" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectGitHubRepository_state_check" CHECK (
        "revision" > 0 AND (
            ("binding" IS NULL AND "repositoryId" IS NULL AND "name" IS NULL
                AND "url" IS NULL AND "verifiedAt" IS NULL AND NOT "accessLost")
            OR
            ("binding" IS NOT NULL AND "repositoryId" IS NOT NULL AND "name" IS NOT NULL
                AND "verifiedAt" IS NOT NULL AND ("url" IS NULL) = "accessLost")
        )
    )
);

CREATE UNIQUE INDEX "ProjectGitHubRepository_workspace_repository_key"
    ON "ProjectGitHubRepository" ("workspaceId", "repositoryId");
