BEGIN;
SET LOCAL lock_timeout = '500ms';

-- The foreign key needs a short lock on the parent. Do not queue behind intake for long.
DO $locks$
DECLARE
    deadline timestamptz := clock_timestamp() + interval '20 seconds';
BEGIN
    WHILE clock_timestamp() < deadline LOOP
        BEGIN
            LOCK TABLE "HerdrDevice" IN SHARE ROW EXCLUSIVE MODE;
            RETURN;
        EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
            NULL;
        END;
        PERFORM pg_sleep(0.15);
    END LOOP;
    RAISE EXCEPTION 'Could not lock Herdr devices within 20 seconds' USING ERRCODE = '55P03';
END;
$locks$;

SET LOCAL lock_timeout = '2s';

CREATE TABLE "HerdrHistoryDay" (
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "startAt" timestamptz(3) NOT NULL,
    "endAt" timestamptz(3) NOT NULL,
    complete boolean NOT NULL DEFAULT true,
    date date NOT NULL,
    "timeZone" text NOT NULL,
    "savedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY ("workspaceId", "deviceId", "startAt"),
    CONSTRAINT "HerdrHistoryDay_bounds" UNIQUE ("workspaceId", "deviceId", "startAt", "endAt", complete),
    CONSTRAINT "HerdrHistoryDay_device_fkey" FOREIGN KEY ("workspaceId", "deviceId")
        REFERENCES "HerdrDevice" ("workspaceId", id) ON DELETE CASCADE ON UPDATE RESTRICT,
    CHECK ("startAt" < "endAt" AND "endAt" <= "savedAt" - interval '10 minutes')
);

CREATE TABLE "HerdrHistorySession" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "workspaceId" uuid NOT NULL,
    "deviceId" uuid NOT NULL,
    "startAt" timestamptz(3) NOT NULL,
    "endAt" timestamptz(3) NOT NULL,
    complete boolean NOT NULL DEFAULT true CHECK (complete),
    durable boolean NOT NULL,
    "streamId" uuid,
    "agentSessionId" uuid NOT NULL,
    "agentType" text NOT NULL,
    part smallint NOT NULL,
    working integer NOT NULL,
    blocked integer NOT NULL,
    idle integer NOT NULL,
    done integer NOT NULL,
    "noData" integer NOT NULL,
    "finishedTurns" integer NOT NULL,
    "attentionEvents" integer NOT NULL,
    observations integer NOT NULL,
    "firstAt" timestamptz(3) NOT NULL,
    "lastAt" timestamptz(3) NOT NULL,
    CONSTRAINT "HerdrHistorySession_identity" UNIQUE NULLS NOT DISTINCT
        ("workspaceId", "deviceId", "startAt", durable, "streamId", "agentSessionId", "agentType", part),
    CONSTRAINT "HerdrHistorySession_day_fkey" FOREIGN KEY ("workspaceId", "deviceId", "startAt", "endAt", complete)
        REFERENCES "HerdrHistoryDay" ("workspaceId", "deviceId", "startAt", "endAt", complete)
        ON DELETE CASCADE ON UPDATE RESTRICT,
    CHECK (durable = ("streamId" IS NULL) AND part IN (0, 1) AND (durable OR part = 0)),
    CHECK (least(working, blocked, idle, done, "noData", "finishedTurns", "attentionEvents", observations) >= 0),
    CHECK ("startAt" <= "firstAt" AND "firstAt" < "endAt" AND "firstAt" <= "lastAt" AND "lastAt" <= "endAt")
);

REVOKE ALL ON "HerdrHistoryDay", "HerdrHistorySession" FROM PUBLIC;
DO $access$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT DISTINCT c.oid::regclass AS target, a.grantee
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid IN ('"HerdrHistoryDay"'::regclass, '"HerdrHistorySession"'::regclass)
            AND a.grantee NOT IN (0, c.relowner)
    LOOP
        EXECUTE format('REVOKE ALL ON %s FROM %I', entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT ON "HerdrHistoryDay", "HerdrHistorySession" TO devws_app_runtime;
    END IF;
    IF to_regrole('devws_prod_backup') IS NOT NULL THEN
        GRANT SELECT ON "HerdrHistoryDay", "HerdrHistorySession" TO devws_prod_backup;
    END IF;
END;
$access$;

COMMIT;
