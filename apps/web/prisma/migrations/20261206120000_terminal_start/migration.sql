BEGIN;

-- Keep the existing application available if a transaction holds a conflicting lock.
SET LOCAL lock_timeout = '5s';

-- The timer takes a ROW SHARE lock on Project, which is compatible with this lock.
LOCK TABLE "User", "Project" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "ProjectTerminalToken" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "digest" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ProjectTerminalToken_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectTerminalToken_digest_check" CHECK (octet_length("digest") = 32),
    CONSTRAINT "ProjectTerminalToken_expiry_check"
        CHECK ("expiresAt" - "createdAt" = INTERVAL '30 days'),
    CONSTRAINT "ProjectTerminalToken_workspaceId_projectId_fkey"
        FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project"("workspaceId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectTerminalToken_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ProjectTerminalToken_scope_validity_idx"
    ON "ProjectTerminalToken"("workspaceId", "projectId", "userId", "revokedAt", "expiresAt");
CREATE INDEX "ProjectTerminalToken_userId_idx" ON "ProjectTerminalToken"("userId");

ALTER TABLE "ProjectTimerRequest"
    ADD COLUMN "gitCheckoutState" VARCHAR(8),
    ADD COLUMN "gitBranch" VARCHAR(200),
    ADD CONSTRAINT "ProjectTimerRequest_git_context_check" CHECK (
        CASE
            WHEN "gitCheckoutState" IS NULL THEN "gitBranch" IS NULL
            WHEN "gitCheckoutState" = 'detached' THEN "action" = 'start' AND "gitBranch" IS NULL
            WHEN "gitCheckoutState" IN ('named', 'unborn') THEN
                "action" = 'start'
                AND "gitBranch" IS NOT NULL
                AND length("gitBranch") > 0
                AND "gitBranch" !~ '[[:cntrl:]]'
            ELSE FALSE
        END
    );

CREATE INDEX "ProjectTimerRequest_scope_transition_idx"
    ON "ProjectTimerRequest"("workspaceId", "action", "inputRevision");

COMMIT;
