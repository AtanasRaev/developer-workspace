BEGIN;

SET LOCAL lock_timeout = '5s';

-- The operator installs the binding separately. The receiver cannot read or change it.
CREATE TABLE "GitHubWebhookBinding" (
  "singleton" BOOLEAN PRIMARY KEY DEFAULT true CHECK ("singleton"),
  "workspaceId" UUID NOT NULL,
  "installationId" VARCHAR(16) NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL,
  "accountId" VARCHAR(16) NOT NULL,
  "binding" VARCHAR(64) NOT NULL,
  CONSTRAINT "GitHubWebhookBinding_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GitHubWebhookBinding_identity_check"
    CHECK ("installationId" ~ '^[1-9][0-9]{0,15}$' AND "repositoryId" ~ '^[1-9][0-9]{0,15}$'
      AND "accountId" ~ '^[1-9][0-9]{0,15}$' AND "binding" ~ '^[a-f0-9]{64}$')
);
CREATE INDEX "GitHubWebhookBinding_workspace_idx" ON "GitHubWebhookBinding" ("workspaceId");

CREATE TABLE "GitHubWebhookDelivery" (
  "deliveryId" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "bodyDigest" VARCHAR(64) NOT NULL CHECK ("bodyDigest" ~ '^[a-f0-9]{64}$'),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubWebhookDelivery_workspace_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubWebhookDelivery_workspace_idx" ON "GitHubWebhookDelivery" ("workspaceId");

CREATE TABLE "GitHubPullRequestMerge" (
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "repositoryId" VARCHAR(16) NOT NULL CHECK ("repositoryId" ~ '^[1-9][0-9]{0,15}$'),
  "number" BIGINT NOT NULL CHECK ("number" BETWEEN 1 AND 9007199254740991),
  "mergedAt" TIMESTAMPTZ(3) NOT NULL CHECK (
    "mergedAt" >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
    AND "mergedAt" < TIMESTAMPTZ '10000-01-01 00:00:00+00'
  ),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GitHubPullRequestMerge_pkey" PRIMARY KEY ("workspaceId", "repositoryId", "number"),
  CONSTRAINT "GitHubPullRequestMerge_project_fkey"
    FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "GitHubPullRequestMerge_project_idx" ON "GitHubPullRequestMerge" ("workspaceId", "projectId");

CREATE INDEX "CompletedTimerSessionPullRequest_active_repository_number_idx"
  ON "CompletedTimerSessionPullRequest" ("workspaceId", "projectId", "repositoryId", "number")
  WHERE "removedAt" IS NULL;

-- Resolve every application relation to the migration schema. Caller and temporary schemas
-- cannot change the meaning of this function. Use the same rule for each test schema.
DO $migration$
DECLARE
  app_schema TEXT := pg_catalog.current_schema();
BEGIN
  EXECUTE pg_catalog.format($definition$
    CREATE FUNCTION %1$I.github_webhook_ingest(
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
      SELECT d."bodyDigest" INTO saved_digest FROM %1$I."GitHubWebhookDelivery" AS d
        WHERE d."deliveryId" = delivery_id;
      IF FOUND THEN
        RETURN CASE WHEN saved_digest = body_digest THEN 'duplicate' ELSE 'conflict' END;
      END IF;

      SELECT b."workspaceId" INTO bound_workspace FROM %1$I."GitHubWebhookBinding" AS b
        WHERE b."singleton" AND b."installationId" = installation_id
          AND b."repositoryId" = repository_id AND b."accountId" = account_id;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;

      -- Lock the workspace before the project, as time and archive writers do.
      SELECT w."ownerId" INTO current_owner FROM %1$I."Workspace" AS w
        WHERE w."id" = bound_workspace AND w."type" = 'PERSONAL' FOR SHARE;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;
      PERFORM 1 FROM %1$I."WorkspaceMember" AS m WHERE m."workspaceId" = bound_workspace
        AND m."userId" = current_owner AND m."role" = 'OWNER' FOR SHARE;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;

      -- Recheck the operator binding under a lock, including the original workspace.
      SELECT b."binding" INTO bound_fingerprint FROM %1$I."GitHubWebhookBinding" AS b
        WHERE b."singleton" AND b."workspaceId" = bound_workspace AND b."installationId" = installation_id
          AND b."repositoryId" = repository_id AND b."accountId" = account_id FOR SHARE;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;

      SELECT s."projectId" INTO connected_project FROM %1$I."ProjectGitHubRepository" AS s
        WHERE s."workspaceId" = bound_workspace AND s."repositoryId" = repository_id;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;
      PERFORM 1 FROM %1$I."Project" AS p WHERE p."workspaceId" = bound_workspace
        AND p."id" = connected_project AND p."archivedAt" IS NULL FOR NO KEY UPDATE;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;
      PERFORM 1 FROM %1$I."ProjectGitHubRepository" AS s WHERE s."workspaceId" = bound_workspace
        AND s."projectId" = connected_project AND s."repositoryId" = repository_id
        AND s."binding" = bound_fingerprint AND NOT s."accessLost" AND s."verifiedAt" IS NOT NULL;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;

      SELECT m."mergedAt" INTO saved_merge_time FROM %1$I."GitHubPullRequestMerge" AS m
        WHERE m."workspaceId" = bound_workspace AND m."repositoryId" = repository_id
          AND m."number" = pull_request_number;
      IF FOUND THEN
        -- A concurrent ingest may have written this delivery while we waited on the lock.
        SELECT d."bodyDigest" INTO saved_digest FROM %1$I."GitHubWebhookDelivery" AS d
          WHERE d."deliveryId" = delivery_id;
        IF FOUND AND saved_digest <> body_digest THEN RETURN 'conflict'; END IF;
        -- An unsigned delivery ID must not create another receipt for the same merge.
        RETURN CASE WHEN saved_merge_time = merge_time::timestamptz(3) THEN 'duplicate' ELSE 'conflict' END;
      END IF;
      -- Association writes use the same project lock. Store no unrelated PR activity.
      PERFORM 1 FROM %1$I."CompletedTimerSessionPullRequest" AS a
        WHERE a."workspaceId" = bound_workspace AND a."projectId" = connected_project
          AND a."repositoryId" = repository_id AND a."number" = pull_request_number
          AND a."removedAt" IS NULL;
      IF NOT FOUND THEN RETURN 'ignored'; END IF;

      INSERT INTO %1$I."GitHubWebhookDelivery" ("deliveryId", "workspaceId", "bodyDigest")
        VALUES (delivery_id, bound_workspace, body_digest) ON CONFLICT ("deliveryId") DO NOTHING;
      IF NOT FOUND THEN
        SELECT d."bodyDigest" INTO saved_digest FROM %1$I."GitHubWebhookDelivery" AS d
          WHERE d."deliveryId" = delivery_id;
        RETURN CASE WHEN saved_digest = body_digest THEN 'duplicate' ELSE 'conflict' END;
      END IF;
      INSERT INTO %1$I."GitHubPullRequestMerge" ("workspaceId", "projectId", "repositoryId", "number", "mergedAt")
        VALUES (bound_workspace, connected_project, repository_id, pull_request_number, merge_time);
      RETURN 'accepted';
    END;
    $ingest$
  $definition$, app_schema);

  EXECUTE pg_catalog.format(
    'REVOKE ALL ON FUNCTION %I.github_webhook_ingest(uuid, text, text, text, text, bigint, timestamptz) FROM PUBLIC',
    app_schema
  );
END;
$migration$;

COMMIT;
