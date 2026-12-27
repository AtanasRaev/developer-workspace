-- Run after the DDL transaction releases the parent and session table locks.
-- A missing first baseline cannot establish either time.
UPDATE "HerdrAgentSession" s
SET "firstAcceptedAt" = b."receivedAt", "firstBaselineAt" = b."sentAt"
FROM "HerdrSubmission" b
WHERE s."firstAcceptedAt" IS NULL AND b."workspaceId" = s."workspaceId"
    AND b."deviceId" = s."deviceId" AND b."streamId" = s."firstStreamId"
    AND b.sequence = 0 AND b.kind = 'baseline' AND b."durableSessions";
