-- This migration is a single top-level DO statement so each batch can commit.
-- The preceding migration records new receipts during the backfill. The saved
-- sequence and position prevent an older receipt from replacing a newer identity.
DO $backfill$
DECLARE
    receipt record;
    last_id uuid;
    final_id uuid;
    processed integer;
BEGIN
    PERFORM set_config('lock_timeout', '2s', true);
    SELECT id INTO final_id FROM "HerdrSubmission" ORDER BY id DESC LIMIT 1;
    LOOP
        PERFORM set_config('lock_timeout', '2s', true);
        processed := 0;
        FOR receipt IN
            SELECT s AS submission FROM "HerdrSubmission" s
            JOIN "HerdrDevice" d ON (d."workspaceId", d.id) = (s."workspaceId", s."deviceId")
            WHERE s.id >= coalesce(last_id, '00000000-0000-0000-0000-000000000000'::uuid)
                AND s.id IS DISTINCT FROM last_id AND s.id <= final_id
            ORDER BY s.id LIMIT 128
            FOR KEY SHARE OF d
        LOOP
            IF (receipt.submission).kind IN ('baseline', 'observations') THEN
                PERFORM record_herdr_agent_identities(receipt.submission);
            END IF;
            last_id := (receipt.submission).id;
            processed := processed + 1;
        END LOOP;
        COMMIT;
        EXIT WHEN processed < 128;
    END LOOP;
END;
$backfill$;
