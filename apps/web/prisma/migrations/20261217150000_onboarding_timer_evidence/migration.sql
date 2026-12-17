BEGIN;

ALTER TABLE "CompletedTimerSession"
  ADD COLUMN "webStartedAndStopped" BOOLEAN NOT NULL DEFAULT false;

-- A Personal timer's first stop after its start closes that timer.
UPDATE "CompletedTimerSession" AS session
SET "webStartedAndStopped" = true
FROM "ProjectTimerRequest" AS start
JOIN LATERAL (
  SELECT "terminalProjectId"
  FROM "ProjectTimerRequest"
  WHERE "workspaceId" = start."workspaceId" AND "timerUserId" IS NULL
    AND action = 'stop' AND "inputRevision" > start."inputRevision"
  ORDER BY "inputRevision"
  LIMIT 1
) AS stop ON stop."terminalProjectId" IS NULL
WHERE session."workspaceId" = start."workspaceId"
  AND session."startRequestKey" = start."requestKey"
  AND start."timerUserId" IS NULL AND start.action = 'start'
  AND start."gitCheckoutState" IS NULL;

CREATE INDEX "CompletedTimerSession_onboarding_web_idx"
  ON "CompletedTimerSession" ("workspaceId", "projectId", "stoppedAt", id)
  WHERE "webStartedAndStopped";

CREATE INDEX "ProjectTimerRequest_onboarding_cli_idx"
  ON "ProjectTimerRequest" ("workspaceId")
  WHERE action = 'start' AND "gitCheckoutState" IS NOT NULL;

-- The server inserts the session before the stop receipt in the same transaction.
-- This also works for the previous app version during the upgrade.
CREATE FUNCTION mark_completed_web_timer_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
  WITH start AS (
    SELECT "requestKey", "gitCheckoutState"
    FROM "ProjectTimerRequest"
    WHERE "workspaceId" = NEW."workspaceId" AND "timerUserId" IS NULL
      AND action = 'start' AND "inputRevision" < NEW."inputRevision"
    ORDER BY "inputRevision" DESC
    LIMIT 1
  )
  UPDATE "CompletedTimerSession" AS session
  SET "webStartedAndStopped" = true
  FROM start
  WHERE session."workspaceId" = NEW."workspaceId"
    AND session."startRequestKey" = start."requestKey"
    AND start."gitCheckoutState" IS NULL;
  RETURN NULL;
END;
$$;

DO $path$
BEGIN
  EXECUTE format('ALTER FUNCTION mark_completed_web_timer_session() SET search_path = pg_catalog, %I, pg_temp', current_schema());
END;
$path$;

REVOKE ALL ON FUNCTION mark_completed_web_timer_session() FROM PUBLIC;

CREATE TRIGGER "ProjectTimerRequest_mark_completed_web_timer"
AFTER INSERT ON "ProjectTimerRequest"
FOR EACH ROW
WHEN (NEW.action = 'stop' AND NEW."timerUserId" IS NULL AND NEW."terminalProjectId" IS NULL)
EXECUTE FUNCTION mark_completed_web_timer_session();

COMMIT;
