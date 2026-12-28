BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "ProjectTimer"
    ADD COLUMN "taskId" UUID,
    ADD COLUMN description VARCHAR(200),
    ADD CONSTRAINT "ProjectTimer_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", id) ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID,
    ADD CONSTRAINT "ProjectTimer_description_check" CHECK (
        description = btrim(description, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND char_length(description) BETWEEN 1 AND 200
        AND description !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ) NOT VALID,
    ADD CONSTRAINT "ProjectTimer_details_check" CHECK ("projectId" IS NOT NULL OR ("taskId" IS NULL AND description IS NULL)) NOT VALID;

ALTER TABLE "TeamProjectTimer"
    ADD COLUMN "taskId" UUID,
    ADD COLUMN description VARCHAR(200),
    ADD CONSTRAINT "TeamProjectTimer_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", id) ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID,
    ADD CONSTRAINT "TeamProjectTimer_description_check" CHECK (
        description = btrim(description, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND char_length(description) BETWEEN 1 AND 200
        AND description !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ) NOT VALID,
    ADD CONSTRAINT "TeamProjectTimer_details_check" CHECK ("projectId" IS NOT NULL OR ("taskId" IS NULL AND description IS NULL)) NOT VALID;

ALTER TABLE "CompletedTimerSession"
    ADD COLUMN "taskId" UUID,
    ADD COLUMN description VARCHAR(200),
    ADD COLUMN revision INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "CompletedTimerSession_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", id) ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID,
    ADD CONSTRAINT "CompletedTimerSession_description_check" CHECK (
        description = btrim(description, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND char_length(description) BETWEEN 1 AND 200
        AND description !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ) NOT VALID,
    ADD CONSTRAINT "CompletedTimerSession_revision_check" CHECK (revision >= 0) NOT VALID;

ALTER TABLE "TimeEntry"
    ADD COLUMN "taskId" UUID,
    ADD COLUMN description VARCHAR(200),
    ADD CONSTRAINT "TimeEntry_task_fkey" FOREIGN KEY ("workspaceId", "projectId", "taskId")
        REFERENCES "Task" ("workspaceId", "projectId", id) ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID,
    ADD CONSTRAINT "TimeEntry_description_check" CHECK (
        description = btrim(description, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND char_length(description) BETWEEN 1 AND 200
        AND description !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ) NOT VALID,
    ADD CONSTRAINT "TimeEntry_details_check" CHECK ("completedSessionId" IS NULL OR ("taskId" IS NULL AND description IS NULL)) NOT VALID;

-- Previous servers change the project without writing either detail.
CREATE FUNCTION clear_previous_timer_details() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW."projectId" IS DISTINCT FROM OLD."projectId"
       AND NEW."taskId" IS NOT DISTINCT FROM OLD."taskId"
       AND NEW.description IS NOT DISTINCT FROM OLD.description THEN
        NEW."taskId" := NULL;
        NEW.description := NULL;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION clear_previous_timer_details() FROM PUBLIC;

CREATE TRIGGER "ProjectTimer_clear_previous_details"
BEFORE UPDATE OF "projectId" ON "ProjectTimer"
FOR EACH ROW EXECUTE FUNCTION clear_previous_timer_details();

CREATE TRIGGER "TeamProjectTimer_clear_previous_details"
BEFORE UPDATE OF "projectId" ON "TeamProjectTimer"
FOR EACH ROW EXECUTE FUNCTION clear_previous_timer_details();

DO $access$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        REVOKE UPDATE ON "TimeEntry", "CompletedTimerSession" FROM devws_app_runtime;
        GRANT UPDATE ("startsAt", "endsAt", billable, revision, "updatedAt", "taskId", description)
            ON "TimeEntry" TO devws_app_runtime;
        GRANT UPDATE ("taskId", description, revision) ON "CompletedTimerSession" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
