BEGIN;

-- CreateTable
CREATE TABLE "TeamInvitation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "inviteeId" UUID NOT NULL,
    "issuedById" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TeamInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeamInvitation_workspaceId_expiresAt_idx" ON "TeamInvitation"("workspaceId", "expiresAt");

-- CreateIndex
CREATE INDEX "TeamInvitation_inviteeId_expiresAt_idx" ON "TeamInvitation"("inviteeId", "expiresAt");

-- CreateIndex
CREATE INDEX "TeamInvitation_issuedById_idx" ON "TeamInvitation"("issuedById");

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_inviteeId_fkey" FOREIGN KEY ("inviteeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep a spent invitation as an audit record. The two terminal states cannot coexist.
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_lifecycle_check" CHECK (
    "expiresAt" - "createdAt" = interval '168 hours'
    AND NOT ("acceptedAt" IS NOT NULL AND "revokedAt" IS NOT NULL)
    AND ("acceptedAt" IS NULL OR ("acceptedAt" >= "createdAt" AND "acceptedAt" < "expiresAt"))
    AND ("revokedAt" IS NULL OR ("revokedAt" >= "createdAt" AND "revokedAt" < "expiresAt"))
);

-- Instances that provision the limited runtime after migration use webhook-db-roles instead.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, UPDATE ("acceptedAt", "revokedAt") ON "TeamInvitation" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
