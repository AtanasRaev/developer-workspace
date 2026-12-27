CREATE INDEX CONCURRENTLY "HerdrAgentSession_profile_history" ON "HerdrAgentSession" ("workspaceId", "profileId") WHERE "profileId" IS NOT NULL;
