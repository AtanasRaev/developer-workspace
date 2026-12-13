ALTER TABLE "WorkspaceMember"
    ADD COLUMN "shareOnlinePresence" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "onlineUntil" TIMESTAMPTZ(3),
    ADD CONSTRAINT "WorkspaceMember_online_requires_sharing"
        CHECK ("shareOnlinePresence" OR "onlineUntil" IS NULL);
