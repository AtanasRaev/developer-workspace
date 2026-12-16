import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client } from "pg";
import {
  appCallableRoutines,
  createAppRuntimeRole,
  grantAppRuntime,
  RoleError,
  runtime,
} from "./app-db-role.ts";

const passwordPattern = /^[0-9a-f]{64}$/;

function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const key = (label: string) => createHmac("sha256", salted).update(label).digest();
  const stored = createHash("sha256").update(key("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${key("Server Key").toString("base64")}`;
}

async function restrictRoutineAndSequenceGrants(db: Client) {
  // The migration operator creates objects in public. Keep direct grants to other roles.
  try {
    await db.query(`
      REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, ${runtime};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, ${runtime};
      ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC, ${runtime};
      ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, ${runtime};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON ROUTINES FROM PUBLIC, ${runtime};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, ${runtime};
      GRANT EXECUTE ON FUNCTION ${appCallableRoutines.join(", ")} TO ${runtime};
    `);
  } catch {
    throw new RoleError("Could not reset the self-hosted routine and sequence grants.");
  }

  const { rows } = await db.query<{
    routines: boolean;
    sequences: boolean;
    defaults: boolean;
  }>(
    `SELECT NOT EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      LEFT JOIN pg_init_privs i ON i.classoid = 'pg_proc'::regclass
        AND i.objoid = p.oid AND i.objsubid = 0 AND i.privtype = 'i'
      WHERE n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
        AND (
          has_function_privilege($1, p.oid, 'EXECUTE WITH GRANT OPTION')
          OR CASE WHEN p.oid >= 16384 OR n.nspname NOT IN ('pg_catalog', 'information_schema')
            THEN has_function_privilege($1, p.oid, 'EXECUTE') <> (p.oid = ANY($2::regprocedure[]))
            ELSE has_function_privilege($1, p.oid, 'EXECUTE') AND NOT EXISTS (
              SELECT FROM aclexplode(coalesce(i.initprivs, acldefault('f', p.proowner)))
              WHERE grantee = 0 AND privilege_type = 'EXECUTE'
            ) END
        )
    ) AS routines, NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
        AND CASE WHEN c.relkind = 'S'
          THEN has_sequence_privilege($1, c.oid, 'USAGE,SELECT,UPDATE')
          ELSE false END
    ) AS sequences, NOT EXISTS (
      SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      WHERE d.defaclobjtype IN ('f', 'S')
        AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = $1))
    ) AS defaults`,
    [runtime, appCallableRoutines],
  );
  if (!rows[0]?.routines) throw new RoleError("The runtime has unexpected routine grants.");
  if (!rows[0]?.sequences) throw new RoleError("The runtime has unexpected sequence grants.");
  if (!rows[0]?.defaults) throw new RoleError("The runtime has unexpected default grants.");
}

export async function provisionSelfHostRuntime(db: Client, database: string, password: string) {
  if (!passwordPattern.test(password)) throw new Error("invalid_runtime_password");
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '10s'");
    const { rows } = await db.query<{ safe: boolean }>(
      `SELECT datname = $1 AND d.datdba = r.oid AND r.rolsuper
        AND session_user = current_user AND current_setting('server_version_num')::int >= 170000 AS safe
      FROM pg_database d JOIN pg_roles r ON r.rolname = current_user
      WHERE datname = current_database()`,
      [database],
    );
    if (!rows[0]?.safe) {
      throw new RoleError(
        "Connect as the database owner with PostgreSQL 17 or later superuser privileges. " +
          "For role integration tests, use a disposable loopback cluster with SCRAM password authentication. " +
          "Trust authentication accepts stale passwords.",
      );
    }

    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [runtime]);
    await createAppRuntimeRole(db);
    const result = await db.query<{ safe: boolean }>(
      `SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
        AND NOT EXISTS (
          SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
            AND refobjid = r.oid AND deptype = 'o'
            AND dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
            AND coalesce((pg_identify_object(classid, objid, objsubid)).schema, '')
              !~ '^pg_(toast_)?temp_[0-9]+$'
        )
        AND NOT has_database_privilege(r.oid, current_database(), 'CREATE')
        AND NOT EXISTS (
          SELECT FROM pg_namespace n WHERE has_schema_privilege(r.oid, n.oid, 'CREATE')
        ) AS safe
      FROM pg_roles r WHERE rolname = $1`,
      [runtime],
    );
    if (!result.rows[0]?.safe) throw new Error("unsafe_runtime_role");
    await grantAppRuntime(db, database);
    await restrictRoutineAndSequenceGrants(db);

    // Keep plaintext out of SQL. Keep the verifier out of statement parameters and errors in logs.
    await db.query(
      "SET LOCAL log_parameter_max_length = 0; SET LOCAL log_parameter_max_length_on_error = 0",
    );
    await db.query("SELECT set_config('devws_runtime.verifier', $1, true) IS NOT NULL", [
      scramVerifier(password),
    ]);
    await db.query(`DO $$ BEGIN
      EXECUTE format('ALTER ROLE ${runtime} PASSWORD %L', current_setting('devws_runtime.verifier'));
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE EXCEPTION 'Runtime password update failed';
    END $$`);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const rawUrl = process.env.DIRECT_URL;
  const password = process.env.RUNTIME_DATABASE_PASSWORD;
  if (!password || !passwordPattern.test(password)) {
    console.error("Set RUNTIME_DATABASE_PASSWORD to the output of openssl rand -hex 32.");
    process.exitCode = 1;
    return;
  }
  const url = new URL(rawUrl ?? "");
  if (
    url.protocol !== "postgresql:" ||
    url.host !== "postgres:5432" ||
    url.pathname !== "/devws" ||
    url.username !== "devws" ||
    !url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("unexpected_self_host_database");
  }
  const db = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5_000 });
  db.on("error", () => {});
  try {
    await db.connect();
    await provisionSelfHostRuntime(db, "devws", password);
  } finally {
    await db.end();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof RoleError
        ? error.message
        : "Could not configure the self-hosted database runtime role.",
    );
    process.exitCode = 1;
  });
}
