BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "GitHubPause" (
    key TEXT PRIMARY KEY CHECK (key ~ '^[1-9][0-9]{0,15}([|][1-9][0-9]{0,15})?$'
        AND split_part(key, '|', 1)::bigint <= 9007199254740991
        AND coalesce(nullif(split_part(key, '|', 2), '')::bigint, 1) <= 9007199254740991),
    -- A waiting upsert can retain a later writer's one-hour deadline.
    deadline TIMESTAMPTZ(3) NOT NULL CHECK (
        deadline BETWEEN 'epoch' AND clock_timestamp()::timestamptz(3) + interval '1 hour'
    ),
    count SMALLINT NOT NULL CHECK (count BETWEEN 0 AND 7)
);
CREATE INDEX "GitHubPause_deadline_idx" ON "GitHubPause" (deadline);

ALTER TABLE "ProjectGitHubRepository"
    ADD COLUMN "listPermissions" SMALLINT,
    ADD COLUMN "permissionsRevision" INTEGER,
    ADD COLUMN "connectionId" UUID;

UPDATE "ProjectGitHubRepository" SET "connectionId" = gen_random_uuid() WHERE binding = 'app';

-- Run after the G1 trigger, including on disconnect by the previous application
-- or by the membership foreign key. A null value means no permission snapshot.
CREATE FUNCTION guard_github_list_permissions() RETURNS trigger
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
    ELSIF NEW."listPermissions" NOT BETWEEN 0 AND 7 OR NEW."permissionsRevision" < 1 THEN
        RAISE EXCEPTION 'invalid_github_list_permissions' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ProjectGitHubRepository_guard_list_permissions"
BEFORE INSERT OR UPDATE ON "ProjectGitHubRepository"
FOR EACH ROW EXECUTE FUNCTION guard_github_list_permissions();

REVOKE ALL ON "GitHubPause" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_github_list_permissions() FROM PUBLIC;
DO $$
DECLARE
    grantee_name text;
BEGIN
    FOR grantee_name IN
        SELECT DISTINCT pg_get_userbyid(a.grantee)
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"GitHubPause"'::regclass AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON "GitHubPause" FROM %I', grantee_name);
    END LOOP;
    FOR grantee_name IN
        SELECT pg_get_userbyid(a.grantee)
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = 'guard_github_list_permissions()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION guard_github_list_permissions() FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE (deadline, count), DELETE ON "GitHubPause" TO devws_app_runtime;
        GRANT SELECT ("listPermissions", "permissionsRevision", "connectionId"),
              INSERT ("listPermissions", "permissionsRevision"),
              UPDATE ("listPermissions", "permissionsRevision")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
