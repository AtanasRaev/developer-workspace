BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep the migration schema and put temporary objects last. PostgreSQL searches pg_catalog first.
SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);

ALTER TABLE "GitHubPullRequestMerge" ADD COLUMN "readyAt" TIMESTAMPTZ(3);
UPDATE "GitHubPullRequestMerge" SET "readyAt" = "receivedAt";

CREATE TABLE "OutboxEvent" (
  "id" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" = 'pull_request.merged'),
  "occurredAt" TIMESTAMPTZ(3) NOT NULL,
  "actorId" UUID CHECK ("actorId" IS NULL),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "repositoryId" VARCHAR(16) NOT NULL,
  "number" BIGINT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 9),
  "claimToken" UUID,
  "deliveredAt" TIMESTAMPTZ(3),
  "terminalAt" TIMESTAMPTZ(3),
  "failureCode" TEXT CHECK ("failureCode" IN ('lease_expired', 'processing_failed', 'unsupported_version')),
  CONSTRAINT "OutboxEvent_fact_fkey" FOREIGN KEY ("workspaceId", "repositoryId", "number")
    REFERENCES "GitHubPullRequestMerge" ("workspaceId", "repositoryId", "number")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OutboxEvent_fact_type_key" UNIQUE ("workspaceId", "repositoryId", "number", "type"),
  CONSTRAINT "OutboxEvent_workspace_id_key" UNIQUE ("workspaceId", "id"),
  CHECK ("deliveredAt" IS NULL OR "terminalAt" IS NULL),
  CHECK ("claimToken" IS NULL OR ("deliveredAt" IS NULL AND "terminalAt" IS NULL))
);
CREATE INDEX "OutboxEvent_due_idx" ON "OutboxEvent" ("availableAt", "id")
  WHERE "deliveredAt" IS NULL AND "terminalAt" IS NULL;

CREATE TABLE "OutboxConsumerCompletion" (
  "workspaceId" UUID NOT NULL,
  "consumer" TEXT NOT NULL,
  "eventId" UUID NOT NULL,
  "completedAt" TIMESTAMPTZ(3) NOT NULL,
  PRIMARY KEY ("workspaceId", "consumer", "eventId"),
  CONSTRAINT "OutboxConsumerCompletion_event_fkey" FOREIGN KEY ("workspaceId", "eventId")
    REFERENCES "OutboxEvent" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "OutboxConsumerCompletion_event_idx" ON "OutboxConsumerCompletion" ("workspaceId", "eventId");

CREATE TABLE "OutboxReplay" (
  "id" UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL,
  "eventId" UUID NOT NULL,
  "operator" TEXT NOT NULL,
  "reason" TEXT NOT NULL CHECK (char_length(btrim("reason")) BETWEEN 1 AND 500 AND "reason" !~ '[[:cntrl:]]'),
  "requeuedAt" TIMESTAMPTZ(3) NOT NULL,
  "priorAttempts" INTEGER NOT NULL,
  "priorFailureCode" TEXT NOT NULL,
  CONSTRAINT "OutboxReplay_event_fkey" FOREIGN KEY ("workspaceId", "eventId")
    REFERENCES "OutboxEvent" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "OutboxReplay_event_idx" ON "OutboxReplay" ("workspaceId", "eventId");

-- Run in the ingest transaction with the migration owner's rights. The ingest role needs no grant.
CREATE FUNCTION merge_outbox_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
  timestamp_hex text := lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint), 12, '0');
  random_uuid text := gen_random_uuid()::text;
BEGIN
  INSERT INTO "OutboxEvent" ("id", "workspaceId", "type", "occurredAt", "version", "repositoryId", "number")
  VALUES (
    (substr(timestamp_hex, 1, 8) || '-' || substr(timestamp_hex, 9) ||
      '-7' || substr(random_uuid, 16))::uuid,
    NEW."workspaceId", 'pull_request.merged', NEW."mergedAt", 1, NEW."repositoryId", NEW."number"
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER merge_outbox_enqueue
  AFTER INSERT ON "GitHubPullRequestMerge"
  FOR EACH ROW EXECUTE FUNCTION merge_outbox_enqueue();

-- availableAt is the due time for an open event and the lease deadline for a claimed event.
-- An initial attempt plus eight retries are allowed. Expired claims use that same budget.
CREATE FUNCTION merge_outbox_claim() RETURNS TABLE (id uuid, token uuid)
LANGUAGE sql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
  WITH due AS (
    SELECT e."id" FROM "OutboxEvent" e
    WHERE e."deliveredAt" IS NULL AND e."terminalAt" IS NULL AND e."availableAt" <= statement_timestamp()
    ORDER BY e."availableAt", e."id"
    LIMIT 20 FOR UPDATE SKIP LOCKED
  )
  UPDATE "OutboxEvent" e SET
    "availableAt" = CASE WHEN e."attempts" = 9 THEN e."availableAt" ELSE clock_timestamp() + interval '10 minutes' END,
    "claimToken" = CASE WHEN e."attempts" = 9 THEN NULL ELSE gen_random_uuid() END,
    "attempts" = least(e."attempts" + 1, 9),
    "terminalAt" = CASE WHEN e."attempts" = 9 THEN clock_timestamp() END,
    "failureCode" = CASE WHEN e."claimToken" IS NOT NULL THEN 'lease_expired' ELSE e."failureCode" END
  FROM due WHERE e."id" = due."id"
  RETURNING e."id", e."claimToken";
$$;

CREATE FUNCTION merge_outbox_process(event_id uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
DECLARE
  event "OutboxEvent"%ROWTYPE;
  completed_at timestamptz;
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
  INSERT INTO "OutboxConsumerCompletion" ("workspaceId", "consumer", "eventId", "completedAt")
    VALUES (event."workspaceId", 'merge_marker', event_id, completed_at)
    ON CONFLICT ("workspaceId", "consumer", "eventId") DO NOTHING;
  IF FOUND THEN
    UPDATE "GitHubPullRequestMerge" SET "readyAt" = completed_at
      WHERE "workspaceId" = event."workspaceId" AND "repositoryId" = event."repositoryId"
        AND "number" = event."number" AND "readyAt" IS NULL;
  END IF;

  -- A write can wait for another transaction. Roll back the processing if the lease expired.
  IF event."availableAt" <= clock_timestamp() THEN
    RAISE EXCEPTION 'outbox lease expired during processing';
  END IF;
  UPDATE "OutboxEvent" SET "claimToken" = NULL, "deliveredAt" = clock_timestamp(), "failureCode" = NULL
    WHERE "id" = event_id;
  RETURN true;
END;
$$;

CREATE FUNCTION merge_outbox_retry(event_id uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
DECLARE
  event "OutboxEvent"%ROWTYPE;
  failed_at timestamptz;
BEGIN
  SELECT * INTO event FROM "OutboxEvent"
    WHERE "id" = event_id AND "claimToken" = token FOR UPDATE;
  failed_at := clock_timestamp();
  IF NOT FOUND OR event."availableAt" <= failed_at THEN RETURN false; END IF;

  UPDATE "OutboxEvent" SET "claimToken" = NULL, "failureCode" = 'processing_failed',
    "terminalAt" = CASE WHEN event."attempts" = 9 THEN failed_at END,
    "availableAt" = failed_at + interval '1 second' *
      (least(3600, 60 * power(2, event."attempts" - 1)) * (0.5 + random() / 2))
    WHERE "id" = event_id;
  RETURN true;
END;
$$;

CREATE FUNCTION merge_outbox_unhealthy(batch_ids uuid[]) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path FROM CURRENT AS $$
  SELECT EXISTS (
    SELECT FROM "OutboxEvent" WHERE "terminalAt" IS NOT NULL OR
      ("deliveredAt" IS NULL AND "createdAt" < statement_timestamp() - interval '2 hours') OR
      ("id" = ANY(batch_ids) AND "deliveredAt" > "createdAt" + interval '2 hours')
  );
$$;

-- Keep requeue with the database owner. The worker does not need this operation.
CREATE FUNCTION merge_outbox_requeue(event_id uuid, reason text) RETURNS boolean
LANGUAGE plpgsql SET search_path FROM CURRENT SET lock_timeout = '2s' AS $$
DECLARE
  event "OutboxEvent"%ROWTYPE;
  requeued_at timestamptz;
BEGIN
  SELECT * INTO event FROM "OutboxEvent" WHERE "id" = event_id AND "terminalAt" IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  requeued_at := clock_timestamp();
  INSERT INTO "OutboxReplay" ("id", "workspaceId", "eventId", "operator", "reason",
    "requeuedAt", "priorAttempts", "priorFailureCode")
  VALUES (gen_random_uuid(), event."workspaceId", event_id, session_user, btrim(reason),
    requeued_at, event."attempts", event."failureCode");
  UPDATE "OutboxEvent" SET "attempts" = 0, "availableAt" = requeued_at,
    "terminalAt" = NULL, "failureCode" = NULL WHERE "id" = event_id;
  RETURN true;
END;
$$;

-- Keep the new objects owner-only even if the migration owner has custom default grants.
DO $access$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT DISTINCT 'FUNCTION' AS kind, p.oid::regprocedure::text AS target, a.grantee
    FROM pg_proc p
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid IN (
      'merge_outbox_enqueue()'::regprocedure,
      'merge_outbox_claim()'::regprocedure,
      'merge_outbox_process(uuid,uuid)'::regprocedure,
      'merge_outbox_retry(uuid,uuid)'::regprocedure,
      'merge_outbox_unhealthy(uuid[])'::regprocedure,
      'merge_outbox_requeue(uuid,text)'::regprocedure
    ) AND a.grantee <> p.proowner
    UNION
    SELECT DISTINCT 'TABLE', c.oid::regclass::text, a.grantee
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid IN (
      '"OutboxEvent"'::regclass, '"OutboxConsumerCompletion"'::regclass, '"OutboxReplay"'::regclass
    ) AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM %s', entry.kind, entry.target,
      CASE WHEN entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
  END LOOP;
END;
$access$;

COMMIT;
