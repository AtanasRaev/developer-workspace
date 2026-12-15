BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "HerdrDevice" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "workspaceId" uuid NOT NULL,
    "userId" uuid NOT NULL,
    "credentialDigest" bytea NOT NULL CHECK (octet_length("credentialDigest") = 32),
    "createdAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    "revokedAt" timestamptz(3),
    "streamId" uuid,
    "streamStartedAt" timestamptz(3),
    "sequence" integer,
    "lastReceiptAt" timestamptz(3),
    "freshAt" timestamptz(3),
    "needsBaseline" boolean NOT NULL DEFAULT true,
    CONSTRAINT "HerdrDevice_workspaceId_id_key" UNIQUE ("workspaceId", "id"),
    CONSTRAINT "HerdrDevice_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId")
        REFERENCES "WorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT "HerdrDevice_revokedAt_check" CHECK ("revokedAt" >= "createdAt"),
    CONSTRAINT "HerdrDevice_stream_check" CHECK (
        ("streamId" IS NULL AND "streamStartedAt" IS NULL AND "sequence" IS NULL
            AND "lastReceiptAt" IS NULL AND "needsBaseline")
        OR ("streamId" IS NOT NULL AND "streamStartedAt" IS NOT NULL AND "sequence" IS NOT NULL
            AND "sequence" >= 0 AND "lastReceiptAt" IS NOT NULL)
    ),
    CONSTRAINT "HerdrDevice_freshAt_check" CHECK (
        "freshAt" IS NULL OR (NOT "needsBaseline" AND "revokedAt" IS NULL
            AND "lastReceiptAt" IS NOT NULL AND "freshAt" <= "lastReceiptAt")
    )
);
CREATE INDEX "HerdrDevice_workspaceId_userId_idx" ON "HerdrDevice" ("workspaceId", "userId");

CREATE TABLE "HerdrSubmission" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "submissionId" uuid NOT NULL,
    "streamId" uuid NOT NULL,
    "sequence" integer NOT NULL,
    "kind" text NOT NULL,
    "sentAt" timestamptz(3) NOT NULL,
    "receivedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    "digest" bytea NOT NULL CHECK (octet_length("digest") = 32),
    "observations" jsonb NOT NULL,
    "gapBeforeBaseline" boolean NOT NULL,
    CONSTRAINT "HerdrSubmission_deviceId_submissionId_key" UNIQUE ("deviceId", "submissionId"),
    CONSTRAINT "HerdrSubmission_deviceId_streamId_sequence_key" UNIQUE ("deviceId", "streamId", "sequence"),
    CONSTRAINT "HerdrSubmission_workspaceId_deviceId_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
    CONSTRAINT "HerdrSubmission_shape_check" CHECK (
        jsonb_typeof("observations") = 'array'
        AND octet_length("observations"::text) <= 98304
        AND CASE "kind"
            WHEN 'baseline' THEN "sequence" = 0 AND jsonb_array_length("observations") <= 256
            WHEN 'observations' THEN "sequence" > 0 AND NOT "gapBeforeBaseline"
                AND jsonb_array_length("observations") BETWEEN 1 AND 256
            WHEN 'gap' THEN "sequence" > 0 AND NOT "gapBeforeBaseline" AND "observations" = '[]'::jsonb
            WHEN 'heartbeat' THEN "sequence" > 0 AND NOT "gapBeforeBaseline" AND "observations" = '[]'::jsonb
            ELSE false
        END
    )
);
CREATE INDEX "HerdrSubmission_workspaceId_deviceId_idx" ON "HerdrSubmission" ("workspaceId", "deviceId");

CREATE FUNCTION guard_herdr_device() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (
            SELECT FROM "Workspace" w JOIN "WorkspaceMember" m ON m."workspaceId" = w.id
            WHERE w.id = NEW."workspaceId" AND w."ownerId" = NEW."userId" AND w.type = 'PERSONAL'
                AND m."userId" = NEW."userId" AND m.role = 'OWNER'
        ) THEN
            RAISE check_violation USING CONSTRAINT = 'HerdrDevice_personal_owner_guard';
        END IF;
    ELSIF OLD."revokedAt" IS DISTINCT FROM NEW."revokedAt" THEN
        IF OLD."revokedAt" IS NOT NULL THEN
            RAISE check_violation USING CONSTRAINT = 'HerdrDevice_revocation_guard';
        END IF;
        NEW."revokedAt" := greatest(OLD."createdAt", clock_timestamp());
        NEW."freshAt" := NULL;
        NEW."needsBaseline" := true;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "HerdrDevice_guard"
BEFORE INSERT OR UPDATE ON "HerdrDevice"
FOR EACH ROW EXECUTE FUNCTION guard_herdr_device();

-- Runtime can append facts. Only this trigger can advance the saved stream.
CREATE FUNCTION accept_herdr_submission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    device "HerdrDevice"%ROWTYPE;
BEGIN
    SELECT d.* INTO device FROM "HerdrDevice" d
    JOIN "Workspace" w ON w.id = d."workspaceId"
    JOIN "WorkspaceMember" m ON (m."workspaceId", m."userId") = (d."workspaceId", d."userId")
    WHERE d.id = NEW."deviceId" AND d."workspaceId" = NEW."workspaceId"
        AND w.type = 'PERSONAL' AND w."ownerId" = d."userId" AND m.role = 'OWNER'
    FOR UPDATE OF d;
    IF NOT FOUND OR device."revokedAt" IS NOT NULL THEN
        RETURN NULL;
    END IF;

    -- Return before the stream update even if a direct writer uses ON CONFLICT DO NOTHING.
    IF EXISTS (
        SELECT FROM "HerdrSubmission" s
        WHERE s."deviceId" = NEW."deviceId" AND s."submissionId" = NEW."submissionId"
    ) THEN
        RETURN NULL;
    END IF;

    NEW."receivedAt" := clock_timestamp();
    IF NEW."sentAt" < NEW."receivedAt" - interval '60 seconds'
        OR NEW."sentAt" > NEW."receivedAt" + interval '5 seconds'
        OR NEW."receivedAt" < device."lastReceiptAt" THEN
        RETURN NULL;
    END IF;

    IF NEW.kind = 'baseline' THEN
        IF NEW."sentAt" <= device."streamStartedAt" OR EXISTS (
            SELECT FROM "HerdrSubmission" s
            WHERE s."deviceId" = NEW."deviceId" AND s."streamId" = NEW."streamId" AND s."sequence" = 0
        ) THEN
            RETURN NULL;
        END IF;
    ELSIF device."needsBaseline" OR NEW."streamId" IS DISTINCT FROM device."streamId"
        OR NEW."sequence"::bigint IS DISTINCT FROM device."sequence"::bigint + 1
        OR NEW."sentAt" < device."streamStartedAt"
        OR NEW."receivedAt" > device."lastReceiptAt" + interval '90 seconds' THEN
        RETURN NULL;
    END IF;

    UPDATE "HerdrDevice" SET
        "streamId" = NEW."streamId",
        "streamStartedAt" = CASE WHEN NEW.kind = 'baseline' THEN NEW."sentAt" ELSE device."streamStartedAt" END,
        "sequence" = NEW."sequence",
        "lastReceiptAt" = greatest(NEW."receivedAt", device."lastReceiptAt"),
        "needsBaseline" = NEW.kind = 'gap',
        "freshAt" = CASE NEW.kind
            WHEN 'heartbeat' THEN NEW."receivedAt"
            WHEN 'observations' THEN device."freshAt"
            ELSE NULL
        END
    WHERE id = NEW."deviceId";
    RETURN NEW;
END;
$$;

CREATE TRIGGER "HerdrSubmission_accept"
BEFORE INSERT ON "HerdrSubmission"
FOR EACH ROW EXECUTE FUNCTION accept_herdr_submission();

REVOKE ALL ON "HerdrDevice", "HerdrSubmission" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_herdr_device(), accept_herdr_submission() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION guard_herdr_device() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION accept_herdr_submission() SET search_path = pg_catalog, %I, pg_temp', target_schema);

    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid IN ('"HerdrDevice"'::regclass, '"HerdrSubmission"'::regclass)
            AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', format('%I()', p.proname), a.grantee
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('guard_herdr_device()'::regprocedure, 'accept_herdr_submission()'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("id", "workspaceId", "userId", "credentialDigest", "createdAt", "revokedAt") ON "HerdrDevice" TO devws_app_runtime;
        GRANT INSERT ("workspaceId", "userId", "credentialDigest") ON "HerdrDevice" TO devws_app_runtime;
        GRANT UPDATE ("revokedAt") ON "HerdrDevice" TO devws_app_runtime;
        GRANT SELECT ("id", "workspaceId", "deviceId", "submissionId", "digest") ON "HerdrSubmission" TO devws_app_runtime;
        GRANT INSERT ("workspaceId", "deviceId", "submissionId", "streamId", "sequence", "kind", "sentAt",
            "digest", "observations", "gapBeforeBaseline") ON "HerdrSubmission" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
