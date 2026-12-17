BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "PlatformAuditEvent"
    ADD COLUMN "feedbackId" UUID,
    ADD COLUMN "previousFeedbackStatus" "FeedbackStatus",
    ADD COLUMN "newFeedbackStatus" "FeedbackStatus";

-- Check new writes immediately. Keep the old check during validation.
ALTER TABLE "PlatformAuditEvent" ADD CONSTRAINT "PlatformAuditEvent_action_metadata" CHECK (
    (
        "feedbackId" IS NULL AND "previousFeedbackStatus" IS NULL AND "newFeedbackStatus" IS NULL
        AND (
            ("action" = 'ROLE_CHANGED' AND "grantId" IS NULL AND "previousRole" IS NOT NULL
                AND "newRole" IS NOT NULL AND "previousRole" <> "newRole")
            OR ("action" IN ('PLAN_GRANTED', 'PLAN_REVOKED') AND "actorId" IS NOT NULL
                AND "grantId" IS NOT NULL AND "previousRole" IS NULL AND "newRole" IS NULL)
        )
    )
    OR (
        "action" = 'FEEDBACK_STATUS_CHANGED' AND "actorId" IS NOT NULL AND "feedbackId" IS NOT NULL
        AND "previousFeedbackStatus" IS NOT NULL AND "newFeedbackStatus" IS NOT NULL
        AND "previousFeedbackStatus" <> "newFeedbackStatus"
        AND "grantId" IS NULL AND "previousRole" IS NULL AND "newRole" IS NULL
    )
) NOT VALID;

COMMIT;
