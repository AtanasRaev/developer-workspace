BEGIN;
SET LOCAL lock_timeout = '2s';

-- Install the ledger and both triggers before the separate backfill starts.
CREATE TABLE "HerdrObservationId" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "observationId" uuid NOT NULL,
    "sourceReceiptId" uuid NOT NULL,
    PRIMARY KEY ("workspaceId", "deviceId", "observationId"),
    CONSTRAINT "HerdrObservationId_device_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE FUNCTION guard_herdr_observation_ids() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    -- Use the device lock that intake and the existing accept trigger use.
    PERFORM FROM "HerdrDevice" d
    WHERE (d."workspaceId", d.id) = (NEW."workspaceId", NEW."deviceId")
    FOR UPDATE;
    IF NOT FOUND THEN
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

-- Alphabetical trigger order puts this check before the device and coverage updates.
CREATE TRIGGER "HerdrSubmission_00_observation_guard"
BEFORE INSERT ON "HerdrSubmission"
FOR EACH ROW WHEN (NEW.kind IN ('baseline', 'observations'))
EXECUTE FUNCTION guard_herdr_observation_ids();

CREATE FUNCTION save_herdr_observation_ids() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
    INSERT INTO "HerdrObservationId" ("workspaceId", "deviceId", "observationId", "sourceReceiptId")
    SELECT NEW."workspaceId", NEW."deviceId", (value->>'observationId')::uuid, NEW.id
    FROM jsonb_array_elements(NEW.observations) AS sample(value);
    RETURN NEW;
END;
$$;

-- Record IDs only for receipts that were inserted successfully.
CREATE TRIGGER "HerdrSubmission_observation_ids"
AFTER INSERT ON "HerdrSubmission"
FOR EACH ROW WHEN (NEW.kind IN ('baseline', 'observations'))
EXECUTE FUNCTION save_herdr_observation_ids();

REVOKE ALL ON "HerdrObservationId" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_observation_ids(), save_herdr_observation_ids() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_observation_ids() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION save_herdr_observation_ids() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrObservationId"'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('guard_herdr_observation_ids()'::regprocedure, 'save_herdr_observation_ids()'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
END;
$access$;

COMMIT;
