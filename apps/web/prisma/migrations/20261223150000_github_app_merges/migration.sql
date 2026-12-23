BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "GitHubAppPullRequestMerge" (
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL CHECK ("repositoryId" ~ '^[1-9][0-9]{0,15}$'),
  "accountId" VARCHAR(16) NOT NULL CHECK ("accountId" ~ '^[1-9][0-9]{0,15}$'),
  "number" BIGINT NOT NULL CHECK ("number" BETWEEN 1 AND 9007199254740991),
  "mergedAt" TIMESTAMPTZ(3) NOT NULL CHECK (
    "mergedAt" >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
    AND "mergedAt" < TIMESTAMPTZ '10000-01-01 00:00:00+00'
  ),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubAppPullRequestMerge_pkey" PRIMARY KEY ("workspaceId", "repositoryId", "number"),
  CONSTRAINT "GitHubAppPullRequestMerge_project_fkey"
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubAppPullRequestMerge_project_idx" ON "GitHubAppPullRequestMerge" ("workspaceId", "projectId");

REVOKE ALL ON "GitHubAppPullRequestMerge" FROM PUBLIC;
DO $$
DECLARE
    grantee_name text;
BEGIN
    FOR grantee_name IN
        SELECT DISTINCT pg_get_userbyid(a.grantee)
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"GitHubAppPullRequestMerge"'::regclass AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON "GitHubAppPullRequestMerge" FROM %I', grantee_name);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ON "GitHubAppPullRequestMerge" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "GitHubAppPullRequestMerge" TO devws_prod_backup;
    END IF;
END
$$;
COMMIT;
