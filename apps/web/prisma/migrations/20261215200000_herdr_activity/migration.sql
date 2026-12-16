BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX "HerdrSubmission_recent_idx"
    ON "HerdrSubmission" ("workspaceId", "deviceId", "receivedAt" DESC, "streamId", "sequence" DESC);

CREATE INDEX "HerdrSubmission_history_idx"
    ON "HerdrSubmission" ("workspaceId", "deviceId", "streamId", sequence DESC)
    WHERE kind <> 'heartbeat';

ALTER TABLE "HerdrSubmission"
    ADD COLUMN "attentionPositions" integer[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "HerdrSubmission_attention_check" CHECK (
        cardinality("attentionPositions") <= jsonb_array_length("observations")
        AND 0 < ALL ("attentionPositions")
        AND jsonb_array_length("observations") >= ALL ("attentionPositions")
        AND (kind = 'observations' OR "attentionPositions" = '{}')
    );

CREATE TABLE "HerdrCoverage" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "streamId" uuid NOT NULL,
    "baselineReceivedAt" timestamptz(3) NOT NULL,
    "periodSequence" integer NOT NULL,
    "startedAt" timestamptz(3) NOT NULL,
    "deviceTimeHighWaterAt" timestamptz(3) NOT NULL,
    "needsRenewal" boolean NOT NULL,
    "heartbeatReceivedAt" timestamptz(3),
    "heartbeatObservedAt" timestamptz(3),
    PRIMARY KEY ("workspaceId", "deviceId"),
    CONSTRAINT "HerdrCoverage_device_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE TABLE "HerdrAgentState" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "agentSessionId" text NOT NULL,
    "latestReading" jsonb NOT NULL,
    "status" text NOT NULL,
    "agentType" text NOT NULL,
    "sequence" integer NOT NULL,
    "position" integer NOT NULL,
    "maxObservedAt" timestamptz(3) NOT NULL,
    "periodSequence" integer,
    "attentionReceiptId" uuid,
    "attentionReceivedAt" timestamptz(3),
    "attentionSequence" integer,
    "attentionPosition" integer,
    "attentionAt" timestamptz(3),
    "workingSince" timestamptz(3),
    PRIMARY KEY ("workspaceId", "deviceId", "agentSessionId"),
    CONSTRAINT "HerdrAgentState_coverage_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrCoverage" ("workspaceId", "deviceId") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE INDEX "HerdrAgentState_attention_idx"
    ON "HerdrAgentState" ("workspaceId", "deviceId", "periodSequence", "attentionReceivedAt" DESC,
        "attentionSequence" DESC, "attentionPosition" DESC, "agentSessionId" DESC)
    WHERE "attentionReceivedAt" IS NOT NULL;

-- The caller holds the device lock. The migration also uses this function while
-- it has exclusive access to receipts. A period key makes earlier evidence
-- ineligible after a gap without resetting the observation time for any agent.
CREATE FUNCTION apply_herdr_activity(receipt "HerdrSubmission", emit_attention boolean) RETURNS integer[]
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
                AND sample_time <= agent."maxObservedAt" + interval '90 seconds'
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
                    OR sample_time > agent."maxObservedAt" + interval '90 seconds' THEN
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
        "heartbeatObservedAt" = coverage."heartbeatObservedAt"
    WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
        AND ("periodSequence", "startedAt", "deviceTimeHighWaterAt", "needsRenewal",
            "heartbeatReceivedAt", "heartbeatObservedAt") IS DISTINCT FROM
            (coverage."periodSequence", coverage."startedAt", coverage."deviceTimeHighWaterAt", coverage."needsRenewal",
            coverage."heartbeatReceivedAt", coverage."heartbeatObservedAt");
    RETURN positions;
END;
$$;

CREATE FUNCTION mark_herdr_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    NEW."attentionPositions" := apply_herdr_activity(NEW, true);
    RETURN NEW;
END;
$$;

REVOKE ALL ON "HerdrCoverage", "HerdrAgentState" FROM PUBLIC;
REVOKE ALL ON FUNCTION mark_herdr_attention(), apply_herdr_activity("HerdrSubmission", boolean) FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION mark_herdr_attention() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION apply_herdr_activity("HerdrSubmission", boolean) SET search_path = pg_catalog, %I, pg_temp', target_schema);
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid IN ('"HerdrCoverage"'::regclass, '"HerdrAgentState"'::regclass)
            AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('mark_herdr_attention()'::regprocedure, 'apply_herdr_activity("HerdrSubmission", boolean)'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("attentionPositions") ON "HerdrSubmission" TO devws_app_runtime;
        GRANT SELECT ON "HerdrCoverage", "HerdrAgentState" TO devws_app_runtime;
    END IF;
END;
$access$;

-- Replay earlier streams to recover the device time high-water mark. Baseline
-- send times increase across streams. Existing receipts emit no alerts.
DO $backfill$
DECLARE
    receipt "HerdrSubmission"%ROWTYPE;
BEGIN
    FOR receipt IN
        SELECT s.* FROM "HerdrSubmission" b
        JOIN "HerdrSubmission" s ON (s."workspaceId", s."deviceId", s."streamId") =
            (b."workspaceId", b."deviceId", b."streamId")
        WHERE b.kind = 'baseline'
        ORDER BY b."deviceId", b."sentAt", s.sequence
    LOOP
        PERFORM apply_herdr_activity(receipt, false);
    END LOOP;
END;
$backfill$;

-- This trigger follows HerdrSubmission_accept under the same device lock.
CREATE TRIGGER "HerdrSubmission_attention"
BEFORE INSERT ON "HerdrSubmission"
FOR EACH ROW EXECUTE FUNCTION mark_herdr_attention();

COMMIT;
