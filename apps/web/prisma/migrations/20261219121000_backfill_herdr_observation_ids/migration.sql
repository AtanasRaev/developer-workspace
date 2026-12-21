-- The preceding migration records all new receipts. Limit each transaction to
-- one stored receipt (at most 256 observation IDs and one device row lock).
-- A retry starts at the beginning and checks the source of each existing key.
DO $backfill$
DECLARE
    receipt record;
    last_id uuid;
    final_id uuid;
    saved integer;
BEGIN
    PERFORM set_config('lock_timeout', '2s', true);
    SELECT id INTO final_id FROM "HerdrSubmission" ORDER BY id DESC LIMIT 1;
    LOOP
        PERFORM set_config('lock_timeout', '2s', true);
        -- Lock the device before the ledger insert, as intake does. This
        -- also prevents device deletion during the batch.
        SELECT s.* INTO receipt FROM "HerdrSubmission" s
        JOIN "HerdrDevice" d ON (d."workspaceId", d.id) = (s."workspaceId", s."deviceId")
        WHERE s.id >= coalesce(last_id, '00000000-0000-0000-0000-000000000000'::uuid)
            AND s.id IS DISTINCT FROM last_id AND s.id <= final_id
            AND s.kind IN ('baseline', 'observations')
        ORDER BY s.id LIMIT 1
        FOR KEY SHARE OF d;
        EXIT WHEN NOT FOUND;

        INSERT INTO "HerdrObservationId" ("workspaceId", "deviceId", "observationId", "sourceReceiptId")
        SELECT receipt."workspaceId", receipt."deviceId", (value->>'observationId')::uuid, receipt.id
        FROM jsonb_array_elements(receipt.observations) AS sample(value)
        ON CONFLICT DO NOTHING;

        -- A key from another receipt (including one inserted by intake)
        -- is a duplicate. A key from this receipt is safe to retry.
        SELECT count(DISTINCT (value->>'observationId')::uuid) INTO saved
        FROM jsonb_array_elements(receipt.observations) AS sample(value)
        WHERE (
            SELECT o."sourceReceiptId" FROM "HerdrObservationId" o
            WHERE o."workspaceId" = receipt."workspaceId" AND o."deviceId" = receipt."deviceId"
                AND o."observationId" = (value->>'observationId')::uuid
        ) = receipt.id;
        IF saved <> jsonb_array_length(receipt.observations) THEN
            RAISE EXCEPTION 'Existing Herdr observation IDs are not unique within a device binding';
        END IF;
        -- Remove the receipt from the pending index in the same transaction
        -- that records and checks its IDs.
        UPDATE "HerdrSubmission" SET "observationIdsPending" = false
        WHERE id = receipt.id AND "observationIdsPending";
        last_id := receipt.id;
        COMMIT;
    END LOOP;
    -- No new receipt uses the pending index. Disable the historical check
    -- after all batches commit so normal intake performs only the ledger check.
    ALTER TABLE "HerdrSubmission" DISABLE TRIGGER "HerdrSubmission_01_pending_observation_guard";
END;
$backfill$;
