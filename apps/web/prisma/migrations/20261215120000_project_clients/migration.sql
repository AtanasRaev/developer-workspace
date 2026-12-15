BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "Client" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Client_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Client_workspaceId_fkey" FOREIGN KEY ("workspaceId")
        REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Client_workspaceId_id_key" ON "Client"("workspaceId", "id");

ALTER TABLE "Project" ADD COLUMN "clientId" UUID;
CREATE INDEX "Project_workspaceId_clientId_idx" ON "Project"("workspaceId", "clientId");
ALTER TABLE "Project" ADD CONSTRAINT "Project_workspaceId_clientId_fkey"
    FOREIGN KEY ("workspaceId", "clientId") REFERENCES "Client"("workspaceId", "id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;

DO $access$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT DISTINCT a.grantee
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid = '"Client"'::regclass AND a.grantee <> c.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON "Client" FROM %s',
            CASE WHEN entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT ON "Client" TO devws_app_runtime;
        GRANT UPDATE ("name", "updatedAt") ON "Client" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
