-- expand-contract-approved: replace only the validated attachment check to permit managed owners.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "GitHubAttachment" ADD CONSTRAINT "GitHubAttachment_managed_owner_check" CHECK (
        CASE WHEN "removedAt" IS NOT NULL THEN
            "removedBy" IS NOT NULL AND num_nonnulls(
                "repositoryId", "accountId", "repositoryName", "targetKey", "issueNumber",
                "issueNodeId", "branchName", "initialTipSha", "commitSha"
            ) = 0
        ELSE (
            "removedBy" IS NULL
            AND "repositoryId" ~ '^[1-9][0-9]{0,15}$'
            AND "accountId" ~ '^[1-9][0-9]{0,15}$'
            AND "repositoryName" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,38}/[A-Za-z0-9_.-]{1,100}$'
            AND "targetKey" = encode(sha256(convert_to(
                coalesce("issueNumber"::text, "branchName", "commitSha"), 'UTF8'
            )), 'hex')
            AND CASE "kind"
                WHEN 'ISSUE' THEN "issueNumber" BETWEEN 1 AND 9007199254740991 AND "issueNodeId" <> ''
                    AND num_nonnulls("branchName", "initialTipSha", "commitSha") = 0
                WHEN 'BRANCH' THEN "branchName" <> '' AND "initialTipSha" ~ '^[0-9a-f]{40}$'
                    AND num_nonnulls("issueNumber", "issueNodeId", "commitSha") = 0
                WHEN 'COMMIT' THEN "commitSha" ~ '^[0-9a-f]{40}$'
                    AND num_nonnulls("issueNumber", "issueNodeId", "branchName", "initialTipSha") = 0
            END
        ) IS TRUE END
    ) NOT VALID;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "GitHubAttachment" VALIDATE CONSTRAINT "GitHubAttachment_managed_owner_check";
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "GitHubAttachment" DROP CONSTRAINT "GitHubAttachment_state_check";
COMMIT;
