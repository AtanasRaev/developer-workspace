BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE UNIQUE INDEX "HerdrDevice_owner_scope_key" ON "HerdrDevice" ("workspaceId", "userId", "id");

CREATE INDEX "HerdrSubmission_baseline_order_idx"
    ON "HerdrSubmission" ("workspaceId", "deviceId", "sentAt" DESC)
    WHERE kind = 'baseline';

CREATE INDEX "HerdrSubmission_activity_order_idx"
    ON "HerdrSubmission" ("workspaceId", "deviceId", "streamId", "sequence" DESC)
    WHERE kind <> 'heartbeat';

CREATE TABLE "HerdrAssociation" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "workspaceId" uuid NOT NULL,
    "userId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "streamId" uuid NOT NULL,
    "agentSessionId" uuid NOT NULL,
    "projectId" uuid NOT NULL,
    "taskId" uuid,
    "workSessionId" uuid,
    CONSTRAINT "HerdrAssociation_target_check" CHECK ("taskId" IS NULL OR "workSessionId" IS NULL),
    CONSTRAINT "HerdrAssociation_device_fkey" FOREIGN KEY ("workspaceId", "userId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", "userId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT "HerdrAssociation_project_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "Project" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT "HerdrAssociation_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT "HerdrAssociation_work_session_fkey" FOREIGN KEY ("workspaceId", "projectId", "workSessionId")
        REFERENCES "CompletedTimerSession" ("workspaceId", "projectId", "id") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "HerdrAssociation_link_key"
    ON "HerdrAssociation" ("workspaceId", "userId", "deviceId", "streamId", "agentSessionId",
        "projectId", "taskId", "workSessionId") NULLS NOT DISTINCT;
CREATE INDEX "HerdrAssociation_target_idx" ON "HerdrAssociation" ("workspaceId", "projectId", "taskId", "workSessionId");
CREATE INDEX "HerdrAssociation_work_session_idx" ON "HerdrAssociation" ("workspaceId", "projectId", "workSessionId");

-- Take the same device lock used for intake and revocation. Keep archive and membership
-- changes out of the interval between validation and insert.
CREATE FUNCTION guard_herdr_association() RETURNS trigger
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
            SELECT FROM "HerdrSubmission" s
            WHERE s."workspaceId" = NEW."workspaceId" AND s."deviceId" = NEW."deviceId"
                AND s."streamId" = NEW."streamId" AND s.sequence <= device.sequence
                AND s.kind IN ('baseline', 'observations')
                AND s.observations @> jsonb_build_array(jsonb_build_object(
                    'provider', 'herdr', 'agentSessionId', NEW."agentSessionId"::text
                ))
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

CREATE TRIGGER "HerdrAssociation_guard"
BEFORE INSERT ON "HerdrAssociation"
FOR EACH ROW EXECUTE FUNCTION guard_herdr_association();

REVOKE ALL ON "HerdrAssociation" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_association() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_association() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, '"HerdrAssociation"' AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrAssociation"'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', 'guard_herdr_association()', a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid = 'guard_herdr_association()'::regprocedure AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("freshAt", "needsBaseline", "streamId", "sequence") ON "HerdrDevice" TO devws_app_runtime;
        GRANT SELECT ("kind", "streamId", "sequence", "sentAt", "receivedAt", "gapBeforeBaseline", "observations")
            ON "HerdrSubmission" TO devws_app_runtime;
        GRANT SELECT, DELETE ON "HerdrAssociation" TO devws_app_runtime;
        GRANT INSERT ("workspaceId", "userId", "deviceId", "streamId", "agentSessionId", "projectId",
            "taskId", "workSessionId") ON "HerdrAssociation" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
