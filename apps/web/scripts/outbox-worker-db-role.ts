import { pathToFileURL } from "node:url";
import { Client } from "pg";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseIdentity,
} from "../prisma/db-target-guard.ts";
import { UTC_POSTGRES_OPTIONS } from "../prisma/postgres-time-zone.ts";

const worker = "devws_outbox_worker";
const routines = [
  "public.purge_github_connection_flows()",
  "public.merge_outbox_claim()",
  "public.merge_outbox_process(uuid,uuid)",
  "public.merge_outbox_retry(uuid,uuid)",
  "public.merge_outbox_unhealthy(uuid[])",
];
const requeue = "public.merge_outbox_requeue(uuid,text)";
const reportEnqueue = "public.report_outbox_enqueue()";
type Action = "provision" | "check";

class RoleError extends Error {}

export function localWorkerTarget(raw: string, test: boolean, otherUrls: (string | undefined)[]) {
  try {
    if (test) assertTestDatabaseUrl(raw, otherUrls);
    const url = new URL(raw);
    const { host, port, user, database } = databaseIdentity(raw);
    if (
      !["127.0.0.1", "::1"].includes(host) ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      !user ||
      url.hash ||
      (url.search !== "" && url.search !== "?sslmode=disable") ||
      (!test && database !== "devws_dev")
    ) {
      throw new Error();
    }
    return {
      host,
      port: Number(port),
      user,
      database,
      password: decodeURIComponent(url.password),
      ssl: false,
      options: `-c search_path=pg_catalog ${UTC_POSTGRES_OPTIONS}`,
      connectionTimeoutMillis: 2500,
      statement_timeout: 10000,
    };
  } catch {
    throw new RoleError("invalid_local_target");
  }
}

async function requireSafe(db: Client, code: string, sql: string, values: unknown[] = []) {
  const { rows } = await db.query<{ safe: boolean }>(sql, values);
  if (rows[0]?.safe !== true) throw new RoleError(code);
}

async function checkRoutineDefinitions(db: Client) {
  await requireSafe(
    db,
    "unsafe_outbox_routines",
    `SELECT count(*) = cardinality($1::text[]) AND bool_and(
        p.proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        AND p.prosecdef = (p.oid <> to_regprocedure($4))
        AND coalesce('search_path=public, pg_temp' = ANY(p.proconfig), false)
        AND NOT EXISTS (
          SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee <> p.proowner
            AND (p.oid NOT IN (SELECT to_regprocedure(signature) FROM unnest($2::text[]) s(signature))
              OR a.grantee IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname = $3) OR a.is_grantable)
        )
      ) AS safe
      FROM pg_proc p
      WHERE p.oid IN (SELECT to_regprocedure(signature) FROM unnest($1::text[]) s(signature))`,
    [[...routines, requeue, reportEnqueue], routines, worker, requeue],
  );
}

async function checkWorker(db: Client) {
  await requireSafe(
    db,
    "unsafe_worker_role",
    `SELECT rolcanlogin AND rolpassword IS NULL
      AND NOT (rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolvaliduntil IS NULL AND rolconnlimit = -1
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid OR roleid = r.oid)
      AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = r.oid)
      AS safe
    FROM pg_authid r WHERE rolname = $1`,
    [worker],
  );
  await requireSafe(
    db,
    "unexpected_database_privileges",
    `SELECT NOT EXISTS (
      SELECT FROM pg_database d
      WHERE has_database_privilege($1, d.oid, 'CONNECT') <> (d.datname = current_database())
         OR (d.datname = current_database() AND (
           NOT d.datallowconn OR has_database_privilege($1, d.oid, 'CREATE,TEMPORARY,CONNECT WITH GRANT OPTION')
         ))
    ) AS safe`,
    [worker],
  );
  await requireSafe(
    db,
    "unexpected_schema_privileges",
    `SELECT has_schema_privilege($1, 'public', 'USAGE') AND NOT EXISTS (
      SELECT FROM pg_namespace n
      WHERE has_schema_privilege($1, n.oid, 'CREATE,USAGE WITH GRANT OPTION')
         OR (n.nspname NOT IN ('pg_catalog', 'public')
           AND has_schema_privilege($1, n.oid, 'USAGE'))
    ) AS safe`,
    [worker],
  );
  await requireSafe(
    db,
    "unexpected_relation_privileges",
    `SELECT NOT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE (c.oid >= 16384 OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
        AND CASE
          WHEN c.relkind IN ('r', 'v', 'm', 'f', 'p') THEN
            has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
            OR has_any_column_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
            OR EXISTS (
              SELECT FROM pg_attribute a, LATERAL aclexplode(a.attacl) acl
              WHERE a.attrelid = c.oid AND a.attnum < 0 AND NOT a.attisdropped AND acl.grantee = 0
            )
          WHEN c.relkind = 'S' THEN has_sequence_privilege($1, c.oid, 'USAGE,SELECT,UPDATE')
          ELSE false
        END
    ) AS safe`,
    [worker],
  );
  await requireSafe(
    db,
    "unexpected_routine_privileges",
    `SELECT NOT EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE (p.oid >= 16384 OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
        AND (
          has_function_privilege($1, p.oid, 'EXECUTE') <> (p.oid = ANY($2::regprocedure[]))
          OR has_function_privilege($1, p.oid, 'EXECUTE WITH GRANT OPTION')
        )
    ) AS safe`,
    [worker, routines],
  );
  await requireSafe(
    db,
    "unexpected_system_privileges",
    `WITH objects(classid, objid, objsubid, acl, default_acl) AS (
      SELECT 'pg_class'::regclass, c.oid, 0, c.relacl,
        acldefault(CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner)
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid < 16384 AND n.nspname = 'pg_catalog'
      UNION ALL
      SELECT 'pg_class'::regclass, c.oid, a.attnum, a.attacl, NULL::aclitem[]
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.oid < 16384 AND n.nspname = 'pg_catalog'
        AND NOT a.attisdropped AND a.attacl IS NOT NULL
      UNION ALL
      SELECT 'pg_proc'::regclass, p.oid, 0, p.proacl, acldefault('f', p.proowner)
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.oid < 16384 AND n.nspname = 'pg_catalog'
    )
    SELECT NOT EXISTS (
      SELECT FROM objects o
      LEFT JOIN pg_init_privs i ON (i.classoid, i.objoid, i.objsubid) = (o.classid, o.objid, o.objsubid)
        AND i.privtype = 'i'
      CROSS JOIN LATERAL aclexplode(coalesce(o.acl, o.default_acl)) a
      WHERE a.grantee = 0 AND NOT EXISTS (
        SELECT FROM aclexplode(coalesce(i.initprivs, o.default_acl)) initial
        WHERE initial.grantee = 0 AND initial.privilege_type = a.privilege_type
      )
    ) AS safe`,
  );
  await requireSafe(
    db,
    "unexpected_other_privileges",
    `SELECT NOT EXISTS (
      SELECT FROM pg_type t LEFT JOIN pg_class c ON c.oid = t.typrelid
      WHERE t.oid >= 16384 AND t.typelem = 0 AND (t.typrelid = 0 OR c.relkind = 'c')
        AND has_type_privilege($1, t.oid, 'USAGE')
    ) AND NOT EXISTS (
      SELECT FROM pg_language l WHERE l.lanname NOT IN ('internal', 'c', 'sql', 'plpgsql')
        AND has_language_privilege($1, l.oid, 'USAGE')
    ) AND NOT EXISTS (
      SELECT FROM pg_foreign_data_wrapper f WHERE has_foreign_data_wrapper_privilege($1, f.oid, 'USAGE')
    ) AND NOT EXISTS (
      SELECT FROM pg_foreign_server f WHERE has_server_privilege($1, f.oid, 'USAGE')
    ) AND NOT EXISTS (
      SELECT FROM pg_largeobject_metadata l, LATERAL aclexplode(l.lomacl) a WHERE a.grantee = 0
    ) AND NOT EXISTS (
      SELECT FROM pg_tablespace t WHERE has_tablespace_privilege($1, t.oid, 'CREATE')
    ) AND NOT EXISTS (
      SELECT FROM pg_parameter_acl p, LATERAL aclexplode(p.paracl) a WHERE a.grantee = 0
    ) AS safe`,
    [worker],
  );
  // Shared dependencies also expose direct grants and ownership in other databases.
  await requireSafe(
    db,
    "unexpected_grants_or_ownership",
    `WITH target AS (
      SELECT oid FROM pg_database WHERE datname = current_database()
    ), expected(dbid, classid, objid) AS (
      SELECT 0::oid, 'pg_database'::regclass::oid, oid FROM target
      UNION ALL SELECT target.oid, 'pg_namespace'::regclass::oid, 'public'::regnamespace::oid FROM target
      UNION ALL SELECT target.oid, 'pg_proc'::regclass::oid, signature::regprocedure::oid
        FROM target CROSS JOIN unnest($2::text[]) s(signature)
    ), actual AS (
      SELECT d.dbid, d.classid, d.objid, d.objsubid, d.deptype
      FROM pg_shdepend d
      WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = $1::regrole
    )
    SELECT NOT EXISTS (
      SELECT dbid, classid, objid FROM expected
      EXCEPT SELECT dbid, classid, objid FROM actual WHERE objsubid = 0 AND deptype = 'a'
    ) AND NOT EXISTS (
      SELECT FROM actual a WHERE a.objsubid <> 0 OR a.deptype <> 'a'
        OR NOT EXISTS (
          SELECT FROM expected e WHERE (e.dbid, e.classid, e.objid) = (a.dbid, a.classid, a.objid)
        )
    ) AS safe`,
    [worker, routines],
  );
}

// The caller controls the transaction and sets a trusted search path before calling this function.
export async function applyOutboxWorkerRole(
  db: Client,
  target: string,
  action: Action,
  test: boolean,
) {
  if (test) assertConnectedToTestDatabase(target);
  else if (target !== "devws_dev") throw new RoleError("invalid_local_target");

  await requireSafe(
    db,
    "invalid_local_operator",
    `SELECT current_database() = $1
         AND (
           (inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet)
             AND inet_client_addr() IN ('127.0.0.1'::inet, '::1'::inet))
           OR ($2 AND inet_server_addr() << '172.16.0.0/12'::inet
                  AND inet_client_addr() << '172.16.0.0/12'::inet)
         )
       AND session_user = current_user
       AND datdba = r.oid AND r.rolsuper
       AND current_setting('server_version_num')::integer >= 170000 AS safe
     FROM pg_database d CROSS JOIN pg_roles r
     WHERE d.datname = current_database() AND r.rolname = current_user`,
    [target, test],
  );
  await checkRoutineDefinitions(db);
  if (action === "provision") {
    await requireSafe(db, "worker_already_exists", "SELECT to_regrole($1) IS NULL AS safe", [
      worker,
    ]);
    await db.query(`CREATE ROLE ${worker} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB
      NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL`);
    const database = '"' + target.replaceAll('"', '""') + '"';
    await db.query(`GRANT CONNECT ON DATABASE ${database} TO ${worker};
      GRANT USAGE ON SCHEMA public TO ${worker};
      GRANT EXECUTE ON FUNCTION ${routines.join(", ")} TO ${worker}`);
  }
  await checkWorker(db);
}

async function main([action, mode, ...extra]: string[]) {
  if (
    (action !== "provision" && action !== "check") ||
    !["--local", "--test"].includes(mode ?? "") ||
    extra.length
  ) {
    throw new RoleError("Use outbox:worker-role <provision|check> <--local|--test>.");
  }
  const test = mode === "--test";
  const { env } = process;
  const config = localWorkerTarget(
    (test ? env.TEST_DATABASE_URL : env.OUTBOX_WORKER_DATABASE_URL) ?? "",
    test,
    [env.DATABASE_URL, env.DIRECT_URL],
  );
  const db = new Client(config);
  try {
    await db.connect();
    await db.query(
      action === "check" ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    try {
      await db.query("SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '3s'");
      await applyOutboxWorkerRole(db, config.database, action, test);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
    process.stdout.write(`outbox_worker_db_role: ${action} complete\n`);
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(
      `outbox_worker_db_role: ${error instanceof RoleError ? error.message : "operation_failed"}\n`,
    );
    process.exitCode = 1;
  });
}
