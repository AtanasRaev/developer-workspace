BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);

CREATE TABLE "ReportNotification" (
  "workspaceId" UUID NOT NULL,
  "reportId" UUID NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" = 'report_task_created'),
  "recipientUserId" UUID NOT NULL,
  PRIMARY KEY ("workspaceId", "reportId", "type"),
  FOREIGN KEY ("workspaceId", "reportId") REFERENCES "ExternalReport" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("recipientUserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ReportNotification_recipientUserId_idx" ON "ReportNotification" ("recipientUserId");

DO $access$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT DISTINCT a.grantee
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = '"ReportNotification"'::regclass AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON "ReportNotification" FROM %s',
      CASE WHEN entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
  END LOOP;
  -- The app runtime needs SELECT to show the notification in Received reports.
  -- The worker writes through the existing function and needs no new grant.
  IF to_regrole('devws_app_runtime') IS NOT NULL THEN
    GRANT SELECT ON "ReportNotification" TO devws_app_runtime;
  END IF;
END;
$access$;

CREATE OR REPLACE FUNCTION merge_outbox_process(event_id uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
DECLARE
  event "OutboxEvent"%ROWTYPE;
  completed_at timestamptz;
  owner_id uuid;
  project_archived_at timestamptz;
  timestamp_hex text;
  random_uuid text;
  task_id uuid;
BEGIN
  SELECT * INTO event FROM "OutboxEvent"
    WHERE "id" = event_id AND "claimToken" = token FOR UPDATE;
  IF NOT FOUND OR event."availableAt" <= clock_timestamp() THEN RETURN false; END IF;

  IF event."version" <> 1 THEN
    UPDATE "OutboxEvent" SET "claimToken" = NULL, "terminalAt" = clock_timestamp(),
      "failureCode" = 'unsupported_version' WHERE "id" = event_id;
    RETURN false;
  END IF;

  completed_at := clock_timestamp();
  IF event."type" = 'pull_request.merged' THEN
    INSERT INTO "OutboxConsumerCompletion" ("workspaceId", "consumer", "eventId", "completedAt")
      VALUES (event."workspaceId", 'merge_marker', event_id, completed_at)
      ON CONFLICT ("workspaceId", "consumer", "eventId") DO NOTHING;
    IF FOUND THEN
      UPDATE "GitHubPullRequestMerge" SET "readyAt" = completed_at
        WHERE "workspaceId" = event."workspaceId" AND "repositoryId" = event."repositoryId"
          AND "number" = event."number" AND "readyAt" IS NULL;
    END IF;
  ELSE
    INSERT INTO "OutboxConsumerCompletion" ("workspaceId", "consumer", "eventId", "completedAt")
      VALUES (event."workspaceId", 'report_task', event_id, completed_at)
      ON CONFLICT ("workspaceId", "consumer", "eventId") DO NOTHING;
    IF FOUND THEN
      -- Use the workspace lock before the project lock. An ownership transfer takes this lock first.
      SELECT "ownerId" INTO owner_id FROM "Workspace"
        WHERE "id" = event."workspaceId" FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'report workspace unavailable'; END IF;
      PERFORM 1 FROM "WorkspaceMember"
        WHERE "workspaceId" = event."workspaceId" AND "userId" = owner_id AND role = 'OWNER'
        FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'report owner unavailable'; END IF;

      SELECT p."archivedAt" INTO project_archived_at
        FROM "ExternalReport" r JOIN "Project" p
          ON p."workspaceId" = r."workspaceId" AND p."id" = r."projectId"
        WHERE r."workspaceId" = event."workspaceId" AND r."id" = event."reportId"
        FOR SHARE OF p;
      IF NOT FOUND THEN RAISE EXCEPTION 'report project unavailable'; END IF;
      IF project_archived_at IS NOT NULL THEN RAISE EXCEPTION 'report project archived'; END IF;
      -- Use the same timestamp and random layout as the merge enqueue UUIDv7.
      timestamp_hex := lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0');
      random_uuid := gen_random_uuid()::text;
      task_id := (substr(timestamp_hex, 1, 8) || '-' || substr(timestamp_hex, 9) ||
        '-7' || substr(random_uuid, 16))::uuid;
      INSERT INTO "Task" ("id", "workspaceId", "projectId", "creationKey", "title", "description", "type", "updatedAt")
        SELECT task_id, r."workspaceId", r."projectId", r."id", r."title", r."description", 'BUG', CURRENT_TIMESTAMP
        FROM "ExternalReport" r WHERE r."workspaceId" = event."workspaceId" AND r."id" = event."reportId";
      INSERT INTO "ReportNotification" ("workspaceId", "reportId", "type", "recipientUserId")
        VALUES (event."workspaceId", event."reportId", 'report_task_created', owner_id);
    END IF;
  END IF;

  IF event."availableAt" <= clock_timestamp() THEN
    RAISE EXCEPTION 'outbox lease expired during processing';
  END IF;
  UPDATE "OutboxEvent" SET "claimToken" = NULL, "deliveredAt" = clock_timestamp(), "failureCode" = NULL
    WHERE "id" = event_id;
  RETURN true;
END;
$$;

COMMIT;
