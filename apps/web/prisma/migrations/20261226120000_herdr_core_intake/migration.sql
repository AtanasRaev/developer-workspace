BEGIN;
SET LOCAL lock_timeout = '2s';

-- Keep the existing triggers, function owners and grants.
CREATE OR REPLACE FUNCTION guard_herdr_observation_ids() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    stream_provider text;
BEGIN
    -- Use the device lock that intake and the existing accept trigger use.
    PERFORM FROM "HerdrDevice" d
    WHERE (d."workspaceId", d.id) = (NEW."workspaceId", NEW."deviceId")
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- The history index skips heartbeats. In an open stream the last other
    -- receipt is a batch or the baseline. An empty baseline has no provider.
    SELECT s.observations->0->>'provider' INTO stream_provider
    FROM "HerdrSubmission" s
    WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId"
        AND s."streamId" = NEW."streamId" AND s.kind <> 'heartbeat'
    ORDER BY s.sequence DESC LIMIT 1;

    stream_provider := coalesce(stream_provider, NEW.observations->0->>'provider');
    IF EXISTS (
        SELECT FROM jsonb_array_elements(NEW.observations) AS sample(value)
        WHERE (value->>'provider' IN ('herdr', 'herdr-core')) IS NOT TRUE
            OR value->>'provider' IS DISTINCT FROM stream_provider
    ) THEN
        RETURN NULL;
    END IF;

    IF EXISTS (
        SELECT FROM jsonb_array_elements(NEW.observations) AS sample(value)
        JOIN "HerdrObservationId" o ON o."workspaceId" = NEW."workspaceId"
            AND o."deviceId" = NEW."deviceId"
            AND o."observationId" = (value->>'observationId')::uuid
    ) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION record_herdr_agent_identities(receipt "HerdrSubmission") RETURNS void
LANGUAGE sql AS $$
    INSERT INTO "HerdrAgentIdentity" AS previous (
        "workspaceId", "deviceId", "streamId", "agentSessionId", "agentType", "sequence", "position"
    )
    SELECT DISTINCT ON (value->>'agentSessionId')
        receipt."workspaceId", receipt."deviceId", receipt."streamId",
        value->>'agentSessionId', value->>'agentType', receipt.sequence, position::integer
    FROM jsonb_array_elements(receipt.observations) WITH ORDINALITY AS sample(value, position)
    WHERE value->>'provider' IN ('herdr', 'herdr-core') AND jsonb_typeof(value->'agentSessionId') = 'string'
    ORDER BY value->>'agentSessionId', position DESC
    ON CONFLICT ("workspaceId", "deviceId", "streamId", "agentSessionId") DO UPDATE SET
        "agentType" = excluded."agentType", "sequence" = excluded."sequence", "position" = excluded."position"
    WHERE (previous.sequence, previous.position) < (excluded.sequence, excluded.position);
$$;

DO $access$
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_observation_ids() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION record_herdr_agent_identities("HerdrSubmission") SET search_path = pg_catalog, %I, pg_temp', current_schema());
END;
$access$;

COMMIT;
