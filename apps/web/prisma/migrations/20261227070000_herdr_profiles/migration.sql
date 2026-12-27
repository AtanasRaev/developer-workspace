BEGIN;
SET LOCAL lock_timeout = '500ms';

-- Release the parent locks before retrying if a child is busy.
DO $locks$
DECLARE
    deadline timestamptz := clock_timestamp() + interval '20 seconds';
BEGIN
    WHILE clock_timestamp() < deadline LOOP
        BEGIN
            LOCK TABLE "WorkspaceMember" IN SHARE ROW EXCLUSIVE MODE;
            LOCK TABLE "HerdrDevice" IN SHARE ROW EXCLUSIVE MODE NOWAIT;
            LOCK TABLE "HerdrAgentSession" IN ACCESS EXCLUSIVE MODE NOWAIT;
            IF EXISTS (SELECT FROM "HerdrAgentSession") THEN
                RAISE EXCEPTION 'HerdrAgentSession must be empty before the agent profile migration'
                    USING ERRCODE = '55000';
            END IF;
            RETURN;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            NULL;
        END;
        PERFORM pg_sleep(0.15);
    END LOOP;
    RAISE EXCEPTION 'Could not lock Herdr profile tables within 20 seconds' USING ERRCODE = '55P03';
END;
$locks$;

SET LOCAL lock_timeout = '2s';

CREATE TABLE "HerdrAgentProfile" (
    "workspaceId" uuid NOT NULL,
    "userId" uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (
        char_length(name) BETWEEN 1 AND 60
        AND "name" = btrim("name", U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND "name" COLLATE "C" !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ),
    role text NOT NULL CHECK (role IN ('UNSPECIFIED','ORCHESTRATOR','WORKER','REVIEWER')),
    "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    "archivedAt" timestamptz(3),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    PRIMARY KEY ("workspaceId", id),
    FOREIGN KEY ("workspaceId", "userId") REFERENCES "WorkspaceMember" ("workspaceId", "userId")
        ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "HerdrAgentProfile_active_name"
    ON "HerdrAgentProfile" ("workspaceId", lower(normalize(name, NFKC) COLLATE "und-x-icu"))
    WHERE "archivedAt" IS NULL;

-- Only the current Personal owner can create a profile. Owner keys are immutable for the runtime.
CREATE FUNCTION guard_herdr_profile_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM "WorkspaceMember" m JOIN "Workspace" w ON w.id = m."workspaceId"
        WHERE m."workspaceId" = NEW."workspaceId" AND m."userId" = NEW."userId"
            AND w.type = 'PERSONAL' AND w."ownerId" = m."userId" AND m.role = 'OWNER'
    ) THEN
        RAISE EXCEPTION 'Invalid Herdr profile owner' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "HerdrAgentProfile_owner" BEFORE INSERT OR UPDATE ON "HerdrAgentProfile"
    FOR EACH ROW EXECUTE FUNCTION guard_herdr_profile_owner();

-- Defer the delete check so the two membership cascades can finish in either order.
ALTER TABLE "HerdrAgentSession"
    ADD COLUMN "firstAcceptedAt" timestamptz(3) NOT NULL,
    ADD COLUMN "firstBaselineAt" timestamptz(3) NOT NULL,
    ADD COLUMN "profileId" uuid,
    ADD COLUMN "releasedAt" timestamptz(3),
    ADD CHECK ("releasedAt" IS NULL OR "profileId" IS NOT NULL) NOT VALID,
    ADD COLUMN "assignmentRevision" integer NOT NULL DEFAULT 0,
    ADD COLUMN "suggestionDismissed" boolean NOT NULL DEFAULT false,
    ADD FOREIGN KEY ("workspaceId", "profileId") REFERENCES "HerdrAgentProfile" ("workspaceId", id)
        ON DELETE NO ACTION ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED NOT VALID;

-- B2 intake with the two first-baseline times in the INSERT only.
-- A later stream for the same run still takes the DO NOTHING path.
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
            "slotId", provider, "agentType", "firstStreamId", "firstAcceptedAt", "firstBaselineAt")
        SELECT NEW."workspaceId", NEW."deviceId", (r->>'agentSessionId')::uuid,
            r->>'slotId', r->>'provider', r->>'agentType', NEW."streamId", NEW."receivedAt", NEW."sentAt"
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

REVOKE ALL ON "HerdrAgentProfile" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_profile_owner() FROM PUBLIC;
DO $access$
DECLARE
    entry record;
BEGIN
    EXECUTE format('ALTER FUNCTION mark_herdr_attention() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    EXECUTE format('ALTER FUNCTION guard_herdr_profile_owner() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, '"HerdrAgentProfile"' AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"HerdrAgentProfile"'::regclass AND a.grantee NOT IN (0, c.relowner)
        UNION
        SELECT DISTINCT 'FUNCTION', p.oid::regprocedure::text, a.grantee
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid = 'guard_herdr_profile_owner()'::regprocedure AND a.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, DELETE, INSERT ("workspaceId", "userId", name, role),
            UPDATE (name, role, "archivedAt", revision) ON "HerdrAgentProfile" TO devws_app_runtime;
        GRANT UPDATE ("profileId", "releasedAt", "assignmentRevision", "suggestionDismissed")
            ON "HerdrAgentSession" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "HerdrAgentProfile" TO devws_prod_backup;
    END IF;
END;
$access$;
COMMIT;
