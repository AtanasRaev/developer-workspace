import { Client } from "pg";
import {
  checkRestrictedRole,
  checkTableGrants,
  grantAppRuntime,
  identifier,
  restrictRoutineAndSequenceGrants,
  runtime,
} from "./app-db-role.ts";
import { withGuardedClient } from "./guarded-pg-client.ts";
import {
  productionDatabase,
  productionDatabaseUrl,
  productionRoles,
} from "../src/lib/env/production.ts";

const backup = productionRoles.backup;
const grantees = `PUBLIC, ${runtime}, ${backup}`;

export async function grantProductionRoles(db: Client, database: string) {
  await db.query(
    "BEGIN; SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '10s'",
  );
  try {
    const { rows } = await db.query<{ safe: boolean }>(
      `SELECT datname = $1 AND datdba = current_user::regrole AND session_user = current_user
        AND current_setting('server_version_num')::int >= 170000 AS safe
      FROM pg_database WHERE datname = current_database()`,
      [database],
    );
    if (!rows[0]?.safe) throw new Error("Unexpected production database owner.");

    await checkRestrictedRole(db, runtime);
    await checkRestrictedRole(db, backup);
    await db.query(`
      REVOKE ALL ON DATABASE ${identifier(database)} FROM ${grantees};
      REVOKE ALL ON SCHEMA public FROM ${grantees};
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${grantees};
      ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM ${grantees};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ${grantees};
      ALTER DEFAULT PRIVILEGES REVOKE ALL ON SCHEMAS FROM ${grantees};
      GRANT CONNECT ON DATABASE ${identifier(database)} TO ${backup};
      GRANT USAGE ON SCHEMA public TO ${backup};
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${backup};
    `);
    await grantAppRuntime(db, database);
    await restrictRoutineAndSequenceGrants(db, backup);
    const tables = await db.query<{ table: string }>(`
      SELECT c.relname AS "table" FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'f', 'p')
    `);
    await checkTableGrants(
      db,
      backup,
      tables.rows.map(({ table }) => ({ table, privilege: "SELECT" })),
    );

    const limits = await db.query<{ safe: boolean }>(
      `SELECT NOT EXISTS (
        SELECT FROM pg_roles r WHERE r.rolname IN ($1, $2) AND (
          NOT has_database_privilege(r.oid, current_database(), 'CONNECT')
          OR has_database_privilege(r.oid, current_database(), 'CREATE,TEMPORARY,CONNECT WITH GRANT OPTION')
          OR NOT has_schema_privilege(r.oid, 'public', 'USAGE')
          OR EXISTS (SELECT FROM pg_namespace n
            WHERE has_schema_privilege(r.oid, n.oid, 'CREATE,USAGE WITH GRANT OPTION'))
        )
      ) AND NOT EXISTS (
        SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE a.grantee IN (0, $1::regrole::oid, $2::regrole::oid)
      ) AND EXISTS (
        SELECT FROM pg_db_role_setting s WHERE s.setrole = $2::regrole
          AND s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND 'default_transaction_read_only=on' = ANY(s.setconfig)
      ) AS safe`,
      [runtime, backup],
    );
    if (!limits.rows[0]?.safe) throw new Error("Unexpected production role grants or settings.");
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const url = productionDatabaseUrl(
    process.env.DIRECT_URL,
    "migration",
    process.env.PRODUCTION_DB_ENDPOINT,
  );
  if (!url) throw new Error("Invalid production migration URL.");
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await withGuardedClient(db, () => grantProductionRoles(db, productionDatabase));
}

if (import.meta.main) {
  main().catch(() => {
    console.error(
      "::error::Could not apply production database grants. Check role setup and the migration ledger.",
    );
    process.exitCode = 1;
  });
}
