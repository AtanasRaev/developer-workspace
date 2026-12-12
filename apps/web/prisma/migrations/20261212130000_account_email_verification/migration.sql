BEGIN;

CREATE TABLE "AccountEmailVerification" (
    "userId" UUID NOT NULL PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "email" TEXT NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),
    CONSTRAINT "AccountEmailVerification_lifetime_check" CHECK (
        "digest" ~ '^[0-9a-f]{64}$'
        AND "expiresAt" - "issuedAt" = interval '15 minutes'
        AND ("verifiedAt" IS NULL OR ("verifiedAt" >= "issuedAt" AND "verifiedAt" < "expiresAt"))
    )
);

-- An exact address change invalidates both a pending code and a completed verification.
-- This also covers a change away from an address and back to it.
CREATE FUNCTION invalidate_account_email_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    NEW."emailVerified" := false;
    EXECUTE format('DELETE FROM %I."AccountEmailVerification" WHERE "userId" = $1', TG_TABLE_SCHEMA)
        USING OLD.id;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION invalidate_account_email_verification() FROM PUBLIC;

CREATE TRIGGER invalidate_account_email_verification
BEFORE UPDATE OF email ON "User" FOR EACH ROW
WHEN (OLD.email COLLATE "C" IS DISTINCT FROM NEW.email COLLATE "C")
EXECUTE FUNCTION invalidate_account_email_verification();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AccountEmailVerification" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
