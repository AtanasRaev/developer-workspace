CREATE UNIQUE INDEX CONCURRENTLY "HerdrAgentSession_live_profile" ON "HerdrAgentSession" ("workspaceId", "profileId") WHERE "profileId" IS NOT NULL AND NOT ended AND "releasedAt" IS NULL;
