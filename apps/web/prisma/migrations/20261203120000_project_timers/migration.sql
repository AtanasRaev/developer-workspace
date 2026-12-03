BEGIN;

-- Take locks on existing tables in the order used by application writers.
LOCK TABLE "Workspace", "Project" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "ProjectTimer" (
    "workspaceId" UUID NOT NULL,
    "projectId" UUID,
    "revision" INTEGER NOT NULL,
    "runningSince" TIMESTAMPTZ(3),
    "lastTransitionAt" TIMESTAMPTZ(3),

    CONSTRAINT "ProjectTimer_pkey" PRIMARY KEY ("workspaceId"),
    CONSTRAINT "ProjectTimer_revision_check" CHECK ("revision" > 0),
    CONSTRAINT "ProjectTimer_state_check" CHECK (
        ("projectId" IS NULL AND "runningSince" IS NULL AND "lastTransitionAt" IS NULL)
        OR (
            "projectId" IS NOT NULL
            AND "lastTransitionAt" IS NOT NULL
            AND date_trunc('second', "lastTransitionAt") = "lastTransitionAt"
            AND ("runningSince" IS NULL OR "runningSince" = "lastTransitionAt")
        )
    ),
    CONSTRAINT "ProjectTimer_workspaceId_fkey" FOREIGN KEY ("workspaceId")
        REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectTimer_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "Project"("workspaceId", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "ProjectTimer_workspaceId_projectId_key" UNIQUE ("workspaceId", "projectId")
);

CREATE TABLE "ProjectTimerSegment" (
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProjectTimerSegment_pkey" PRIMARY KEY ("workspaceId", "startsAt"),
    CONSTRAINT "ProjectTimerSegment_positive_interval_check" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "ProjectTimerSegment_whole_seconds_check" CHECK (
        date_trunc('second', "startsAt") = "startsAt"
        AND date_trunc('second', "endsAt") = "endsAt"
    ),
    CONSTRAINT "ProjectTimerSegment_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "ProjectTimer"("workspaceId", "projectId") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE INDEX "ProjectTimerSegment_workspaceId_projectId_idx" ON "ProjectTimerSegment"("workspaceId", "projectId");

CREATE TABLE "ProjectTimerRequest" (
    "workspaceId" UUID NOT NULL,
    "requestKey" UUID NOT NULL,
    "inputRevision" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "projectId" UUID,

    CONSTRAINT "ProjectTimerRequest_pkey" PRIMARY KEY ("workspaceId", "requestKey"),
    CONSTRAINT "ProjectTimerRequest_revision_check" CHECK ("inputRevision" >= 0),
    CONSTRAINT "ProjectTimerRequest_action_check" CHECK (
        ("action" = 'start' AND "projectId" IS NOT NULL)
        OR ("action" IN ('pause', 'resume', 'stop') AND "projectId" IS NULL)
    ),
    CONSTRAINT "ProjectTimerRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId")
        REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- This guard also applies to the prior app build. The project row is locked before the
-- trigger runs. A volatile function reads the timer with a new Read Committed snapshot.
CREATE FUNCTION "guard_project_archive_with_timer"() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ProjectTimer"
        WHERE "workspaceId" = NEW."workspaceId" AND "projectId" = NEW."id"
    ) THEN
        RAISE check_violation USING
            MESSAGE = 'Stop the timer before you archive the project.',
            CONSTRAINT = 'Project_unfinished_timer';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Project_unfinished_timer_guard"
BEFORE UPDATE OF "archivedAt" ON "Project"
FOR EACH ROW WHEN (OLD."archivedAt" IS NULL AND NEW."archivedAt" IS NOT NULL)
EXECUTE FUNCTION "guard_project_archive_with_timer"();

CREATE FUNCTION "time_entry_overlaps_project_timer"(
    workspace_id UUID, starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ProjectTimer"
        WHERE "workspaceId" = workspace_id AND "runningSince" < ends_at
    ) OR EXISTS (
        SELECT 1 FROM "ProjectTimerSegment"
        WHERE "workspaceId" = workspace_id AND "startsAt" < ends_at AND "endsAt" > starts_at
    );
$$;

-- The prior manual writer already locks the workspace before it writes TimeEntry.
CREATE FUNCTION "guard_time_entry_with_timer"() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
BEGIN
    IF "time_entry_overlaps_project_timer"(NEW."workspaceId", NEW."startsAt", NEW."endsAt") THEN
        RAISE check_violation USING
            MESSAGE = 'The time entry overlaps an unfinished timer.',
            CONSTRAINT = 'TimeEntry_project_timer_overlap';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "TimeEntry_project_timer_guard"
BEFORE INSERT OR UPDATE OF "workspaceId", "startsAt", "endsAt" ON "TimeEntry"
FOR EACH ROW EXECUTE FUNCTION "guard_time_entry_with_timer"();

COMMIT;
