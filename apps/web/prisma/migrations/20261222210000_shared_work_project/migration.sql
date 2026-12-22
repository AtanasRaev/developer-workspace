BEGIN;
SET LOCAL lock_timeout = '2s';

-- CHECK validation scans the table under ACCESS EXCLUSIVE. The timeout limits only the lock wait.
ALTER TABLE "WorkspaceMember"
    ADD COLUMN "shareWorkProject" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "WorkspaceMember_project_requires_status"
        CHECK (NOT "shareWorkProject" OR "shareWorkStatus");

-- After a rollback, the previous app updates only shareWorkStatus.
CREATE FUNCTION clear_work_project_sharing() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    NEW."shareWorkProject" := false;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION clear_work_project_sharing() FROM PUBLIC;

CREATE TRIGGER "WorkspaceMember_clear_work_project_sharing"
BEFORE UPDATE OF "shareWorkStatus" ON "WorkspaceMember"
FOR EACH ROW
WHEN (OLD."shareWorkStatus" AND NOT NEW."shareWorkStatus")
EXECUTE FUNCTION clear_work_project_sharing();

COMMIT;
