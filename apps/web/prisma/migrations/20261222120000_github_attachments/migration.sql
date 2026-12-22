BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TYPE "GitHubAttachmentKind" AS ENUM ('ISSUE', 'BRANCH', 'COMMIT');

CREATE TABLE "GitHubAttachment" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID,
    "sessionId" UUID,
    "kind" "GitHubAttachmentKind" NOT NULL,
    "repositoryId" VARCHAR(16),
    "accountId" VARCHAR(16),
    "repositoryName" VARCHAR(140),
    "issueNumber" BIGINT,
    "issueNodeId" TEXT,
    "branchName" VARCHAR(1024),
    "initialTipSha" VARCHAR(40),
    "commitSha" VARCHAR(40),
    "targetKey" VARCHAR(64),
    "connectionRevision" INTEGER NOT NULL,
    "creationKey" UUID NOT NULL,
    "creationFingerprint" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID NOT NULL,
    "removedAt" TIMESTAMPTZ(3),
    "removedBy" UUID,

    CONSTRAINT "GitHubAttachment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GitHubAttachment_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubAttachment_session_fkey" FOREIGN KEY ("workspaceId", "projectId", "sessionId")
        REFERENCES "CompletedTimerSession" ("workspaceId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GitHubAttachment_parent_check" CHECK (num_nonnulls("taskId", "sessionId") = 1),
    CONSTRAINT "GitHubAttachment_receipt_check" CHECK (
        "connectionRevision" >= 0 AND "creationFingerprint" ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT "GitHubAttachment_state_check" CHECK (
        CASE WHEN "removedAt" IS NOT NULL THEN
            "removedBy" IS NOT NULL AND num_nonnulls(
                "repositoryId", "accountId", "repositoryName", "targetKey", "issueNumber",
                "issueNodeId", "branchName", "initialTipSha", "commitSha"
            ) = 0
        ELSE (
            "removedBy" IS NULL
            AND "repositoryId" ~ '^[1-9][0-9]{0,15}$'
            AND "accountId" ~ '^[1-9][0-9]{0,15}$'
            AND "repositoryName" ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$'
            AND "targetKey" = encode(sha256(convert_to(
                coalesce("issueNumber"::text, "branchName", "commitSha"), 'UTF8'
            )), 'hex')
            AND CASE "kind"
                WHEN 'ISSUE' THEN "issueNumber" BETWEEN 1 AND 9007199254740991 AND "issueNodeId" <> ''
                    AND num_nonnulls("branchName", "initialTipSha", "commitSha") = 0
                WHEN 'BRANCH' THEN "branchName" <> '' AND "initialTipSha" ~ '^[0-9a-f]{40}$'
                    AND num_nonnulls("issueNumber", "issueNodeId", "commitSha") = 0
                WHEN 'COMMIT' THEN "commitSha" ~ '^[0-9a-f]{40}$'
                    AND num_nonnulls("issueNumber", "issueNodeId", "branchName", "initialTipSha") = 0
            END
        ) IS TRUE END
    )
);

CREATE UNIQUE INDEX "GitHubAttachment_task_receipt" ON "GitHubAttachment"
    ("workspaceId", "projectId", "taskId", "creationKey") WHERE "taskId" IS NOT NULL;
CREATE UNIQUE INDEX "GitHubAttachment_session_receipt" ON "GitHubAttachment"
    ("workspaceId", "projectId", "sessionId", "creationKey") WHERE "sessionId" IS NOT NULL;

CREATE UNIQUE INDEX "GitHubAttachment_task_target" ON "GitHubAttachment"
    ("workspaceId", "projectId", "taskId", "repositoryId", "kind", "targetKey")
    WHERE "taskId" IS NOT NULL AND "removedAt" IS NULL;
CREATE UNIQUE INDEX "GitHubAttachment_session_target" ON "GitHubAttachment"
    ("workspaceId", "projectId", "sessionId", "repositoryId", "kind", "targetKey")
    WHERE "sessionId" IS NOT NULL AND "removedAt" IS NULL;

CREATE INDEX "GitHubAttachment_task_list" ON "GitHubAttachment"
    ("workspaceId", "projectId", "taskId", "removedAt", "createdAt", "id") WHERE "taskId" IS NOT NULL;
CREATE INDEX "GitHubAttachment_session_list" ON "GitHubAttachment"
    ("workspaceId", "projectId", "sessionId", "removedAt", "createdAt", "id") WHERE "sessionId" IS NOT NULL;

REVOKE ALL ON "GitHubAttachment" FROM PUBLIC;
DO $$
DECLARE
    grantee_name text;
BEGIN
    FOR grantee_name IN
        SELECT DISTINCT pg_get_userbyid(a.grantee)
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"GitHubAttachment"'::regclass AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON "GitHubAttachment" FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT ON "GitHubAttachment" TO devws_app_runtime;
        GRANT UPDATE ("removedAt", "removedBy", "repositoryId", "accountId", "repositoryName",
            "targetKey", "issueNumber", "issueNodeId", "branchName", "initialTipSha", "commitSha")
            ON "GitHubAttachment" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "GitHubAttachment" TO devws_prod_backup;
    END IF;
END
$$;
COMMIT;
