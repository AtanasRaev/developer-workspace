-- The operator installs this as devws_webhook_owner. All application tables are qualified.
CREATE OR REPLACE FUNCTION devws_webhook.github_webhook_ingest(
  delivery_id uuid, body_digest text, installation_id text, repository_id text,
  account_id text, pull_request_number bigint, merge_time timestamptz
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '2s'
AS $ingest$
DECLARE
  saved_digest text;
  bound_workspace uuid;
  bound_fingerprint text;
  current_owner uuid;
  connected_project uuid;
  saved_merge_time timestamptz;
BEGIN
  -- At READ COMMITTED the read after the project lock sees a disconnect that just committed.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Webhook ingestion requires READ COMMITTED';
  END IF;
  IF delivery_id IS NULL OR body_digest IS NULL OR body_digest !~ '^[a-f0-9]{64}$'
    OR installation_id IS NULL OR installation_id !~ '^[1-9][0-9]{0,15}$'
    OR repository_id IS NULL OR repository_id !~ '^[1-9][0-9]{0,15}$'
    OR account_id IS NULL OR account_id !~ '^[1-9][0-9]{0,15}$'
    OR pull_request_number IS NULL OR pull_request_number NOT BETWEEN 1 AND 9007199254740991
    OR merge_time IS NULL OR merge_time < TIMESTAMPTZ '0001-01-01 00:00:00+00'
    OR merge_time > TIMESTAMPTZ '9999-12-31 23:59:59.999+00'
  THEN
    RETURN 'ignored';
  END IF;

  -- The accepted delivery can be acknowledged even if the connection is now unavailable.
  SELECT d."bodyDigest" INTO saved_digest FROM public."GitHubWebhookDelivery" AS d
    WHERE d."deliveryId" = delivery_id;
  IF FOUND THEN
    RETURN CASE WHEN saved_digest = body_digest THEN 'duplicate' ELSE 'conflict' END;
  END IF;

  SELECT b."workspaceId" INTO bound_workspace FROM public."GitHubWebhookBinding" AS b
    WHERE b."singleton" AND b."installationId" = installation_id
      AND b."repositoryId" = repository_id AND b."accountId" = account_id;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;

  -- Lock the workspace before the project, as time and archive writers do.
  SELECT w."ownerId" INTO current_owner FROM public."Workspace" AS w
    WHERE w."id" = bound_workspace AND w."type" = 'PERSONAL' FOR SHARE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  PERFORM 1 FROM public."WorkspaceMember" AS m WHERE m."workspaceId" = bound_workspace
    AND m."userId" = current_owner AND m."role" = 'OWNER' FOR SHARE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;

  -- Recheck the operator binding under a lock, including the original workspace.
  SELECT b."binding" INTO bound_fingerprint FROM public."GitHubWebhookBinding" AS b
    WHERE b."singleton" AND b."workspaceId" = bound_workspace AND b."installationId" = installation_id
      AND b."repositoryId" = repository_id AND b."accountId" = account_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;

  SELECT s."projectId" INTO connected_project FROM public."ProjectGitHubRepository" AS s
    WHERE s."workspaceId" = bound_workspace AND s."repositoryId" = repository_id;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  PERFORM 1 FROM public."Project" AS p WHERE p."workspaceId" = bound_workspace
    AND p."id" = connected_project AND p."archivedAt" IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  PERFORM 1 FROM public."ProjectGitHubRepository" AS s WHERE s."workspaceId" = bound_workspace
    AND s."projectId" = connected_project AND s."repositoryId" = repository_id
    AND s."binding" = bound_fingerprint AND NOT s."accessLost" AND s."verifiedAt" IS NOT NULL;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;

  SELECT m."mergedAt" INTO saved_merge_time FROM public."GitHubPullRequestMerge" AS m
    WHERE m."workspaceId" = bound_workspace AND m."repositoryId" = repository_id
      AND m."number" = pull_request_number;
  IF FOUND THEN
    -- A concurrent ingest may have written this delivery while we waited on the lock.
    SELECT d."bodyDigest" INTO saved_digest FROM public."GitHubWebhookDelivery" AS d
      WHERE d."deliveryId" = delivery_id;
    IF FOUND AND saved_digest <> body_digest THEN RETURN 'conflict'; END IF;
    -- An unsigned delivery ID must not create another receipt for the same merge.
    RETURN CASE WHEN saved_merge_time = merge_time::timestamptz(3) THEN 'duplicate' ELSE 'conflict' END;
  END IF;
  -- Association writes use the same project lock. Store no unrelated PR activity.
  PERFORM 1 FROM public."CompletedTimerSessionPullRequest" AS a
    WHERE a."workspaceId" = bound_workspace AND a."projectId" = connected_project
      AND a."repositoryId" = repository_id AND a."number" = pull_request_number
      AND a."removedAt" IS NULL AND a."connectionId" IS NULL;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;

  INSERT INTO public."GitHubWebhookDelivery" ("deliveryId", "workspaceId", "bodyDigest")
    VALUES (delivery_id, bound_workspace, body_digest) ON CONFLICT ("deliveryId") DO NOTHING;
  IF NOT FOUND THEN
    SELECT d."bodyDigest" INTO saved_digest FROM public."GitHubWebhookDelivery" AS d
      WHERE d."deliveryId" = delivery_id;
    RETURN CASE WHEN saved_digest = body_digest THEN 'duplicate' ELSE 'conflict' END;
  END IF;
  INSERT INTO public."GitHubPullRequestMerge" ("workspaceId", "projectId", "repositoryId", "number", "mergedAt")
    VALUES (bound_workspace, connected_project, repository_id, pull_request_number, merge_time);
  RETURN 'accepted';
END;
$ingest$;
