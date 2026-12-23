BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT INSERT ("sharingConfirmedBy", "sharingConfirmedAt", "sharingTextVersion"),
              UPDATE ("sharingConfirmedBy", "sharingConfirmedAt", "sharingTextVersion")
            ON "ProjectGitHubRepository" TO devws_app_runtime;
        GRANT UPDATE ("updatedAt") ON "Workspace" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
