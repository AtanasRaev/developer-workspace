BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "ProjectGitHubRepository"
    VALIDATE CONSTRAINT "ProjectGitHubRepository_connection_check",
    VALIDATE CONSTRAINT "ProjectGitHubRepository_connector_fkey";
COMMIT;
