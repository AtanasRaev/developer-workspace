BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX "HerdrSubmission_recent_idx"
    ON "HerdrSubmission" ("workspaceId", "deviceId", "receivedAt" DESC, "streamId", "sequence" DESC);

ALTER TABLE "HerdrSubmission"
    ADD COLUMN "attentionPositions" integer[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "HerdrSubmission_attention_check" CHECK (
        cardinality("attentionPositions") <= jsonb_array_length("observations")
        AND 0 < ALL ("attentionPositions")
        AND jsonb_array_length("observations") >= ALL ("attentionPositions")
        AND (kind = 'observations' OR "attentionPositions" = '{}')
    );

-- Mark each confirmed transition by its one-based batch position. This trigger
-- runs after HerdrSubmission_accept under the same device lock.
CREATE FUNCTION mark_herdr_attention() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW."attentionPositions" := '{}';
    IF NEW.kind <> 'observations' OR NOT NEW.observations @> '[{"status":"blocked"}]'::jsonb
        OR NOT EXISTS (
            SELECT FROM "HerdrDevice" d
            WHERE d.id = NEW."deviceId" AND d."workspaceId" = NEW."workspaceId"
                AND d."freshAt" > NEW."receivedAt" - interval '90 seconds'
        ) OR NOT EXISTS (
            SELECT FROM "HerdrSubmission" b
            WHERE b."deviceId" = NEW."deviceId" AND b."workspaceId" = NEW."workspaceId"
                AND b."streamId" = NEW."streamId" AND b.sequence = 0 AND b.kind = 'baseline'
        ) THEN
        RETURN NEW;
    END IF;

    WITH recent AS MATERIALIZED (
        SELECT s.sequence, s.kind, s."receivedAt", s.observations
        FROM "HerdrSubmission" s
        WHERE s."deviceId" = NEW."deviceId" AND s."workspaceId" = NEW."workspaceId"
            AND s."streamId" = NEW."streamId" AND s.sequence < NEW.sequence
        ORDER BY s.sequence DESC
        LIMIT 360
    ), signals AS (
        SELECT sequence, kind, "receivedAt",
            lag("receivedAt") OVER (ORDER BY sequence) AS previous
        FROM recent
        WHERE kind IN ('baseline', 'heartbeat')
    ), epoch AS (
        SELECT max(sequence) FILTER (
            WHERE previous IS NULL OR "receivedAt" >= previous + interval '90 seconds'
        ) AS start_sequence
        FROM signals
    ), coverage AS (
        SELECT epoch.start_sequence, min(signals.sequence) AS first_heartbeat
        FROM epoch JOIN signals ON signals.sequence >= epoch.start_sequence AND signals.kind = 'heartbeat'
        GROUP BY epoch.start_sequence
    ), candidates AS (
        SELECT DISTINCT o.value->>'agentSessionId' AS agent
        FROM jsonb_array_elements(NEW.observations) o(value)
        WHERE o.value->>'status' = 'blocked'
    ), samples AS (
        SELECT s.sequence, o.position, c.agent, o.value->>'status' AS status,
            o.value->>'agentType' AS agent_type, (o.value->>'observedAt')::timestamptz AS observed_at
        FROM (
            SELECT sequence, observations FROM recent
            UNION ALL SELECT NEW.sequence, NEW.observations
        ) s
        CROSS JOIN LATERAL jsonb_array_elements(s.observations) WITH ORDINALITY o(value, position)
        JOIN candidates c ON c.agent = o.value->>'agentSessionId'
    ), ordered AS (
        SELECT samples.*,
            max(observed_at) OVER (
                reading_order ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ) AS prior_time
        FROM samples
        WINDOW reading_order AS (PARTITION BY agent ORDER BY sequence, position)
    ), transitions AS (
        SELECT ordered.*,
            lag(status) OVER reading_order AS previous_status,
            lag(agent_type) OVER reading_order AS previous_type,
            lag(sequence) OVER reading_order AS previous_sequence,
            lag(observed_at) OVER reading_order AS previous_time
        FROM ordered
        -- Match summarizeHerdrActivity. A known state must advance the time
        -- for this agent. Unknown can also clear the state at the same time.
        WHERE prior_time IS NULL OR observed_at > prior_time
            OR (status = 'unknown' AND observed_at = prior_time)
        WINDOW reading_order AS (PARTITION BY agent ORDER BY sequence, position)
    )
    SELECT coalesce(array_agg(position::integer ORDER BY position), '{}') INTO NEW."attentionPositions"
    FROM transitions CROSS JOIN coverage
    WHERE sequence = NEW.sequence AND status = 'blocked'
        AND previous_status IN ('working', 'idle', 'done') AND previous_type = agent_type
        AND (previous_sequence >= first_heartbeat OR (previous_sequence = 0 AND start_sequence = 0))
        AND observed_at <= NEW."receivedAt" + interval '5 seconds'
        AND observed_at <= previous_time + interval '90 seconds'
        AND observed_at > NEW."receivedAt" - interval '90 seconds';
    RETURN NEW;
END;
$$;

CREATE TRIGGER "HerdrSubmission_attention"
BEFORE INSERT ON "HerdrSubmission"
FOR EACH ROW EXECUTE FUNCTION mark_herdr_attention();

REVOKE ALL ON FUNCTION mark_herdr_attention() FROM PUBLIC;

DO $access$
DECLARE
    grantee oid;
BEGIN
    EXECUTE format('ALTER FUNCTION mark_herdr_attention() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    FOR grantee IN
        SELECT DISTINCT a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid = 'mark_herdr_attention()'::regprocedure AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION mark_herdr_attention() FROM %I', pg_get_userbyid(grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("attentionPositions") ON "HerdrSubmission" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
