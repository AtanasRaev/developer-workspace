BEGIN;
SET LOCAL lock_timeout = '2s';

-- The existing state check still controls the common columns. A pilot SHA-256
-- fingerprint can never equal 'app', including in the previous application.
ALTER TABLE "ProjectGitHubRepository"
    ADD COLUMN "appId" VARCHAR(16),
    ADD COLUMN "installationId" VARCHAR(16),
    ADD COLUMN "accountId" VARCHAR(16),
    ADD COLUMN "accountType" VARCHAR(12),
    ADD COLUMN "visibility" VARCHAR(8),
    ADD COLUMN "connectedBy" UUID,
    ADD COLUMN "githubUserId" VARCHAR(16),
    -- Check the full input. VARCHAR(39) can discard trailing spaces before the check.
    ADD COLUMN "githubLogin" TEXT,
    ADD COLUMN "repositoryRole" VARCHAR(8),
    ADD COLUMN "lossReason" VARCHAR(32),
    ADD COLUMN "sharingConfirmedBy" UUID,
    ADD COLUMN "sharingConfirmedAt" TIMESTAMPTZ(3),
    ADD COLUMN "sharingTextVersion" INTEGER,
    ADD CONSTRAINT "ProjectGitHubRepository_connector_fkey"
        FOREIGN KEY ("workspaceId", "connectedBy")
        REFERENCES "WorkspaceMember" ("workspaceId", "userId")
        ON DELETE SET NULL ("connectedBy") ON UPDATE RESTRICT NOT VALID,
    ADD CONSTRAINT "ProjectGitHubRepository_connection_check" CHECK ((
        ("repositoryId" IS NULL OR ("repositoryId" ~ '^[1-9][0-9]{0,15}$'
            AND "repositoryId"::bigint <= 9007199254740991))
        AND CASE WHEN "binding" = 'app' THEN
            "appId" ~ '^[1-9][0-9]{0,15}$' AND "appId"::bigint <= 9007199254740991
            AND "installationId" ~ '^[1-9][0-9]{0,15}$' AND "installationId"::bigint <= 9007199254740991
            AND "accountId" ~ '^[1-9][0-9]{0,15}$' AND "accountId"::bigint <= 9007199254740991
            AND "githubUserId" ~ '^[1-9][0-9]{0,15}$' AND "githubUserId"::bigint <= 9007199254740991
            AND "accountType" IN ('User', 'Organization')
            AND "visibility" IN ('public', 'private', 'internal')
            AND "connectedBy" IS NOT NULL
            AND "githubLogin" COLLATE "C" ~ '^[A-Za-z0-9_-]{1,39}$'
            AND "repositoryRole" IN ('read', 'triage', 'write', 'maintain', 'admin')
            AND ("accessLost" = ("lossReason" IS NOT NULL))
            AND ("lossReason" IS NULL OR "lossReason" IN (
                'installation_removed', 'installation_suspended', 'repository_removed',
                'repository_deleted', 'repository_transferred', 'visibility_changed',
                'role_lost', 'owner_changed', 'access_denied'
            ))
            AND (num_nonnulls("sharingConfirmedBy", "sharingConfirmedAt", "sharingTextVersion") = 0
                OR ("sharingConfirmedBy" = "connectedBy" AND "sharingConfirmedAt" IS NOT NULL
                    AND "sharingTextVersion" > 0))
        ELSE
            ("binding" IS NULL OR "binding" ~ '^[0-9a-f]{64}$')
            AND num_nonnulls("appId", "installationId", "accountId", "accountType",
                "visibility", "connectedBy", "githubUserId", "githubLogin", "repositoryRole",
                "lossReason", "sharingConfirmedBy", "sharingConfirmedAt", "sharingTextVersion") = 0
        END
    ) IS TRUE) NOT VALID;

CREATE FUNCTION guard_github_connection() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    team boolean;
BEGIN
    -- The old application clears only the pilot fields. The membership FK
    -- clears only connectedBy. Keep the revision even after account deletion.
    IF TG_OP = 'UPDATE' AND OLD."binding" = 'app'
        AND (NEW."binding" IS NULL OR NEW."connectedBy" IS NULL) THEN
        IF NEW."connectedBy" IS NULL AND NEW."binding" IS NOT NULL THEN
            NEW."revision" := least(OLD."revision"::bigint + 1, 2147483647);
            NEW."binding" := NULL;
            NEW."repositoryId" := NULL;
            NEW."name" := NULL;
            NEW."url" := NULL;
            NEW."verifiedAt" := NULL;
            NEW."accessLost" := false;
        END IF;
        NEW."appId" := NULL;
        NEW."installationId" := NULL;
        NEW."accountId" := NULL;
        NEW."accountType" := NULL;
        NEW."visibility" := NULL;
        NEW."connectedBy" := NULL;
        NEW."githubUserId" := NULL;
        NEW."githubLogin" := NULL;
        NEW."repositoryRole" := NULL;
        NEW."lossReason" := NULL;
        NEW."sharingConfirmedBy" := NULL;
        NEW."sharingConfirmedAt" := NULL;
        NEW."sharingTextVersion" := NULL;
    ELSIF NEW."binding" = 'app' THEN
        -- A recheck can change the login, but a new identity or target needs a disconnect.
        IF TG_OP = 'UPDATE' AND OLD."binding" = 'app' AND (
            NEW."connectedBy" IS DISTINCT FROM OLD."connectedBy"
            OR NEW."githubUserId" IS DISTINCT FROM OLD."githubUserId"
            OR NEW."appId" IS DISTINCT FROM OLD."appId"
            OR NEW."installationId" IS DISTINCT FROM OLD."installationId"
            OR NEW."accountId" IS DISTINCT FROM OLD."accountId"
            OR NEW."repositoryId" IS DISTINCT FROM OLD."repositoryId"
        ) THEN
            RAISE EXCEPTION 'github_disconnect_required' USING ERRCODE = '23514';
        END IF;
        EXECUTE format('SELECT "type" = ''TEAM'' FROM %I."Workspace" WHERE id = $1', TG_TABLE_SCHEMA)
            INTO team USING NEW."workspaceId";
        IF team IS DISTINCT FROM (NEW."sharingConfirmedBy" IS NOT NULL) THEN
            RAISE EXCEPTION 'invalid_github_sharing_confirmation' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION guard_github_connection() FROM PUBLIC;
CREATE TRIGGER "ProjectGitHubRepository_guard_connection"
BEFORE INSERT OR UPDATE ON "ProjectGitHubRepository"
FOR EACH ROW EXECUTE FUNCTION guard_github_connection();

-- Existing table grants would otherwise include all new columns.
DO $$
DECLARE
    grantee_name text;
BEGIN
    FOR grantee_name IN
        SELECT DISTINCT pg_get_userbyid(a.grantee)
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = 'guard_github_connection()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION guard_github_connection() FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        REVOKE SELECT, INSERT, UPDATE ON "ProjectGitHubRepository" FROM devws_app_runtime;
        GRANT SELECT ("workspaceId", "projectId", "revision", "binding", "repositoryId", "name",
            "url", "verifiedAt", "accessLost", "appId", "connectedBy", "githubUserId", "githubLogin",
            "repositoryRole", "sharingConfirmedBy", "sharingConfirmedAt", "sharingTextVersion")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
        GRANT INSERT ("workspaceId", "projectId", "revision", "binding", "repositoryId", "name",
            "url", "verifiedAt", "accessLost"),
            UPDATE ("revision", "binding", "repositoryId", "name", "url", "verifiedAt", "accessLost")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
