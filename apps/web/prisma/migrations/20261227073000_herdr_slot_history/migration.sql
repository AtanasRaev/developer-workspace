CREATE INDEX CONCURRENTLY "HerdrAgentSession_workspaceId_deviceId_slotId_idx" ON "HerdrAgentSession" ("workspaceId", "deviceId", "slotId", "firstAcceptedAt" DESC, "firstBaselineAt" DESC);
