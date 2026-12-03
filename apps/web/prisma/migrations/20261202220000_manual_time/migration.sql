-- CreateTable
CREATE TABLE "TimeEntry" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "creationKey" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TimeEntry_positive_interval_check" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "TimeEntry_whole_seconds_check" CHECK (
        date_trunc('second', "startsAt") = "startsAt"
        AND date_trunc('second', "endsAt") = "endsAt"
    ),
    CONSTRAINT "TimeEntry_revision_check" CHECK ("revision" >= 0)
);

-- CreateIndex
CREATE INDEX "TimeEntry_workspaceId_projectId_startsAt_id_idx" ON "TimeEntry"("workspaceId", "projectId", "startsAt", "id");

-- CreateIndex
CREATE INDEX "TimeEntry_workspaceId_endsAt_idx" ON "TimeEntry"("workspaceId", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "TimeEntry_workspaceId_projectId_creationKey_key" ON "TimeEntry"("workspaceId", "projectId", "creationKey");

-- AddForeignKey
ALTER TABLE "TimeEntry" ADD CONSTRAINT "TimeEntry_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
