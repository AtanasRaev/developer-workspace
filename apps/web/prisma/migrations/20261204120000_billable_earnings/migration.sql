BEGIN;

-- Take locks in the order used by application writers before changing the tables.
LOCK TABLE "Workspace", "Project" IN SHARE ROW EXCLUSIVE MODE;

-- The previous timer writer reads the receipt before it accesses entries.
ALTER TABLE "ProjectTimerRequest" ADD COLUMN "billable" BOOLEAN,
    ADD CONSTRAINT "ProjectTimerRequest_billable_check" CHECK ("billable" IS NULL OR "action" = 'stop');

ALTER TABLE "TimeEntry" ADD COLUMN "billable" BOOLEAN;

-- CreateTable
CREATE TABLE "TimeEntryPriceSegment" (
    "workspaceId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "rateAmount" DECIMAL(19,4),
    "currency" "ProjectCurrency",
    "rateRevision" INTEGER,

    CONSTRAINT "TimeEntryPriceSegment_pkey" PRIMARY KEY ("workspaceId", "entryId", "startsAt"),
    CONSTRAINT "TimeEntryPriceSegment_interval_check" CHECK (
        "endsAt" > "startsAt"
        AND date_trunc('second', "startsAt") = "startsAt"
        AND date_trunc('second', "endsAt") = "endsAt"
    ),
    CONSTRAINT "TimeEntryPriceSegment_rate_check" CHECK (
        ("rateAmount" IS NULL AND "currency" IS NULL AND "rateRevision" IS NULL)
        OR ("rateAmount" IS NOT NULL AND "currency" IS NOT NULL AND "rateRevision" IS NOT NULL
            AND "rateAmount" >= 0 AND "rateAmount" <> 'NaN'::numeric AND "rateRevision" >= 0)
    )
);

-- CreateIndex
CREATE INDEX "ProjectRate_workspaceId_projectId_effectiveAt_revision_idx" ON "ProjectRate"("workspaceId", "projectId", "effectiveAt", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "TimeEntry_workspaceId_id_key" ON "TimeEntry"("workspaceId", "id");

-- AddForeignKey
ALTER TABLE "TimeEntryPriceSegment" ADD CONSTRAINT "TimeEntryPriceSegment_workspaceId_entryId_fkey" FOREIGN KEY ("workspaceId", "entryId") REFERENCES "TimeEntry"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Validate final coverage once per entry write. This also guards old writers, which
-- cannot replace snapshots when they correct entry bounds. Date ranges detect gaps.
-- Comparing lengths also detects overlaps, which range_agg would otherwise merge.
CREATE FUNCTION "guard_time_entry_price_coverage"() RETURNS trigger
LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
DECLARE
    entry "TimeEntry"%ROWTYPE;
    covered TSTZMULTIRANGE;
    duration INTERVAL;
BEGIN
    SELECT * INTO entry FROM "TimeEntry"
    WHERE "workspaceId" = NEW."workspaceId" AND "id" = NEW."id";
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT range_agg(tstzrange("startsAt", "endsAt", '[)')), sum("endsAt" - "startsAt")
    INTO covered, duration
    FROM "TimeEntryPriceSegment"
    WHERE "workspaceId" = entry."workspaceId" AND "entryId" = entry."id";

    IF (entry."billable" IS TRUE OR covered IS NOT NULL) AND (
        covered IS DISTINCT FROM tstzmultirange(tstzrange(entry."startsAt", entry."endsAt", '[)'))
        OR duration IS DISTINCT FROM entry."endsAt" - entry."startsAt"
    ) THEN
        RAISE check_violation USING
            MESSAGE = 'Saved prices must cover the time entry.',
            CONSTRAINT = 'TimeEntry_price_coverage';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "TimeEntry_price_coverage_guard"
AFTER INSERT OR UPDATE OF "workspaceId", "startsAt", "endsAt", "billable" ON "TimeEntry"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION "guard_time_entry_price_coverage"();

COMMIT;
