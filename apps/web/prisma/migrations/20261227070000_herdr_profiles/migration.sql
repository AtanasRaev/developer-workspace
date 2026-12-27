BEGIN;
SET LOCAL lock_timeout = '500ms';

-- Release the parent locks before retrying if a child is busy.
DO $locks$
DECLARE
    deadline timestamptz := clock_timestamp() + interval '20 seconds';
BEGIN
    WHILE clock_timestamp() < deadline LOOP
        BEGIN
            LOCK TABLE "WorkspaceMember" IN SHARE ROW EXCLUSIVE MODE;
            LOCK TABLE "HerdrDevice" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
            LOCK TABLE "HerdrAgentSession" IN ACCESS EXCLUSIVE MODE NOWAIT;
            RETURN;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            NULL;
        END;
        PERFORM pg_sleep(0.15);
    END LOOP;
    RAISE EXCEPTION 'Could not lock Herdr profile tables within 20 seconds' USING ERRCODE = '55P03';
END;
$locks$;

SET LOCAL lock_timeout = '2s';

CREATE TABLE "HerdrAgentProfile" (
    "workspaceId" uuid NOT NULL,
    "userId" uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (
        char_length(name) BETWEEN 1 AND 60
        AND "name" = btrim("name", U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND "name" COLLATE "C" !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ),
    role text NOT NULL CHECK (role IN ('UNSPECIFIED','ORCHESTRATOR','WORKER','REVIEWER')),
    "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    "archivedAt" timestamptz(3),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    PRIMARY KEY ("workspaceId", id),
    FOREIGN KEY ("workspaceId", "userId") REFERENCES "WorkspaceMember" ("workspaceId", "userId")
        ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "HerdrAgentProfile_active_name"
    ON "HerdrAgentProfile" ("workspaceId", lower(normalize(name, NFKC) COLLATE "und-x-icu"))
    WHERE "archivedAt" IS NULL;

-- Only the current Personal owner can create a profile. Owner keys are immutable for the runtime.
CREATE FUNCTION guard_herdr_profile_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM "WorkspaceMember" m JOIN "Workspace" w ON w.id = m."workspaceId"
        WHERE m."workspaceId" = NEW."workspaceId" AND m."userId" = NEW."userId"
            AND w.type = 'PERSONAL' AND w."ownerId" = m."userId" AND m.role = 'OWNER'
    ) THEN
        RAISE EXCEPTION 'Invalid Herdr profile owner' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "HerdrAgentProfile_owner" BEFORE INSERT OR UPDATE ON "HerdrAgentProfile"
    FOR EACH ROW EXECUTE FUNCTION guard_herdr_profile_owner();

-- Constant defaults and an unvalidated FK avoid a scan. Old rows have no profile.
-- Defer the delete check so the two membership cascades can finish in either order.
ALTER TABLE "HerdrAgentSession"
    ADD COLUMN "profileId" uuid,
    ADD COLUMN "assignmentRevision" integer NOT NULL DEFAULT 0,
    ADD COLUMN "suggestionDismissed" boolean NOT NULL DEFAULT false,
    ADD FOREIGN KEY ("workspaceId", "profileId") REFERENCES "HerdrAgentProfile" ("workspaceId", id)
        ON DELETE NO ACTION ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED NOT VALID;

REVOKE ALL ON "HerdrAgentProfile" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_profile_owner() FROM PUBLIC;
DO $access$
DECLARE
    entry record;
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_profile_owner() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, '"HerdrAgentProfile"' AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrAgentProfile"'::regclass AND a.grantee NOT IN (0, c.relowner)
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid = 'guard_herdr_profile_owner()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, DELETE, INSERT ("workspaceId", "userId", name, role),
            UPDATE (name, role, "archivedAt", revision) ON "HerdrAgentProfile" TO devws_app_runtime;
        GRANT UPDATE ("profileId", "assignmentRevision", "suggestionDismissed")
            ON "HerdrAgentSession" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "HerdrAgentProfile" TO devws_prod_backup;
    END IF;
END;
$access$;
COMMIT;
