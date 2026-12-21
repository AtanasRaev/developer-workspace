CREATE INDEX CONCURRENTLY "HerdrSubmission_pending_observation_idx"
    ON "HerdrSubmission" USING GIN (
        (ARRAY["workspaceId"]), (ARRAY["deviceId"]),
        jsonb_path_query_array(observations, '$[*].observationId')
    )
    WHERE "observationIdsPending" AND kind IN ('baseline', 'observations');
