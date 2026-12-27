BEGIN;
SET LOCAL lock_timeout = '500ms';

-- Take the device lock before the FK or any child lock. A cascade or a
-- direct insert can already hold a child lock and need the device next.
DO $locks$
DECLARE
    deadline timestamptz := clock_timestamp() + interval '20 seconds';
BEGIN
    WHILE clock_timestamp() < deadline LOOP
        BEGIN
            LOCK TABLE "HerdrDevice" IN ACCESS EXCLUSIVE MODE;
            LOCK TABLE "HerdrSubmission" IN ACCESS EXCLUSIVE MODE NOWAIT;
            LOCK TABLE "HerdrAssociation" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
            LOCK TABLE "HerdrCoverage" IN ACCESS EXCLUSIVE MODE NOWAIT;
            -- The outer transaction keeps all locks through COMMIT.
            RETURN;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            -- Roll back this attempt and release its locks before sleeping.
            NULL;
        END;
        PERFORM pg_sleep(0.15);
    END LOOP;
    RAISE EXCEPTION 'Could not lock the Herdr device, submission, association and coverage tables within 20 seconds'
        USING ERRCODE = '55P03';
END;
$locks$;

SET LOCAL lock_timeout = '2s';

CREATE TABLE "HerdrAgentSession" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "agentSessionId" uuid NOT NULL,
    "slotId" text NOT NULL CHECK ("slotId" COLLATE "C" ~ '^[0-9a-f]{64}$'),
    provider text NOT NULL CHECK (provider IN ('herdr','herdr-core')),
    "agentType" text NOT NULL CHECK ("agentType" IN ('claude','codex','opencode','pi','unknown')),
    "firstStreamId" uuid NOT NULL,
    ended boolean NOT NULL DEFAULT false,
    PRIMARY KEY ("workspaceId", "deviceId", "agentSessionId"),
    CONSTRAINT "HerdrAgentSession_device_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", id) ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "HerdrAgentSession_open_slot"
    ON "HerdrAgentSession" ("workspaceId", "deviceId", "slotId") WHERE NOT ended;

-- Constant defaults leave existing rows in legacy mode without a rewrite.
ALTER TABLE "HerdrDevice" ADD COLUMN "storedSessions" integer NOT NULL DEFAULT 0;
ALTER TABLE "HerdrCoverage" ADD COLUMN "carryUntil" timestamptz(3);
ALTER TABLE "HerdrSubmission"
    ADD COLUMN "durableSessions" boolean NOT NULL DEFAULT false,
    ADD COLUMN "endedSessionIds" uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN "baselineAttention" integer[] NOT NULL DEFAULT '{}';

-- The observation guard has locked the device. Run before accept changes it.
CREATE FUNCTION guard_herdr_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    added integer;
    remaining integer;
    stored integer;
    durable boolean;
BEGIN
    IF NEW.kind <> 'baseline' AND (NEW."durableSessions" OR cardinality(NEW."endedSessionIds") > 0) THEN
        RETURN NULL;
    END IF;
    IF NEW.kind = 'observations' THEN
        SELECT b."durableSessions" INTO durable FROM "HerdrSubmission" b
        WHERE b."workspaceId" = NEW."workspaceId" AND b."deviceId" = NEW."deviceId"
            AND b."streamId" = NEW."streamId" AND b.sequence = 0;
        IF durable THEN
            -- Only a baseline can change the set. The current state contains
            -- exactly the last durable inventory for an accepted stream.
            IF EXISTS (
                SELECT FROM jsonb_array_elements(NEW.observations) r
                LEFT JOIN "HerdrAgentState" a ON a."workspaceId" = NEW."workspaceId"
                    AND a."deviceId" = NEW."deviceId" AND a."agentSessionId" = r->>'agentSessionId'
                WHERE a."agentSessionId" IS NULL OR a."agentType" IS DISTINCT FROM r->>'agentType'
                    OR a."latestReading"->>'slotId' IS DISTINCT FROM r->>'slotId'
                    OR r->>'slotId' IS NULL
            ) THEN RETURN NULL; END IF;
            RETURN NEW;
        END IF;
    END IF;
    IF NOT NEW."durableSessions" THEN
        IF cardinality(NEW."endedSessionIds") > 0 OR EXISTS (
            SELECT FROM jsonb_array_elements(NEW.observations) r WHERE r ? 'slotId'
        ) THEN RETURN NULL; END IF;
        RETURN NEW;
    END IF;
    IF cardinality(NEW."endedSessionIds") > 256 THEN RETURN NULL; END IF;

    SELECT d."storedSessions" INTO stored FROM "HerdrDevice" d
    WHERE d."workspaceId" = NEW."workspaceId" AND d.id = NEW."deviceId";
    IF EXISTS (
        SELECT FROM "HerdrCoverage" c WHERE c."workspaceId" = NEW."workspaceId"
            AND c."deviceId" = NEW."deviceId" AND NEW."sentAt" < c."deviceTimeHighWaterAt"
    ) THEN RETURN NULL; END IF;

    -- Enforce observation order even without the optional bound header.
    IF NOT NEW."gapBeforeBaseline" AND EXISTS (
        SELECT FROM "HerdrCoverage" c
        JOIN "HerdrAgentState" a USING ("workspaceId", "deviceId", "periodSequence")
        JOIN jsonb_array_elements(NEW.observations) r ON a."agentSessionId" = r->>'agentSessionId'
        WHERE c."workspaceId" = NEW."workspaceId" AND c."deviceId" = NEW."deviceId"
            AND c."heartbeatReceivedAt" IS NOT NULL AND a."latestReading" ? 'slotId'
            AND a."maxObservedAt" = NEW."sentAt" AND r->>'status' NOT IN ('unknown', a.status)
    ) THEN RETURN NULL; END IF;

    -- An exit refers to a run this device has already submitted. Repeating an exit is safe.
    IF EXISTS (
        SELECT FROM unnest(NEW."endedSessionIds") AS exited(id)
        WHERE NOT EXISTS (
            SELECT FROM "HerdrAgentSession" s WHERE s."workspaceId" = NEW."workspaceId"
                AND s."deviceId" = NEW."deviceId" AND s."agentSessionId" = exited.id
        )
    ) THEN RETURN NULL; END IF;

    WITH inventory AS MATERIALIZED (
        SELECT (r->>'agentSessionId')::uuid AS id, r->>'slotId' AS slot,
            r->>'provider' AS provider, r->>'agentType' AS agent_type
        FROM jsonb_array_elements(NEW.observations) r
    ), checked AS (
        SELECT i.*, s."agentSessionId" IS NULL AS fresh,
            s.ended OR (s."slotId", s.provider, s."agentType") <> (i.slot, i.provider, i.agent_type) AS conflict
        FROM inventory i LEFT JOIN "HerdrAgentSession" s ON s."workspaceId" = NEW."workspaceId"
            AND s."deviceId" = NEW."deviceId" AND s."agentSessionId" = i.id
    )
    SELECT count(*) FILTER (WHERE fresh) INTO added FROM checked
    HAVING count(*) = count(DISTINCT id) AND count(*) = count(DISTINCT slot)
        AND NOT coalesce(bool_or(conflict OR id = ANY(NEW."endedSessionIds")
            OR slot COLLATE "C" !~ '^[0-9a-f]{64}$'), false);
    IF NOT FOUND OR stored + added > 65536 THEN RETURN NULL; END IF;

    SELECT count(*) INTO remaining FROM "HerdrAgentSession" s
    WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId" AND NOT s.ended
        AND NOT (s."agentSessionId" = ANY(NEW."endedSessionIds"))
        AND NOT EXISTS (
            SELECT FROM jsonb_array_elements(NEW.observations) r
            WHERE r->>'slotId' = s."slotId" AND r->>'agentSessionId' <> s."agentSessionId"::text
        );
    IF remaining + added > 256 THEN RETURN NULL; END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "HerdrSubmission_02_sessions"
BEFORE INSERT ON "HerdrSubmission"
FOR EACH ROW WHEN (NEW.kind IN ('baseline', 'observations') OR NEW."durableSessions"
    OR cardinality(NEW."endedSessionIds") > 0)
EXECUTE FUNCTION guard_herdr_sessions();

-- Keep A4 ordering, renewal and freshness rules. Only legacy readings
-- require consecutive state samples within 90 seconds. The session guard
-- enforces slot presence throughout each durable stream.
CREATE OR REPLACE FUNCTION apply_herdr_activity(receipt "HerdrSubmission", emit_attention boolean) RETURNS integer[]
LANGUAGE plpgsql AS $$
DECLARE
    coverage "HerdrCoverage"%ROWTYPE;
    agent "HerdrAgentState"%ROWTYPE;
    sample record;
    agent_id text;
    sample_status text;
    sample_type text;
    sample_time timestamptz(3);
    sample_period integer;
    in_order boolean;
    positions integer[] := '{}';
BEGIN
    IF receipt.kind = 'baseline' THEN
        DELETE FROM "HerdrAgentState"
        WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId";
        INSERT INTO "HerdrCoverage" AS previous (
            "workspaceId", "deviceId", "streamId", "baselineReceivedAt", "periodSequence",
            "startedAt", "deviceTimeHighWaterAt", "needsRenewal"
        ) VALUES (
            receipt."workspaceId", receipt."deviceId", receipt."streamId", receipt."receivedAt", 0,
            receipt."sentAt", receipt."sentAt", false
        ) ON CONFLICT ("workspaceId", "deviceId") DO UPDATE SET
            "streamId" = excluded."streamId", "baselineReceivedAt" = excluded."baselineReceivedAt",
            "periodSequence" = 0,
            "startedAt" = greatest(excluded."startedAt", previous."deviceTimeHighWaterAt"),
            "carryUntil" = CASE WHEN receipt."durableSessions" AND NOT receipt."gapBeforeBaseline"
                AND previous."heartbeatReceivedAt" > receipt."receivedAt" - interval '90 seconds'
                THEN previous."heartbeatReceivedAt" + interval '90 seconds' END,
            "needsRenewal" = false, "heartbeatReceivedAt" = NULL, "heartbeatObservedAt" = NULL;
    END IF;

    SELECT * INTO coverage FROM "HerdrCoverage"
    WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
        AND "streamId" = receipt."streamId";
    IF NOT FOUND THEN
        RETURN positions;
    END IF;

    coverage."deviceTimeHighWaterAt" := greatest(coverage."deviceTimeHighWaterAt", receipt."sentAt");
    IF receipt.kind = 'gap' OR (
        NOT coverage."needsRenewal" AND receipt."receivedAt" >=
            coalesce(coverage."heartbeatReceivedAt", coverage."baselineReceivedAt") + interval '90 seconds'
    ) THEN
        coverage."periodSequence" := receipt.sequence;
        coverage."needsRenewal" := true;
        coverage."heartbeatReceivedAt" := NULL;
        coverage."heartbeatObservedAt" := NULL;
    END IF;
    -- An inventory change cannot extend the prior heartbeat. If it expired,
    -- only the new baseline can supply evidence. Historical markers stay put.
    IF coverage."carryUntil" IS NOT NULL AND receipt.kind IN ('heartbeat', 'gap') THEN
        IF receipt."receivedAt" >= coverage."carryUntil" THEN
            UPDATE "HerdrAgentState" SET
                "attentionReceiptId" = NULL, "attentionAt" = NULL, "attentionReceivedAt" = NULL,
                "attentionSequence" = NULL, "attentionPosition" = NULL,
                "workingSince" = CASE WHEN "workingSince" IS NOT NULL THEN "maxObservedAt" END
            WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
                AND ("attentionAt" IS NOT NULL OR "workingSince" < "maxObservedAt");
        END IF;
        coverage."carryUntil" := NULL;
    END IF;
    IF receipt.kind = 'heartbeat' THEN
        IF coverage."needsRenewal" THEN
            coverage."startedAt" := coverage."deviceTimeHighWaterAt";
            coverage."needsRenewal" := false;
        END IF;
        coverage."heartbeatReceivedAt" := receipt."receivedAt";
        coverage."heartbeatObservedAt" := receipt."sentAt";
    END IF;

    IF receipt.kind = 'baseline' OR coverage."heartbeatReceivedAt" IS NOT NULL THEN
        sample_period := coverage."periodSequence";
    END IF;

    FOR sample IN
        SELECT value, position::integer
        FROM jsonb_array_elements(receipt.observations) WITH ORDINALITY AS o(value, position)
        ORDER BY position
    LOOP
        agent_id := sample.value->>'agentSessionId';
        sample_status := sample.value->>'status';
        sample_type := sample.value->>'agentType';
        -- The API validates the batch. Skip incomplete legacy data at upgrade.
        IF agent_id IS NULL OR sample_status IS NULL OR sample_type IS NULL
            OR pg_input_is_valid(sample.value->>'observedAt', 'timestamptz') IS DISTINCT FROM true THEN
            CONTINUE;
        END IF;
        sample_time := (sample.value->>'observedAt')::timestamptz;
        coverage."deviceTimeHighWaterAt" := greatest(coverage."deviceTimeHighWaterAt", sample_time);
        -- Both times come from the device clock. Older samples stay in history.
        IF sample_time < coverage."startedAt" THEN
            CONTINUE;
        END IF;

        SELECT * INTO agent FROM "HerdrAgentState"
        WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
            AND "agentSessionId" = agent_id;
        in_order := NOT FOUND OR sample_time > agent."maxObservedAt"
            OR (sample_status = 'unknown' AND sample_time = agent."maxObservedAt");

        IF agent."periodSequence" IS DISTINCT FROM sample_period OR sample_period IS NULL THEN
            agent."attentionReceiptId" := NULL;
            agent."attentionReceivedAt" := NULL;
            agent."attentionSequence" := NULL;
            agent."attentionPosition" := NULL;
            agent."attentionAt" := NULL;
            agent."workingSince" := NULL;
            agent."periodSequence" := NULL;
        END IF;
        IF in_order THEN
            IF sample_status <> 'blocked' OR agent."agentType" <> sample_type
                OR agent."attentionAt" <= receipt."receivedAt" - interval '90 seconds' THEN
                agent."attentionReceiptId" := NULL;
                agent."attentionReceivedAt" := NULL;
                agent."attentionSequence" := NULL;
                agent."attentionPosition" := NULL;
                agent."attentionAt" := NULL;
            END IF;
            IF emit_attention AND sample_status = 'blocked'
                AND coverage."heartbeatReceivedAt" IS NOT NULL
                AND agent."periodSequence" = sample_period
                AND agent."status" IN ('working', 'idle', 'done') AND agent."agentType" = sample_type
                AND (sample.value ? 'slotId' OR sample_time <= agent."maxObservedAt" + interval '90 seconds')
                AND sample_time <= receipt."receivedAt" + interval '5 seconds'
                AND sample_time > receipt."receivedAt" - interval '90 seconds' THEN
                positions := array_append(positions, sample.position);
                agent."attentionReceiptId" := receipt.id;
                agent."attentionReceivedAt" := receipt."receivedAt";
                agent."attentionSequence" := receipt.sequence;
                agent."attentionPosition" := sample.position;
                agent."attentionAt" := sample_time;
            END IF;
            IF sample_status = 'working' AND sample_period IS NOT NULL THEN
                IF agent."agentType" IS DISTINCT FROM sample_type
                    OR (NOT (sample.value ? 'slotId') AND sample_time > agent."maxObservedAt" + interval '90 seconds') THEN
                    agent."workingSince" := NULL;
                END IF;
                agent."workingSince" := coalesce(agent."workingSince", sample_time);
            ELSE
                agent."workingSince" := NULL;
            END IF;
            agent."status" := sample_status;
            agent."agentType" := sample_type;
            agent.sequence := receipt.sequence;
            agent.position := sample.position;
            agent."maxObservedAt" := sample_time;
            agent."periodSequence" := sample_period;
        ELSIF sample_time < agent."maxObservedAt" OR agent."status" <> sample_status
            OR agent."agentType" <> sample_type THEN
            agent."workingSince" := NULL;
        END IF;

        INSERT INTO "HerdrAgentState" (
            "workspaceId", "deviceId", "agentSessionId", "latestReading", status, "agentType",
            sequence, position, "maxObservedAt", "periodSequence", "attentionReceiptId",
            "attentionReceivedAt", "attentionSequence", "attentionPosition", "attentionAt", "workingSince"
        ) VALUES (
            receipt."workspaceId", receipt."deviceId", agent_id, sample.value,
            agent.status, agent."agentType", agent.sequence, agent.position, agent."maxObservedAt",
            agent."periodSequence", agent."attentionReceiptId", agent."attentionReceivedAt",
            agent."attentionSequence", agent."attentionPosition",
            agent."attentionAt", agent."workingSince"
        ) ON CONFLICT ("workspaceId", "deviceId", "agentSessionId") DO UPDATE SET
            "latestReading" = excluded."latestReading", status = excluded.status,
            "agentType" = excluded."agentType", sequence = excluded.sequence, position = excluded.position,
            "maxObservedAt" = excluded."maxObservedAt", "periodSequence" = excluded."periodSequence",
            "attentionReceiptId" = excluded."attentionReceiptId", "attentionReceivedAt" = excluded."attentionReceivedAt",
            "attentionSequence" = excluded."attentionSequence", "attentionPosition" = excluded."attentionPosition",
            "attentionAt" = excluded."attentionAt", "workingSince" = excluded."workingSince";
    END LOOP;
    UPDATE "HerdrCoverage" SET
        "periodSequence" = coverage."periodSequence", "startedAt" = coverage."startedAt",
        "deviceTimeHighWaterAt" = coverage."deviceTimeHighWaterAt", "needsRenewal" = coverage."needsRenewal",
        "heartbeatReceivedAt" = coverage."heartbeatReceivedAt",
        "heartbeatObservedAt" = coverage."heartbeatObservedAt", "carryUntil" = coverage."carryUntil"
    WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
        AND ("periodSequence", "startedAt", "deviceTimeHighWaterAt", "needsRenewal",
            "heartbeatReceivedAt", "heartbeatObservedAt", "carryUntil") IS DISTINCT FROM
            (coverage."periodSequence", coverage."startedAt", coverage."deviceTimeHighWaterAt", coverage."needsRenewal",
            coverage."heartbeatReceivedAt", coverage."heartbeatObservedAt", coverage."carryUntil");
    RETURN positions;
END;
$$;

CREATE OR REPLACE FUNCTION mark_herdr_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    previous "HerdrAgentState"[];
    added integer;
BEGIN
    IF NEW."durableSessions" THEN
        UPDATE "HerdrAgentSession" s SET ended = true
        WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId" AND NOT s.ended
            AND (s."agentSessionId" = ANY(NEW."endedSessionIds") OR EXISTS (
                SELECT FROM jsonb_array_elements(NEW.observations) r
                WHERE r->>'slotId' = s."slotId" AND r->>'agentSessionId' <> s."agentSessionId"::text
            ));
        INSERT INTO "HerdrAgentSession" ("workspaceId", "deviceId", "agentSessionId",
            "slotId", provider, "agentType", "firstStreamId")
        SELECT NEW."workspaceId", NEW."deviceId", (r->>'agentSessionId')::uuid,
            r->>'slotId', r->>'provider', r->>'agentType', NEW."streamId"
        FROM jsonb_array_elements(NEW.observations) r
        ON CONFLICT ("workspaceId", "deviceId", "agentSessionId") DO NOTHING;
        GET DIAGNOSTICS added = ROW_COUNT;
        IF added > 0 THEN
            UPDATE "HerdrDevice" SET "storedSessions" = "storedSessions" + added
            WHERE "workspaceId" = NEW."workspaceId" AND id = NEW."deviceId";
        END IF;

        IF NOT NEW."gapBeforeBaseline" THEN
            SELECT array_agg(a) INTO previous FROM "HerdrAgentState" a
            JOIN "HerdrCoverage" c USING ("workspaceId", "deviceId", "periodSequence")
            WHERE a."workspaceId" = NEW."workspaceId" AND a."deviceId" = NEW."deviceId"
                AND a."latestReading" ? 'slotId'
                AND c."heartbeatReceivedAt" > NEW."receivedAt" - interval '90 seconds'
                AND NOT c."needsRenewal";
        END IF;
    END IF;

    NEW."attentionPositions" := apply_herdr_activity(NEW, true);
    IF previous IS NOT NULL THEN
        -- A new stream still needs its own heartbeat. Preserve the original
        -- alert deadline and receipt. Sequence one is reserved for its first
        -- heartbeat and is the smallest positive cursor sequence.
        WITH matches AS (
            SELECT prior.*, a.status AS current_status,
                prior."latestReading"->>'status' = prior.status
                    AND (prior."latestReading"->>'observedAt')::timestamptz = prior."maxObservedAt"
                    AND prior.status IN ('working', 'idle', 'done') AND a.status = 'blocked'
                    AND a."maxObservedAt" > prior."maxObservedAt"
                    AND a."maxObservedAt" <= NEW."receivedAt" + interval '5 seconds'
                    AND a."maxObservedAt" > NEW."receivedAt" - interval '90 seconds' AS transition
            FROM unnest(previous) prior JOIN "HerdrAgentState" a
                USING ("workspaceId", "deviceId", "agentSessionId")
            WHERE prior."agentType" = a."agentType"
        ), carried AS (
            UPDATE "HerdrAgentState" a SET
                "workingSince" = CASE WHEN m.current_status = 'working'
                    THEN coalesce(m."workingSince", a."workingSince") END,
                "attentionReceiptId" = CASE WHEN m.transition THEN NEW.id ELSE m."attentionReceiptId" END,
                "attentionAt" = CASE WHEN m.transition THEN NEW."sentAt" ELSE m."attentionAt" END,
                "attentionReceivedAt" = CASE WHEN m.transition THEN NEW."receivedAt" ELSE m."attentionReceivedAt" END,
                "attentionSequence" = CASE WHEN m.transition THEN 1 ELSE m."attentionSequence" END,
                "attentionPosition" = CASE WHEN m.transition THEN a.position ELSE m."attentionPosition" END
            FROM matches m
            WHERE a."workspaceId" = NEW."workspaceId" AND a."deviceId" = NEW."deviceId"
                AND a."agentSessionId" = m."agentSessionId"
                AND (m.transition OR (m.current_status = 'working' AND m.status = 'working')
                    OR (m.current_status = 'blocked' AND m.status = 'blocked'
                        AND m."attentionReceiptId" IS NOT NULL
                        AND m."attentionAt" > NEW."receivedAt" - interval '90 seconds'))
            RETURNING a.position, m.transition
        )
        SELECT coalesce(array_agg(position ORDER BY position) FILTER (WHERE transition), '{}')
            INTO NEW."baselineAttention" FROM carried;
    END IF;
    RETURN NEW;
END;
$$;

-- The existing guard checks the submitted stream and locks the device first.
CREATE FUNCTION bind_herdr_session_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    first_stream uuid;
BEGIN
    SELECT s."firstStreamId" INTO first_stream FROM "HerdrAgentSession" s
    JOIN "HerdrAgentState" a ON a."workspaceId" = s."workspaceId" AND a."deviceId" = s."deviceId"
        AND a."agentSessionId" = s."agentSessionId"::text AND a."latestReading" ? 'slotId'
    WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId"
        AND s."agentSessionId" = NEW."agentSessionId" AND NOT s.ended;
    IF FOUND THEN NEW."streamId" := first_stream; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "HerdrAssociation_session" BEFORE INSERT ON "HerdrAssociation"
FOR EACH ROW EXECUTE FUNCTION bind_herdr_session_link();

REVOKE ALL ON "HerdrAgentSession" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_sessions(), bind_herdr_session_link() FROM PUBLIC;
DO $access$
DECLARE
    entry record;
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_sessions() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION apply_herdr_activity("HerdrSubmission", boolean) SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION mark_herdr_attention() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION bind_herdr_session_link() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, '"HerdrAgentSession"' AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrAgentSession"'::regclass AND a.grantee NOT IN (0, c.relowner)
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('guard_herdr_sessions()'::regprocedure, 'bind_herdr_session_link()'::regprocedure)
            AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("storedSessions") ON "HerdrDevice" TO devws_app_runtime;
        GRANT SELECT ON "HerdrAgentSession" TO devws_app_runtime;
        GRANT SELECT ("baselineAttention", "durableSessions"), INSERT ("durableSessions", "endedSessionIds")
            ON "HerdrSubmission" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "HerdrAgentSession" TO devws_prod_backup;
    END IF;
END;
$access$;
COMMIT;
