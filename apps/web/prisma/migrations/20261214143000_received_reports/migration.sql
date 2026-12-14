BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_catalog.set_config('search_path', pg_catalog.format('%I, pg_temp', pg_catalog.current_schema()), true);

CREATE VIEW "ReceivedReport" AS
SELECT report."workspaceId", report."projectId", report."id", report."title", report."externalId",
  CASE
    WHEN event."deliveredAt" IS NOT NULL THEN 'Processed'
    WHEN event."terminalAt" IS NOT NULL THEN 'Failed'
    WHEN event."claimToken" IS NOT NULL AND event."availableAt" > statement_timestamp() THEN 'Processing'
    ELSE 'Pending'
  END AS status,
  task."id" AS "taskId"
FROM "ExternalReport" report
LEFT JOIN "OutboxEvent" event
  ON event."workspaceId" = report."workspaceId" AND event."reportId" = report."id"
LEFT JOIN "OutboxConsumerCompletion" completion
  ON completion."workspaceId" = event."workspaceId" AND completion."eventId" = event."id"
    AND completion.consumer = 'report_task'
LEFT JOIN "Task" task
  ON completion."eventId" IS NOT NULL AND task."workspaceId" = report."workspaceId"
    AND task."projectId" = report."projectId" AND task."creationKey" = report."id";

DO $access$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT DISTINCT a.grantee
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = '"ReceivedReport"'::regclass AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON "ReceivedReport" FROM %s',
      CASE WHEN entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
  END LOOP;
  IF to_regrole('devws_app_runtime') IS NOT NULL THEN
    GRANT SELECT ON "ReceivedReport" TO devws_app_runtime;
  END IF;
END;
$access$;

COMMIT;
