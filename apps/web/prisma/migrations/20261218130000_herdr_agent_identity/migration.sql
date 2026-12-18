BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "HerdrAgentIdentity" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "streamId" uuid NOT NULL,
    "agentSessionId" text NOT NULL,
    "agentType" text,
    "sequence" integer NOT NULL CHECK ("sequence" >= 0),
    "position" integer NOT NULL CHECK ("position" BETWEEN 1 AND 256),
    PRIMARY KEY ("workspaceId", "deviceId", "streamId", "agentSessionId"),
    CONSTRAINT "HerdrAgentIdentity_device_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE RESTRICT
);

-- Use accepted receipt order, independent of observation time or current state.
-- Keep incomplete legacy types nullable; identity requires the same provider and
-- session ID as the association guard did before the backfill.
CREATE FUNCTION record_herdr_agent_identities(receipt "HerdrSubmission") RETURNS void
LANGUAGE sql AS $$
    INSERT INTO "HerdrAgentIdentity" AS previous (
        "workspaceId", "deviceId", "streamId", "agentSessionId", "agentType", "sequence", "position"
    )
    SELECT DISTINCT ON (value->>'agentSessionId')
        receipt."workspaceId", receipt."deviceId", receipt."streamId",
        value->>'agentSessionId', value->>'agentType', receipt.sequence, position::integer
    FROM jsonb_array_elements(receipt.observations) WITH ORDINALITY AS sample(value, position)
    WHERE value->>'provider' = 'herdr' AND jsonb_typeof(value->'agentSessionId') = 'string'
    ORDER BY value->>'agentSessionId', position DESC
    ON CONFLICT ("workspaceId", "deviceId", "streamId", "agentSessionId") DO UPDATE SET
        "agentType" = excluded."agentType", "sequence" = excluded."sequence", "position" = excluded."position"
    WHERE (previous.sequence, previous.position) < (excluded.sequence, excluded.position);
$$;

CREATE FUNCTION save_herdr_agent_identities() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    PERFORM record_herdr_agent_identities(NEW);
    RETURN NEW;
END;
$$;

-- An AFTER trigger runs only for receipts that were inserted successfully.
CREATE TRIGGER "HerdrSubmission_identity"
AFTER INSERT ON "HerdrSubmission"
FOR EACH ROW WHEN (NEW.kind IN ('baseline', 'observations'))
EXECUTE FUNCTION save_herdr_agent_identities();

REVOKE ALL ON "HerdrAgentIdentity" FROM PUBLIC;
REVOKE ALL ON FUNCTION record_herdr_agent_identities("HerdrSubmission"), save_herdr_agent_identities() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION record_herdr_agent_identities("HerdrSubmission") SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION save_herdr_agent_identities() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrAgentIdentity"'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('record_herdr_agent_identities("HerdrSubmission")'::regprocedure,
            'save_herdr_agent_identities()'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
END;
$access$;

COMMIT;
