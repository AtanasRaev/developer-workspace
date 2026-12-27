BEGIN;
SET LOCAL lock_timeout = '500ms';

-- Bound each wait for the metadata change.
DO $locks$
DECLARE
    deadline timestamptz := clock_timestamp() + interval '20 seconds';
BEGIN
    WHILE clock_timestamp() < deadline LOOP
        BEGIN
            LOCK TABLE "HerdrDevice" IN SHARE ROW EXCLUSIVE MODE;
            LOCK TABLE "HerdrSubmission", "UserPreferences" IN ACCESS EXCLUSIVE MODE NOWAIT;
            RETURN;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            NULL;
        END;
        PERFORM pg_sleep(0.15);
    END LOOP;
    RAISE EXCEPTION 'Could not lock Herdr alert tables within 20 seconds' USING ERRCODE = '55P03';
END;
$locks$;

SET LOCAL lock_timeout = '2s';

ALTER TABLE "UserPreferences"
    ADD COLUMN "notifyAttention" boolean NOT NULL DEFAULT true,
    ADD COLUMN "notifyErrors" boolean NOT NULL DEFAULT true,
    ADD COLUMN "notifyFinished" boolean NOT NULL DEFAULT false;

-- The BEFORE trigger can see a return to work later in the same batch.
-- Like HerdrAgentState, keep the receipt key without a receipt foreign key.
CREATE TABLE "HerdrAlert" (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "agentSessionId" uuid NOT NULL,
    "legacyStreamId" uuid,
    "agentType" text NOT NULL,
    provider text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('attention', 'finished', 'error')),
    "receiptId" uuid NOT NULL,
    position integer NOT NULL,
    "observedAt" timestamptz(3) NOT NULL,
    "receivedAt" timestamptz(3) NOT NULL,
    "resolvedAt" timestamptz(3) CHECK ("resolvedAt" IS NULL OR kind = 'attention'),
    "readAt" timestamptz(3),
    UNIQUE ("deviceId", "receiptId", position),
    FOREIGN KEY ("workspaceId", "deviceId") REFERENCES "HerdrDevice" ("workspaceId", id)
        ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE INDEX "HerdrAlert_history" ON "HerdrAlert" ("workspaceId", "receivedAt" DESC, id DESC);
CREATE INDEX "HerdrAlert_unread" ON "HerdrAlert" ("workspaceId", kind, "receivedAt") WHERE "readAt" IS NULL;

CREATE OR REPLACE FUNCTION mark_herdr_attention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    previous "HerdrAgentState"[];
    created uuid[];
BEGIN
    IF NEW."durableSessions" THEN
        UPDATE "HerdrAgentSession" s SET ended = true
        WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId" AND NOT s.ended
            AND (s."agentSessionId" = ANY(NEW."endedSessionIds") OR EXISTS (
                SELECT FROM jsonb_array_elements(NEW.observations) r
                WHERE r->>'slotId' = s."slotId" AND r->>'agentSessionId' <> s."agentSessionId"::text
            ));
        WITH inserted AS (
            INSERT INTO "HerdrAgentSession" ("workspaceId", "deviceId", "agentSessionId",
                "slotId", provider, "agentType", "firstStreamId", "firstAcceptedAt", "firstBaselineAt")
            SELECT NEW."workspaceId", NEW."deviceId", (r->>'agentSessionId')::uuid,
                r->>'slotId', r->>'provider', r->>'agentType', NEW."streamId", NEW."receivedAt", NEW."sentAt"
            FROM jsonb_array_elements(NEW.observations) r
            ON CONFLICT ("workspaceId", "deviceId", "agentSessionId") DO NOTHING
            RETURNING "agentSessionId"
        )
        SELECT array_agg("agentSessionId") INTO created FROM inserted;
        IF created IS NOT NULL THEN
            UPDATE "HerdrDevice" SET "storedSessions" = "storedSessions" + cardinality(created)
            WHERE "workspaceId" = NEW."workspaceId" AND id = NEW."deviceId";
        END IF;

        IF EXISTS (SELECT FROM jsonb_array_elements(NEW.observations) r WHERE r ? 'projectId') THEN
            -- Do not wait for a project or owner change during monitoring.
            INSERT INTO "HerdrAssociation" ("workspaceId", "userId", "deviceId", "streamId",
                "agentSessionId", "agentType", "projectId", automatic)
            SELECT d."workspaceId", d."userId", d.id, NEW."streamId",
                (r->>'agentSessionId')::uuid, r->>'agentType', p.id, true
            FROM jsonb_array_elements(NEW.observations) r
            JOIN "Project" p ON p."workspaceId" = NEW."workspaceId" AND p.id = (r->>'projectId')::uuid
            JOIN "Workspace" w ON w.id = p."workspaceId" AND w.type = 'PERSONAL'
            JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = w."ownerId" AND m.role = 'OWNER'
            JOIN "HerdrDevice" d ON d."workspaceId" = w.id AND d."userId" = m."userId" AND d.id = NEW."deviceId"
            WHERE (r->>'agentSessionId')::uuid = ANY(created)
                AND d."revokedAt" IS NULL AND p."archivedAt" IS NULL
            FOR SHARE OF w, m, p SKIP LOCKED;

            -- The digest covers proposals. Receipts and current state never retain them.
            SELECT jsonb_agg(value - 'projectId' ORDER BY n) INTO NEW.observations
            FROM jsonb_array_elements(NEW.observations) WITH ORDINALITY AS readings(value, n);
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

    -- Keep the private function signature and grants. Negative positions
    -- identify finished turns only between these two functions.
    SELECT coalesce(array_agg(pos ORDER BY pos) FILTER (WHERE pos > 0), '{}'),
           coalesce(array_agg(-pos ORDER BY -pos) FILTER (WHERE pos < 0), '{}')
    INTO NEW."attentionPositions", NEW."finishedPositions"
    FROM unnest(apply_herdr_activity(NEW, true)) AS marks(pos);
    IF previous IS NOT NULL THEN
        -- A new stream still needs its own heartbeat. Preserve the original
        -- alert deadline and receipt. Sequence one is reserved for its first
        -- heartbeat and is the smallest positive cursor sequence.
        WITH pairs AS (
            SELECT prior.*, a.status AS current_status, a.position AS current_position,
                prior."latestReading"->>'status' = prior.status
                    AND (prior."latestReading"->>'observedAt')::timestamptz = prior."maxObservedAt"
                    AND a."maxObservedAt" > prior."maxObservedAt"
                    AND a."maxObservedAt" <= NEW."receivedAt" + interval '5 seconds'
                    AND a."maxObservedAt" > NEW."receivedAt" - interval '90 seconds' AS ordered_pair
            FROM unnest(previous) prior JOIN "HerdrAgentState" a
                USING ("workspaceId", "deviceId", "agentSessionId")
            WHERE prior."agentType" = a."agentType"
        ), matches AS (
            SELECT pairs.*, ordered_pair AND status IN ('working', 'idle', 'done')
                AND current_status = 'blocked' AS transition
            FROM pairs
        ), resolved AS (
            UPDATE "HerdrAlert" h SET "resolvedAt" = NEW."sentAt"
            FROM matches m
            WHERE m.ordered_pair AND m.status = 'blocked' AND m.current_status = 'working'
                AND h."workspaceId" = m."workspaceId" AND h."deviceId" = m."deviceId"
                AND h."agentSessionId"::text = m."agentSessionId" AND h."receiptId" = m."attentionReceiptId"
                AND h.position = m."attentionPosition" AND h."resolvedAt" IS NULL
        ), carried AS (
            UPDATE "HerdrAgentState" a SET
                "workingSince" = CASE WHEN m.current_status = 'working'
                    THEN coalesce(m."workingSince", a."workingSince") END,
                "attentionReceiptId" = CASE WHEN m.transition THEN NEW.id ELSE m."attentionReceiptId" END,
                "attentionAt" = CASE WHEN m.transition THEN NEW."sentAt"
                    WHEN m."attentionAt" > NEW."receivedAt" - interval '90 seconds' THEN m."attentionAt" END,
                "attentionReceivedAt" = CASE WHEN m.transition THEN NEW."receivedAt" ELSE m."attentionReceivedAt" END,
                "attentionSequence" = CASE WHEN m.transition THEN 1 ELSE m."attentionSequence" END,
                "attentionPosition" = CASE WHEN m.transition THEN a.position ELSE m."attentionPosition" END
            FROM matches m
            WHERE a."workspaceId" = NEW."workspaceId" AND a."deviceId" = NEW."deviceId"
                AND a."agentSessionId" = m."agentSessionId"
                AND (m.transition OR (m.current_status = 'working' AND m.status = 'working')
                    OR (m.current_status = 'blocked' AND m.status = 'blocked'
                        AND m."attentionReceiptId" IS NOT NULL))
            RETURNING a.position, m.transition
        )
        SELECT coalesce(array_agg(position ORDER BY position) FILTER (WHERE transition), '{}'),
            ARRAY(SELECT current_position FROM matches
                    WHERE ordered_pair AND status = 'working' AND current_status = 'done'
                    ORDER BY current_position)
            INTO NEW."baselineAttention", NEW."finishedPositions" FROM carried;

        INSERT INTO "HerdrAlert" ("workspaceId", "deviceId", "agentSessionId", "agentType", provider,
            kind, "receiptId", position, "observedAt", "receivedAt")
        SELECT NEW."workspaceId", NEW."deviceId", (r->>'agentSessionId')::uuid, r->>'agentType', r->>'provider',
            CASE WHEN n = ANY(NEW."baselineAttention") THEN 'attention' ELSE 'finished' END,
            NEW.id, n, NEW."sentAt", NEW."receivedAt"
        FROM unnest(NEW."baselineAttention" || NEW."finishedPositions") AS marks(n)
        CROSS JOIN LATERAL (SELECT NEW.observations->(n - 1) AS r) reading
        ORDER BY n;
    END IF;
    RETURN NEW;
END;
$$;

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
                AND ("attentionReceiptId" IS NOT NULL OR "workingSince" < "maxObservedAt");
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
            IF emit_attention AND (
                    (sample_status = 'blocked' AND agent.status IN ('working', 'idle', 'done'))
                    OR (sample_status = 'working' AND agent.status = 'blocked'
                        AND agent."attentionReceiptId" IS NOT NULL)
                    OR (sample_status = 'done' AND agent.status = 'working')
                )
                AND coverage."heartbeatReceivedAt" IS NOT NULL
                AND agent."periodSequence" = sample_period
                AND agent."agentType" = sample_type
                -- Require the same ordered evidence as a continuous durable baseline.
                AND (CASE WHEN sample.value ? 'slotId' THEN
                    agent."latestReading"->>'status' = agent.status
                    AND (agent."latestReading"->>'observedAt')::timestamptz = agent."maxObservedAt"
                    ELSE sample_time <= agent."maxObservedAt" + interval '90 seconds' END)
                AND sample_time <= receipt."receivedAt" + interval '5 seconds'
                AND sample_time > receipt."receivedAt" - interval '90 seconds' THEN
                IF sample_status = 'working' THEN
                    UPDATE "HerdrAlert" SET "resolvedAt" = sample_time
                    WHERE "workspaceId" = receipt."workspaceId" AND "deviceId" = receipt."deviceId"
                        AND "agentSessionId" = agent_id::uuid AND "receiptId" = agent."attentionReceiptId"
                        AND position = agent."attentionPosition" AND "resolvedAt" IS NULL;
                ELSE
                    INSERT INTO "HerdrAlert" ("workspaceId", "deviceId", "agentSessionId", "legacyStreamId",
                        "agentType", provider, kind, "receiptId", position, "observedAt", "receivedAt")
                    VALUES (receipt."workspaceId", receipt."deviceId", agent_id::uuid,
                        CASE WHEN NOT (sample.value ? 'slotId') THEN receipt."streamId" END,
                        sample_type, sample.value->>'provider',
                        CASE WHEN sample_status = 'done' THEN 'finished' ELSE 'attention' END,
                        receipt.id, sample.position, sample_time, receipt."receivedAt");
                END IF;
                IF sample_status = 'done' THEN
                    positions := array_append(positions, -sample.position);
                ELSIF sample_status = 'blocked' THEN
                    positions := array_append(positions, sample.position);
                    agent."attentionReceiptId" := receipt.id;
                    agent."attentionReceivedAt" := receipt."receivedAt";
                    agent."attentionSequence" := receipt.sequence;
                    agent."attentionPosition" := sample.position;
                    agent."attentionAt" := sample_time;
                END IF;
            END IF;
            -- Only the short monitoring list expires while the same request remains open.
            IF sample_status <> 'blocked' OR agent."agentType" <> sample_type THEN
                agent."attentionReceiptId" := NULL;
                agent."attentionPosition" := NULL;
                agent."attentionAt" := NULL;
            ELSIF agent."attentionAt" <= receipt."receivedAt" - interval '90 seconds' THEN
                agent."attentionAt" := NULL;
            END IF;
            IF agent."attentionAt" IS NULL THEN
                agent."attentionReceivedAt" := NULL;
                agent."attentionSequence" := NULL;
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

REVOKE ALL ON "HerdrAlert" FROM PUBLIC;
DO $access$
DECLARE
    grantee_id oid;
BEGIN
    FOR grantee_id IN
        SELECT DISTINCT a.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = '"HerdrAlert"'::regclass AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON "HerdrAlert" FROM %I', pg_get_userbyid(grantee_id));
    END LOOP;
    EXECUTE format('ALTER FUNCTION mark_herdr_attention() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION apply_herdr_activity("HerdrSubmission", boolean) SET search_path = pg_catalog, %I, pg_temp', current_schema());
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, UPDATE ("readAt") ON "HerdrAlert" TO devws_app_runtime;
        GRANT UPDATE ("notifyAttention", "notifyErrors", "notifyFinished") ON "UserPreferences" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "HerdrAlert" TO devws_prod_backup;
        GRANT SELECT ON SEQUENCE "HerdrAlert_id_seq" TO devws_prod_backup;
    END IF;
END;
$access$;

COMMIT;
