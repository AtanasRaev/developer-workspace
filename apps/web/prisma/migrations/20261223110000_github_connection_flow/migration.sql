BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "GitHubConnectionFlow" (
    "id" UUID PRIMARY KEY,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "appId" VARCHAR(16) NOT NULL,
    "revision" INTEGER NOT NULL CHECK ("revision" >= 0),
    "stateHash" VARCHAR(64) UNIQUE CHECK ("stateHash" ~ '^[a-f0-9]{64}$'),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "result" JSONB CHECK ("stateHash" IS NULL AND jsonb_typeof("result") = 'object' OR "result" IS NULL),
    UNIQUE ("workspaceId", "projectId", "userId"),
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("workspaceId", "userId") REFERENCES "WorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
    FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubConnectionFlow_sessionId_idx" ON "GitHubConnectionFlow" ("sessionId");
CREATE INDEX "GitHubConnectionFlow_expiresAt_idx" ON "GitHubConnectionFlow" ("expiresAt");

SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);

-- No caller-supplied cutoff, row data or table privileges for the hourly worker.
CREATE FUNCTION purge_github_connection_flows() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
    DELETE FROM "GitHubConnectionFlow" WHERE id IN (
        SELECT id FROM "GitHubConnectionFlow" WHERE "expiresAt" <= statement_timestamp()
        ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
    );
$$;
REVOKE ALL ON FUNCTION purge_github_connection_flows() FROM PUBLIC;
REVOKE ALL ON "GitHubConnectionFlow" FROM PUBLIC;
DO $$
DECLARE
    grantee_name text;
BEGIN
    -- Remove default grants before applying the explicit lists.
    FOR grantee_name IN
        SELECT pg_get_userbyid(a.grantee)
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"GitHubConnectionFlow"'::regclass AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON "GitHubConnectionFlow" FROM %I', grantee_name);
    END LOOP;
    FOR grantee_name IN
        SELECT pg_get_userbyid(a.grantee)
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = 'purge_github_connection_flows()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION purge_github_connection_flows() FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_outbox_worker') IS NOT NULL AND current_schema() = 'public' THEN
        GRANT EXECUTE ON FUNCTION purge_github_connection_flows() TO devws_outbox_worker;
    END IF;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE ("stateHash", "result"), DELETE ON "GitHubConnectionFlow" TO devws_app_runtime;
        GRANT SELECT ("installationId", "accountId", "accountType", "visibility", "lossReason"),
            INSERT ("appId", "installationId", "accountId", "accountType", "visibility",
                "connectedBy", "githubUserId", "githubLogin", "repositoryRole", "lossReason"),
            UPDATE ("appId", "installationId", "accountId", "accountType", "visibility",
                "connectedBy", "githubUserId", "githubLogin", "repositoryRole", "lossReason")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
