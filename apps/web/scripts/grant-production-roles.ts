import { Client } from "pg";
import { appCallableRoutines, grantAppRuntime, runtime } from "./app-db-role.ts";
import {
  productionDatabase,
  productionDatabaseUrl,
  productionRoles,
} from "../src/lib/env/production.ts";

async function main() {
  const url = productionDatabaseUrl(process.env.DIRECT_URL, "migration");
  if (!url) throw new Error("invalid_migration_url");
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await db.connect();
  try {
    await db.query(
      "BEGIN; SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '10s'",
    );
    // These functions are owned by the migration role. Trigger execution uses the trigger's grants.
    await db.query(`REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM PUBLIC;
      ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${appCallableRoutines.join(", ")} TO ${runtime};`);
    await grantAppRuntime(db, productionDatabase);
    // Some migrations remove existing object grants. Grant read access after they finish.
    await db.query(`GRANT USAGE ON SCHEMA public TO ${productionRoles.backup};
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${productionRoles.backup};
      GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${productionRoles.backup};`);
    await db.query("COMMIT");
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error(
    "::error::Could not apply production database grants. Check role setup and the migration ledger.",
  );
  process.exitCode = 1;
});
