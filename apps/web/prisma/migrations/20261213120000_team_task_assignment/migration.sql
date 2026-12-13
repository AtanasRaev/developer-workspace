BEGIN;

CREATE TABLE "TeamTaskAssignment" (
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    CONSTRAINT "TeamTaskAssignment_pkey" PRIMARY KEY ("workspaceId", "projectId", "taskId")
);

CREATE INDEX "TeamTaskAssignment_workspaceId_userId_idx"
    ON "TeamTaskAssignment" ("workspaceId", "userId");

ALTER TABLE "TeamTaskAssignment" ADD CONSTRAINT "TeamTaskAssignment_workspaceId_projectId_taskId_fkey"
    FOREIGN KEY ("workspaceId", "projectId", "taskId")
    REFERENCES "Task" ("workspaceId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TeamTaskAssignment" ADD CONSTRAINT "TeamTaskAssignment_workspaceId_userId_fkey"
    FOREIGN KEY ("workspaceId", "userId")
    REFERENCES "WorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "TeamTaskAssignment" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
