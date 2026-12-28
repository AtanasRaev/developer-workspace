BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "UserPreferences"
    ADD COLUMN "appearance" TEXT NOT NULL DEFAULT 'SYSTEM',
    ADD CONSTRAINT "UserPreferences_appearance_check"
        CHECK ("appearance" IN ('SYSTEM', 'LIGHT', 'DARK')) NOT VALID;

DO $access$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT UPDATE ("appearance") ON "UserPreferences" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
