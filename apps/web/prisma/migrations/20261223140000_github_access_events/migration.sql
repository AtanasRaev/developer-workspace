BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "ProjectGitHubRepository" ADD COLUMN "recheckAt" TIMESTAMPTZ(3);
DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("recheckAt") ON "ProjectGitHubRepository" TO devws_app_runtime;
    END IF;
END
$$;

-- Keep the existing worker entry point and its execute-only grant.
SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);
CREATE OR REPLACE FUNCTION purge_github_connection_flows() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
    DELETE FROM "GitHubConnectionFlow" WHERE id IN (
        SELECT id FROM "GitHubConnectionFlow" WHERE "expiresAt" <= statement_timestamp()
        ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
    );
    DELETE FROM "GitHubPause" WHERE key IN (
        SELECT key FROM "GitHubPause" WHERE deadline < statement_timestamp() - interval '1 hour'
        ORDER BY deadline LIMIT 100 FOR UPDATE SKIP LOCKED
    );
$$;
COMMIT;
