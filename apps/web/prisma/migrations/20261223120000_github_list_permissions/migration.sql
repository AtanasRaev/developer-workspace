BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "ProjectGitHubRepository"
    ADD COLUMN "listPermissions" SMALLINT,
    ADD COLUMN "permissionsCheckedAt" TIMESTAMPTZ(3),
    ADD COLUMN "connectionRevision" INTEGER;

-- Run after the G1 trigger, including on disconnect by the previous application
-- or by the membership foreign key. A null value means no permission snapshot.
CREATE FUNCTION guard_github_list_permissions() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    -- Keep a boundary across checks, even when a disconnect and a new
    -- choice select exactly the same repository and connector.
    IF NEW.binding IS DISTINCT FROM 'app' THEN
        NEW."connectionRevision" := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.binding IS DISTINCT FROM 'app'
        OR (NEW.revision <> OLD.revision AND NOT NEW."accessLost"
            AND NEW."verifiedAt" IS NOT DISTINCT FROM OLD."verifiedAt") THEN
        NEW."connectionRevision" := NEW.revision;
    END IF;
    IF NEW.binding IS DISTINCT FROM 'app' OR NEW."accessLost" THEN
        NEW."permissionsCheckedAt" := NULL;
        NEW."listPermissions" := NULL;
    ELSIF NEW."listPermissions" NOT BETWEEN 0 AND 7 THEN
        RAISE EXCEPTION 'invalid_github_list_permissions' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ProjectGitHubRepository_guard_list_permissions"
BEFORE INSERT OR UPDATE ON "ProjectGitHubRepository"
FOR EACH ROW EXECUTE FUNCTION guard_github_list_permissions();

REVOKE ALL ON FUNCTION guard_github_list_permissions() FROM PUBLIC;
DO $$
DECLARE
    grantee_name text;
BEGIN
    FOR grantee_name IN
        SELECT pg_get_userbyid(a.grantee)
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = 'guard_github_list_permissions()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION guard_github_list_permissions() FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("listPermissions", "permissionsCheckedAt", "connectionRevision"),
              INSERT ("listPermissions", "permissionsCheckedAt"),
              UPDATE ("listPermissions", "permissionsCheckedAt")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
