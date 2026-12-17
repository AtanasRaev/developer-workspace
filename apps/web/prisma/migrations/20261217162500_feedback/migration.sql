BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TYPE "FeedbackCategory" AS ENUM ('BUG', 'IDEA', 'OTHER');
CREATE TYPE "FeedbackStatus" AS ENUM ('NEW', 'TRIAGED', 'CLOSED');

CREATE TABLE "Feedback" (
    "id" UUID NOT NULL PRIMARY KEY,
    "userId" UUID NOT NULL,
    "submissionId" UUID,
    "category" "FeedbackCategory" NOT NULL,
    "message" VARCHAR(2000) NOT NULL,
    "pagePath" VARCHAR(2048),
    "appVersion" VARCHAR(128),
    "status" "FeedbackStatus" NOT NULL DEFAULT 'NEW',
    "adminNote" VARCHAR(1000),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "Feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Feedback_message_required" CHECK (length(btrim("message")) > 0),
    CONSTRAINT "Feedback_page_path" CHECK (
        "pagePath" LIKE '/%' AND "pagePath" NOT LIKE '//%'
        AND "pagePath" !~ '[[:space:][:cntrl:]?#]' AND strpos("pagePath", chr(92)) = 0
    )
);

CREATE UNIQUE INDEX "Feedback_userId_submissionId_key" ON "Feedback" ("userId", "submissionId");
CREATE INDEX "Feedback_createdAt_id_idx" ON "Feedback" ("createdAt" DESC, "id" DESC);
CREATE INDEX "Feedback_userId_createdAt_id_idx" ON "Feedback" ("userId", "createdAt" DESC, "id" DESC);
CREATE INDEX "Feedback_status_createdAt_id_idx" ON "Feedback" ("status", "createdAt" DESC, "id" DESC);
CREATE INDEX "Feedback_category_createdAt_id_idx" ON "Feedback" ("category", "createdAt" DESC, "id" DESC);

REVOKE ALL ON "Feedback" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE ALL ON "Feedback" FROM devws_app_runtime;
        GRANT SELECT ON "Feedback" TO devws_app_runtime;
        GRANT INSERT ("id", "userId", "submissionId", "category", "message", "pagePath", "appVersion", "createdAt", "updatedAt")
            ON "Feedback" TO devws_app_runtime;
        GRANT UPDATE ("status", "adminNote", "updatedAt") ON "Feedback" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
