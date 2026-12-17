BEGIN;

ALTER TABLE "User" ADD COLUMN "addressVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AccountEmailVerification" ADD COLUMN "addressVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AuthEmailToken" (
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('verify', 'reset')),
    "digest" CHAR(64) NOT NULL UNIQUE CHECK ("digest" ~ '^[0-9a-f]{64}$'),
    "addressVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY ("userId", "kind")
);

REVOKE ALL ON "AuthEmailToken" FROM PUBLIC;

CREATE OR REPLACE FUNCTION invalidate_account_email_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    NEW."addressVersion" := OLD."addressVersion" + 1;
    NEW."emailVerified" := false;
    EXECUTE format('DELETE FROM %I."AccountEmailVerification" WHERE "userId" = $1', TG_TABLE_SCHEMA)
        USING OLD.id;
    EXECUTE format('DELETE FROM %I."AuthEmailToken" WHERE "userId" = $1', TG_TABLE_SCHEMA)
        USING OLD.id;
    EXECUTE format('DELETE FROM %I."Verification" WHERE value = $1', TG_TABLE_SCHEMA)
        USING OLD.id::text;
    EXECUTE format('DELETE FROM %I."Session" WHERE "userId" = $1', TG_TABLE_SCHEMA)
        USING OLD.id;
    EXECUTE format('UPDATE %I."ProjectTerminalToken" SET "revokedAt" = clock_timestamp()
                    WHERE "userId" = $1 AND "revokedAt" IS NULL', TG_TABLE_SCHEMA)
        USING OLD.id;
    EXECUTE format('UPDATE %I."HerdrDevice" SET "revokedAt" = clock_timestamp()
                    WHERE "userId" = $1 AND "revokedAt" IS NULL', TG_TABLE_SCHEMA)
        USING OLD.id;
    RETURN NEW;
END;
$$;

CREATE INDEX "User_normalized_email_idx" ON "User" (lower(email COLLATE "C"));
CREATE INDEX "HerdrDevice_userId_idx" ON "HerdrDevice"("userId");

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AuthEmailToken" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
