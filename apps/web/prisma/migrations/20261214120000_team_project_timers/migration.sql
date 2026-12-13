BEGIN;

-- Keep the Personal tables and their keys compatible with the previous build.
LOCK TABLE "Workspace", "Project", "WorkspaceMember" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "TeamProjectTimer" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "projectId" UUID,
    "activeUserId" UUID GENERATED ALWAYS AS (CASE WHEN "projectId" IS NULL THEN NULL ELSE "userId" END) STORED,
    "revision" INTEGER NOT NULL,
    "runningSince" TIMESTAMPTZ(3),
    "lastTransitionAt" TIMESTAMPTZ(3),

    CONSTRAINT "TeamProjectTimer_pkey" PRIMARY KEY ("workspaceId", "userId"),
    CONSTRAINT "TeamProjectTimer_revision_check" CHECK ("revision" > 0),
    CONSTRAINT "TeamProjectTimer_state_check" CHECK (
        ("projectId" IS NULL AND "runningSince" IS NULL AND "lastTransitionAt" IS NULL)
        OR (
            "projectId" IS NOT NULL
            AND "lastTransitionAt" IS NOT NULL
            AND date_trunc('second', "lastTransitionAt") = "lastTransitionAt"
            AND ("runningSince" IS NULL OR "runningSince" = "lastTransitionAt")
        )
    ),
    CONSTRAINT "TeamProjectTimer_workspaceId_fkey" FOREIGN KEY ("workspaceId")
        REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamProjectTimer_workspaceId_activeUserId_fkey" FOREIGN KEY ("workspaceId", "activeUserId")
        REFERENCES "WorkspaceMember"("workspaceId", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "TeamProjectTimer_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "Project"("workspaceId", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "TeamProjectTimer_workspaceId_userId_projectId_key" UNIQUE ("workspaceId", "userId", "projectId")
);

CREATE TABLE "TeamProjectTimerSegment" (
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TeamProjectTimerSegment_pkey" PRIMARY KEY ("workspaceId", "userId", "startsAt"),
    CONSTRAINT "TeamProjectTimerSegment_positive_interval_check" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "TeamProjectTimerSegment_whole_seconds_check" CHECK (
        date_trunc('second', "startsAt") = "startsAt"
        AND date_trunc('second', "endsAt") = "endsAt"
    ),
    CONSTRAINT "TeamProjectTimerSegment_workspaceId_userId_projectId_fkey" FOREIGN KEY ("workspaceId", "userId", "projectId")
        REFERENCES "TeamProjectTimer"("workspaceId", "userId", "projectId") ON DELETE CASCADE ON UPDATE RESTRICT
);

CREATE INDEX "TeamProjectTimer_workspaceId_projectId_idx" ON "TeamProjectTimer"("workspaceId", "projectId");
CREATE INDEX "TeamProjectTimer_workspaceId_activeUserId_idx" ON "TeamProjectTimer"("workspaceId", "activeUserId");

-- A legacy stop reads its request receipt before it writes time entries.
ALTER TABLE "ProjectTimerRequest"
    ADD COLUMN "timerUserId" UUID,
    ADD COLUMN "memberRequestKey" UUID,
    ADD CONSTRAINT "ProjectTimerRequest_member_scope_check" CHECK (
        ("timerUserId" IS NULL AND "memberRequestKey" IS NULL)
        OR ("timerUserId" IS NOT NULL AND "memberRequestKey" IS NOT NULL
            AND "terminalProjectId" IS NULL AND "gitCheckoutState" IS NULL AND "gitBranch" IS NULL)
    );
CREATE UNIQUE INDEX "ProjectTimerRequest_member_key"
    ON "ProjectTimerRequest" ("workspaceId", "timerUserId", "memberRequestKey");
CREATE INDEX "ProjectTimerRequest_member_transition_idx"
    ON "ProjectTimerRequest" ("workspaceId", "timerUserId", "action", "inputRevision");

ALTER TABLE "TimeEntry" ADD COLUMN "timerUserId" UUID;
CREATE INDEX "TimeEntry_workspaceId_timerUserId_endsAt_idx"
    ON "TimeEntry" ("workspaceId", "timerUserId", "endsAt");

CREATE OR REPLACE FUNCTION "guard_project_archive_with_timer"() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ProjectTimer"
        WHERE "workspaceId" = NEW."workspaceId" AND "projectId" = NEW."id"
    ) OR EXISTS (
        SELECT 1 FROM "TeamProjectTimer"
        WHERE "workspaceId" = NEW."workspaceId" AND "projectId" = NEW."id"
    ) THEN
        RAISE check_violation USING
            MESSAGE = 'Stop the timer before you archive the project.',
            CONSTRAINT = 'Project_unfinished_timer';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "time_entry_overlaps_team_project_timer"(
    workspace_id UUID, user_id UUID, starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
    SELECT EXISTS (
        SELECT 1 FROM "TeamProjectTimer"
        WHERE "workspaceId" = workspace_id AND "userId" = user_id AND "runningSince" < ends_at
    ) OR EXISTS (
        SELECT 1 FROM "TeamProjectTimerSegment"
        WHERE "workspaceId" = workspace_id AND "userId" = user_id
          AND "startsAt" < ends_at AND "endsAt" > starts_at
    );
$$;

CREATE OR REPLACE FUNCTION "guard_time_entry_with_timer"() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
BEGIN
    IF (CASE WHEN NEW."timerUserId" IS NULL THEN
        "time_entry_overlaps_project_timer"(NEW."workspaceId", NEW."startsAt", NEW."endsAt")
    ELSE
        "time_entry_overlaps_team_project_timer"(
            NEW."workspaceId", NEW."timerUserId", NEW."startsAt", NEW."endsAt"
        )
    END) THEN
        RAISE check_violation USING
            MESSAGE = 'The time entry overlaps an unfinished timer.',
            CONSTRAINT = 'TimeEntry_project_timer_overlap';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "TimeEntry_team_project_timer_guard"
BEFORE UPDATE OF "timerUserId" ON "TimeEntry"
FOR EACH ROW WHEN (OLD."timerUserId" IS DISTINCT FROM NEW."timerUserId")
EXECUTE FUNCTION "guard_time_entry_with_timer"();

REVOKE ALL ON FUNCTION "time_entry_overlaps_team_project_timer"(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ)
    FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, UPDATE ON "TeamProjectTimer" TO devws_app_runtime;
        GRANT SELECT, INSERT, DELETE ON "TeamProjectTimerSegment" TO devws_app_runtime;
        GRANT EXECUTE ON FUNCTION "time_entry_overlaps_team_project_timer"(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ)
            TO devws_app_runtime;
        IF current_schema() = 'public' THEN
            ALTER FUNCTION "guard_project_archive_with_timer"() SET search_path TO pg_catalog, public, pg_temp;
            ALTER FUNCTION "guard_time_entry_with_timer"() SET search_path TO pg_catalog, public, pg_temp;
            ALTER FUNCTION "time_entry_overlaps_team_project_timer"(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ)
                SET search_path TO pg_catalog, public, pg_temp;
        END IF;
    END IF;
END;
$$;

COMMIT;
