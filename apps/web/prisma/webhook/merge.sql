-- Each call runs in its own transaction. Only the receiver sees the position.
CREATE OR REPLACE FUNCTION devws_webhook.github_webhook_merge(
  app_id text, installation_id text, repository_id text, account_id text,
  pull_request_number bigint, merge_time timestamptz, after_workspace uuid,
  OUT next_workspace uuid, OUT failed boolean
) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '750ms'
AS $merge$
DECLARE
  candidate record;
  locked_project uuid;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Webhook ingestion requires READ COMMITTED';
  END IF;
  failed := false;
  LOOP
    -- Use the same query for discovery and the fresh read under all three locks.
    SELECT s."workspaceId", s."projectId", s."connectedBy" INTO candidate
    FROM public."ProjectGitHubRepository" s
    JOIN public."Workspace" w ON w.id = s."workspaceId"
    JOIN public."Project" p ON p."workspaceId" = w.id AND p.id = s."projectId"
    WHERE (after_workspace IS NULL OR w.id > after_workspace)
      AND (next_workspace IS NULL OR (w.id = next_workspace AND p.id = locked_project))
      AND w.type = 'PERSONAL' AND w."ownerId" = s."connectedBy"
      AND p."archivedAt" IS NULL AND NOT s."accessLost"
      AND s."appId" = app_id AND s."installationId" = installation_id
      AND s."repositoryId" = repository_id AND s."accountId" = account_id
      AND EXISTS (
        SELECT FROM public."CompletedTimerSessionPullRequest" a
        WHERE a."workspaceId" = w.id AND a."projectId" = p.id
          AND a."connectionId" IS NOT NULL AND a."removedAt" IS NULL
          AND a."accountId" = account_id AND a."repositoryId" = repository_id
          AND a."number" = pull_request_number
      )
      AND NOT EXISTS (
        SELECT FROM public."GitHubAppPullRequestMerge" f
        WHERE f."workspaceId" = w.id AND f."repositoryId" = repository_id
          AND f."number" = pull_request_number
      )
    ORDER BY w.id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    EXIT WHEN next_workspace IS NOT NULL;

    next_workspace := candidate."workspaceId";
    locked_project := candidate."projectId";
    PERFORM FROM public."Workspace" WHERE id = next_workspace AND "ownerId" = candidate."connectedBy" FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM FROM public."WorkspaceMember" WHERE "workspaceId" = next_workspace
      AND "userId" = candidate."connectedBy" AND role = 'OWNER' FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM FROM public."Project" WHERE "workspaceId" = next_workspace
      AND id = locked_project FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
  END LOOP;

  INSERT INTO public."GitHubAppPullRequestMerge"
    ("workspaceId", "projectId", "repositoryId", "number", "accountId", "mergedAt")
    VALUES (next_workspace, locked_project, repository_id, pull_request_number, account_id, merge_time)
    ON CONFLICT DO NOTHING;
EXCEPTION WHEN query_canceled OR OTHERS THEN
  -- PostgreSQL rolls back this call's writes but keeps its local position.
  IF next_workspace IS NULL THEN RAISE; END IF;
  RAISE LOG 'github_webhook_merge failed: %', SQLSTATE;
  failed := true;
END;
$merge$;
