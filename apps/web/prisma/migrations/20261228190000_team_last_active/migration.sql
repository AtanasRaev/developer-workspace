BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "WorkspaceMember"
    ADD COLUMN "shareLastActive" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "lastActiveHour" TIMESTAMPTZ(3),
    ADD CONSTRAINT "WorkspaceMember_lastActive_consent"
        CHECK ("shareLastActive" OR "lastActiveHour" IS NULL) NOT VALID,
    ADD CONSTRAINT "WorkspaceMember_lastActive_hour"
        CHECK (isfinite("lastActiveHour") AND
               "lastActiveHour" = date_trunc('hour', "lastActiveHour", 'UTC')) NOT VALID;

-- Preserve access to existing fields. New memberships always use the defaults.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE SELECT, INSERT, UPDATE ON "WorkspaceMember" FROM devws_app_runtime;
        GRANT INSERT ("workspaceId", "userId", "role", "shareWorkStatus", "shareWorkProject",
                      "shareOnlinePresence", "onlineUntil", "membershipVersion", "createdAt", "updatedAt"),
              SELECT ("workspaceId", "userId", "role", "shareWorkStatus", "shareWorkProject",
                      "shareOnlinePresence", "onlineUntil", "membershipVersion", "createdAt", "updatedAt",
                      "shareLastActive", "lastActiveHour"),
              UPDATE ("workspaceId", "userId", "role", "shareWorkStatus", "shareWorkProject",
                      "shareOnlinePresence", "onlineUntil", "membershipVersion", "createdAt", "updatedAt",
                      "shareLastActive", "lastActiveHour")
            ON "WorkspaceMember" TO devws_app_runtime;
    END IF;
END $$;

COMMIT;
