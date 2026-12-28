BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "Project"
    VALIDATE CONSTRAINT "Project_color_check",
    VALIDATE CONSTRAINT "Project_icon_check";

COMMIT;
