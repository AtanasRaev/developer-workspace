BEGIN;

CREATE TYPE "PlatformRole" AS ENUM ('USER', 'ADMIN');
CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO');
CREATE TYPE "PlanGrantSource" AS ENUM ('ADMIN_GRANT');
CREATE TYPE "PlatformAuditAction" AS ENUM ('ROLE_CHANGED', 'PLAN_GRANTED', 'PLAN_REVOKED');

ALTER TABLE "User" ADD COLUMN "platformRole" "PlatformRole" NOT NULL DEFAULT 'USER';

CREATE TABLE "PlanGrant" (
    "id" UUID NOT NULL PRIMARY KEY,
    "userId" UUID NOT NULL,
    "plan" "Plan" NOT NULL,
    "source" "PlanGrantSource" NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "revokedBy" UUID,
    "grantedBy" UUID NOT NULL,
    "reason" VARCHAR(240) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "PlanGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PlanGrant_valid_interval" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "PlanGrant_valid_revocation" CHECK (("revokedAt" IS NULL) = ("revokedBy" IS NULL)),
    CONSTRAINT "PlanGrant_reason_required" CHECK (length(btrim("reason")) > 0)
);

CREATE INDEX "PlanGrant_userId_id_idx" ON "PlanGrant" ("userId", "id" DESC);
CREATE INDEX "PlanGrant_current_idx"
    ON "PlanGrant" ("userId", "startsAt" DESC, "id" DESC) WHERE "revokedAt" IS NULL;
CREATE INDEX "User_email_prefix_idx" ON "User" (lower("email") text_pattern_ops);

CREATE TABLE "PlatformAuditEvent" (
    "id" UUID NOT NULL PRIMARY KEY,
    "actorId" UUID,
    "targetUserId" UUID NOT NULL,
    "action" "PlatformAuditAction" NOT NULL,
    "grantId" UUID,
    "previousRole" "PlatformRole",
    "newRole" "PlatformRole",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformAuditEvent_metadata" CHECK (
        ("action" = 'ROLE_CHANGED' AND "grantId" IS NULL AND "previousRole" IS NOT NULL
            AND "newRole" IS NOT NULL AND "previousRole" <> "newRole")
        OR ("action" IN ('PLAN_GRANTED', 'PLAN_REVOKED') AND "actorId" IS NOT NULL
            AND "grantId" IS NOT NULL AND "previousRole" IS NULL AND "newRole" IS NULL)
    )
);

CREATE INDEX "PlatformAuditEvent_targetUserId_createdAt_idx"
    ON "PlatformAuditEvent" ("targetUserId", "createdAt");

CREATE FUNCTION prevent_platform_audit_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    RAISE EXCEPTION 'Platform audit events are append-only.' USING ERRCODE = 'check_violation';
END
$$;

REVOKE EXECUTE ON FUNCTION prevent_platform_audit_change() FROM PUBLIC;

CREATE TRIGGER "PlatformAuditEvent_append_only"
    BEFORE UPDATE OR DELETE ON "PlatformAuditEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_platform_audit_change();

REVOKE ALL ON "PlanGrant", "PlatformAuditEvent" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE INSERT, UPDATE ON "User" FROM devws_app_runtime;
        REVOKE ALL ON "PlanGrant", "PlatformAuditEvent" FROM devws_app_runtime;
        GRANT INSERT ("id", "name", "email", "emailVerified", "addressVersion", "image", "createdAt", "updatedAt")
            ON "User" TO devws_app_runtime;
        GRANT UPDATE ("name", "email", "emailVerified", "addressVersion", "image", "updatedAt")
            ON "User" TO devws_app_runtime;
        GRANT SELECT, INSERT ON "PlanGrant" TO devws_app_runtime;
        GRANT UPDATE ("revokedAt", "revokedBy", "updatedAt") ON "PlanGrant" TO devws_app_runtime;
        GRANT INSERT ON "PlatformAuditEvent" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
