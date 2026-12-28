BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "Project"
    ADD COLUMN "color" TEXT,
    ADD COLUMN "icon" TEXT,
    ADD CONSTRAINT "Project_color_check" CHECK (
        "color" COLLATE "C" IN ('purple', 'blue', 'orange', 'mint', 'pink', 'gold', 'sky', 'gray')
    ) NOT VALID,
    ADD CONSTRAINT "Project_icon_check" CHECK (
        "icon" COLLATE "C" IN ('logo', 'layers', 'clapperboard', 'dumbbell', 'folders',
                               'orbit', 'activity', 'sun', 'bug', 'grid-2x2')
    ) NOT VALID;

COMMIT;
