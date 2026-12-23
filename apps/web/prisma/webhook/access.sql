-- Only the App receiver calls this function. Do not return a match count.
CREATE OR REPLACE FUNCTION devws_webhook.github_webhook_access(
  app_id text, installation_id text, account_id text, repository_ids text[]
) RETURNS text
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '750ms'
AS $access$
  -- Lock only matching connections, always in primary key order. PostgreSQL
  -- checks the predicates again if a concurrent writer changes a waiting row.
  WITH targets AS (
    SELECT s."workspaceId", s."projectId"
    FROM public."ProjectGitHubRepository" s
    JOIN public."Workspace" w ON w.id = s."workspaceId"
    WHERE w.type = 'PERSONAL' AND NOT s."accessLost"
      AND s."appId" = app_id AND s."installationId" = installation_id
      AND (account_id IS NULL OR s."accountId" = account_id)
      AND (repository_ids IS NULL OR s."repositoryId" = ANY(repository_ids))
    ORDER BY s."workspaceId", s."projectId" FOR NO KEY UPDATE OF s
  )
  UPDATE public."ProjectGitHubRepository" s SET "recheckAt" = clock_timestamp()
  FROM targets t WHERE s."workspaceId" = t."workspaceId" AND s."projectId" = t."projectId";
  SELECT 'recheck'::text;
$access$;
