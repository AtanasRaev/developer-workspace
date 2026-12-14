BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);

-- expand-contract-approved: add report events to the existing outbox.
CREATE TABLE "ExternalReport" (
  "id" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "externalId" VARCHAR(128) NOT NULL CHECK ("externalId" COLLATE "C" ~ '^[A-Za-z0-9._:-]{1,128}$'),
  "title" VARCHAR(200) NOT NULL CHECK (char_length("title") > 0),
  "description" VARCHAR(4000),
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("workspaceId", "projectId") REFERENCES "Project" ("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  UNIQUE ("workspaceId", "id"),
  UNIQUE ("workspaceId", "projectId", "externalId")
);

ALTER TABLE "OutboxEvent"
  ADD COLUMN "reportId" UUID,
  ADD CONSTRAINT "OutboxEvent_workspaceId_reportId_fkey" FOREIGN KEY ("workspaceId", "reportId")
    REFERENCES "ExternalReport" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "OutboxEvent_workspaceId_reportId_key" UNIQUE ("workspaceId", "reportId"),
  ADD CONSTRAINT "OutboxEvent_reference_check" CHECK (
    ("type" = 'pull_request.merged' AND "repositoryId" IS NOT NULL AND "number" IS NOT NULL AND "reportId" IS NULL)
    OR ("type" = 'report.received' AND "repositoryId" IS NULL AND "number" IS NULL AND "reportId" IS NOT NULL)
  ),
  ALTER COLUMN "repositoryId" DROP NOT NULL,
  ALTER COLUMN "number" DROP NOT NULL;
ALTER TABLE "OutboxEvent" DROP CONSTRAINT "OutboxEvent_type_check";
ALTER TABLE "OutboxEvent" ADD CONSTRAINT "OutboxEvent_type_check"
  CHECK ("type" IN ('pull_request.merged', 'report.received'));
ALTER TABLE "OutboxEvent" VALIDATE CONSTRAINT "OutboxEvent_type_check";
ALTER TABLE "OutboxEvent" VALIDATE CONSTRAINT "OutboxEvent_reference_check";

-- A report and its event have the same internal UUID. The event has no report text.
CREATE FUNCTION report_outbox_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO "OutboxEvent" ("id", "workspaceId", "type", "occurredAt", "version", "reportId")
    VALUES (NEW."id", NEW."workspaceId", 'report.received', NEW."receivedAt", 1, NEW."id");
  RETURN NEW;
END;
$$;
CREATE TRIGGER report_outbox_enqueue
  AFTER INSERT ON "ExternalReport"
  FOR EACH ROW EXECUTE FUNCTION report_outbox_enqueue();

DO $access$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT DISTINCT 'FUNCTION' AS kind, p.oid::regprocedure::text AS target, a.grantee
    FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid = 'report_outbox_enqueue()'::regprocedure AND a.grantee <> p.proowner
    UNION
    SELECT DISTINCT 'TABLE', c.oid::regclass::text, a.grantee
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = '"ExternalReport"'::regclass AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM %s', entry.kind, entry.target,
      CASE WHEN entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
  END LOOP;
  IF to_regrole('devws_app_runtime') IS NOT NULL THEN
    GRANT SELECT, INSERT ON "ExternalReport" TO devws_app_runtime;
  END IF;
END;
$access$;

CREATE OR REPLACE FUNCTION merge_outbox_process(event_id uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
DECLARE
  event "OutboxEvent"%ROWTYPE;
  completed_at timestamptz;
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
