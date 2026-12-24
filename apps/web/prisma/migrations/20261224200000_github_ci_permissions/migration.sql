BEGIN;
SET LOCAL lock_timeout = '2s';

-- Add the bits for Checks (8) and Commit statuses (16). The previous application writes
-- 0 to 7, which stays valid. CREATE OR REPLACE keeps the owner and the grants. Only the
-- upper limit differs from the previous body.
CREATE OR REPLACE FUNCTION guard_github_list_permissions() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.binding IS DISTINCT FROM 'app' THEN
        NEW."connectionId" := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.binding IS DISTINCT FROM 'app' THEN
        NEW."connectionId" := gen_random_uuid();
    END IF;
    IF NEW.binding IS DISTINCT FROM 'app' OR NEW."accessLost" THEN
        NEW."permissionsRevision" := NULL;
        NEW."listPermissions" := NULL;
    ELSIF NEW."listPermissions" NOT BETWEEN 0 AND 31 OR NEW."permissionsRevision" < 1 THEN
        RAISE EXCEPTION 'invalid_github_list_permissions' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
COMMIT;
