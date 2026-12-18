BEGIN;
SET LOCAL lock_timeout = '2s';

-- All accepted receipts now have indexed identity evidence. The existing
-- trigger, privileges and authorization checks retain their behavior.
CREATE OR REPLACE FUNCTION guard_herdr_association() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    device "HerdrDevice"%ROWTYPE;
BEGIN
    PERFORM FROM "Workspace" w
    JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = w."ownerId"
    WHERE w.id = NEW."workspaceId" AND w."ownerId" = NEW."userId"
        AND w.type = 'PERSONAL' AND m.role = 'OWNER'
    FOR SHARE OF w, m;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT * INTO device FROM "HerdrDevice"
    WHERE "workspaceId" = NEW."workspaceId" AND "userId" = NEW."userId" AND id = NEW."deviceId"
    FOR SHARE;
    IF NOT FOUND OR device."revokedAt" IS NOT NULL OR device."needsBaseline"
        OR device."streamId" IS DISTINCT FROM NEW."streamId"
        OR device."freshAt" IS NULL OR device."freshAt" <= clock_timestamp() - interval '90 seconds'
        OR NOT EXISTS (
            SELECT FROM "HerdrSubmission" s
            WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId"
                AND s."streamId" = NEW."streamId" AND s.sequence = 0 AND s.kind = 'baseline'
        )
        OR NOT EXISTS (
            SELECT FROM "HerdrAgentIdentity" a
            WHERE a."workspaceId" = NEW."workspaceId" AND a."deviceId" = NEW."deviceId"
                AND a."streamId" = NEW."streamId" AND a."agentSessionId" = NEW."agentSessionId"::text
                AND a.sequence <= device.sequence
        ) THEN
        RETURN NULL;
    END IF;

    PERFORM FROM "Project" p WHERE p."workspaceId" = NEW."workspaceId"
        AND p.id = NEW."projectId" AND p."archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF NEW."taskId" IS NOT NULL THEN
        PERFORM FROM "Task" t WHERE t."workspaceId" = NEW."workspaceId" AND t."projectId" = NEW."projectId"
            AND t.id = NEW."taskId" AND t."archivedAt" IS NULL FOR SHARE;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;
    END IF;
    IF device."freshAt" <= clock_timestamp() - interval '90 seconds' THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;


DO $access$
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_association() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END;
$access$;

COMMIT;
