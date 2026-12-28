BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "UserPreferences" VALIDATE CONSTRAINT "UserPreferences_appearance_check";

COMMIT;
