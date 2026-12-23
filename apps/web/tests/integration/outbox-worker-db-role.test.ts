import { Client } from "pg";
import { expect, it } from "vitest";
import { databaseIdentity } from "../../prisma/db-target-guard";
import { applyOutboxWorkerRole, localWorkerTarget } from "../../scripts/outbox-worker-db-role";
import { loopbackTestUrl } from "../setup/integration";

const worker = "devws_outbox_worker";

it("rejects remote targets and target overrides before opening a connection", () => {
  for (const url of [
    "postgresql://operator@remote.example/devws_dev",
    "postgresql://operator@localhost/devws_dev",
    "postgresql://operator@127.0.0.1/devws_dev?options=endpoint%3Dremote",
    "postgresql://operator@127.0.0.1/production",
  ]) {
    expect(() => localWorkerTarget(url, false, [])).toThrow("invalid_local_target");
  }
  expect(() => localWorkerTarget("postgresql://operator@127.0.0.1/devws_dev", true, [])).toThrow(
    "invalid_local_target",
  );
});

it("limits the passwordless worker to the outbox calls and flow and pause cleanup and detects privilege drift", async () => {
  const url = process.env.TEST_DATABASE_URL!;
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseIdentity(url).host))
    throw new Error("Worker role tests require an isolated loopback PostgreSQL cluster.");
  const probe = new Client({ connectionString: url });
  await probe.connect();
  let config;
  try {
    config = localWorkerTarget(loopbackTestUrl(probe), true, []);
  } finally {
    await probe.end();
  }
  const db = new Client(config);
  const check = () => applyOutboxWorkerRole(db, config.database, "check", true);
  await db.connect();
  try {
    await db.query(
      "BEGIN; SET LOCAL search_path = pg_catalog, pg_temp; SET LOCAL lock_timeout = '3s'",
    );
    await db.query("SAVEPOINT initial_acl");
    await expect(applyOutboxWorkerRole(db, config.database, "provision", true)).rejects.toThrow(
      "unexpected_database_privileges",
    );
    await db.query("ROLLBACK TO SAVEPOINT initial_acl");
    expect(
      (await db.query("SELECT to_regrole($1) IS NULL AS absent", [worker])).rows[0]?.absent,
    ).toBe(true);
    // Prepare PUBLIC privileges inside the test transaction. The final rollback restores them.
    await db.query(`DO $$
      DECLARE entry record;
      BEGIN
        FOR entry IN SELECT datname FROM pg_database WHERE datname <> current_database() LOOP
          EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', entry.datname);
        END LOOP;
        EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
        FOR entry IN SELECT t.oid::regtype AS name FROM pg_type t
          WHERE t.typnamespace = 'public'::regnamespace AND t.typtype = 'e'
        LOOP
          EXECUTE format('REVOKE USAGE ON TYPE %s FROM PUBLIC', entry.name);
        END LOOP;
      END $$;
      REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM PUBLIC;
      REVOKE USAGE ON SCHEMA information_schema FROM PUBLIC`);
    await applyOutboxWorkerRole(db, config.database, "provision", true);
    await check();
    await expect(applyOutboxWorkerRole(db, config.database, "provision", true)).rejects.toThrow(
      "worker_already_exists",
    );

    const { rows } = await db.query<{ name: string }>("SELECT quote_ident(current_user) AS name");
    await db.query(`DELETE FROM public."GitHubPause";
      INSERT INTO public."GitHubPause" (key, deadline, count)
      SELECT i::text, statement_timestamp() - interval '2 hours', 1 FROM generate_series(1,101) i;
      INSERT INTO public."GitHubPause" VALUES ('1|2', statement_timestamp() - interval '59 minutes', 1)`);
    await db.query(`SET LOCAL SESSION AUTHORIZATION ${worker}`);
    const id = "00000000-0000-0000-0000-000000000000";
    await db.query(`SELECT * FROM public.merge_outbox_claim()`);
    expect(
      (await db.query("SELECT public.merge_outbox_process($1, $1) AS processed", [id])).rows[0]
        ?.processed,
    ).toBe(false);
    expect(
      (await db.query("SELECT public.merge_outbox_retry($1, $1) AS retried", [id])).rows[0]
        ?.retried,
    ).toBe(false);
    await db.query("SELECT public.merge_outbox_unhealthy(ARRAY[]::uuid[])");

    await db.query("SELECT public.purge_github_connection_flows()");
    for (const denied of [
      'SELECT key FROM public."GitHubPause"',
      'DELETE FROM public."GitHubPause"',
      'SELECT result FROM public."GitHubConnectionFlow"',
      'DELETE FROM public."GitHubConnectionFlow"',
      'SELECT "id" FROM public."OutboxEvent"',
      'UPDATE public."OutboxEvent" SET "attempts" = 0',
      'SELECT 1 FROM public."GitHubPullRequestMerge"',
      'SELECT 1 FROM public."GitHubAttachment"',
      'INSERT INTO public."GitHubAttachment" DEFAULT VALUES',
      'SELECT 1 FROM public."ExternalReport"',
      'INSERT INTO public."ExternalReport" DEFAULT VALUES',
      'SELECT 1 FROM public."ReportNotification"',
      'INSERT INTO public."ReportNotification" DEFAULT VALUES',
      "SELECT public.report_outbox_enqueue()",
      `SELECT public.merge_outbox_requeue('${id}', 'test')`,
      `SET ROLE ${rows[0]!.name}`,
      "CREATE TEMPORARY TABLE worker_temp(id integer)",
    ]) {
      await db.query("SAVEPOINT denied");
      await expect(db.query(denied)).rejects.toMatchObject({ code: "42501" });
      await db.query("ROLLBACK TO SAVEPOINT denied; RELEASE SAVEPOINT denied");
    }
    await db.query("RESET SESSION AUTHORIZATION");
    const pauses = async () => (await db.query('SELECT key FROM public."GitHubPause"')).rows;
    expect(await pauses()).toHaveLength(2);
    await db.query("SELECT public.purge_github_connection_flows()");
    expect(await pauses()).toEqual([{ key: "1|2" }]);
    await db.query(
      "CREATE SCHEMA worker_extra; CREATE FUNCTION worker_extra.extra() RETURNS int LANGUAGE sql AS 'SELECT 1'; REVOKE EXECUTE ON FUNCTION worker_extra.extra() FROM PUBLIC",
    );
    const database = '"' + config.database.replaceAll('"', '""') + '"';
    for (const [extra, expected] of [
      [`GRANT pg_read_all_data TO ${worker} WITH INHERIT FALSE, SET TRUE`, "unsafe_worker_role"],
      [
        `GRANT SELECT ("id") ON public."OutboxEvent" TO ${worker}`,
        "unexpected_relation_privileges",
      ],
      ['GRANT SELECT ON public."OutboxEvent" TO PUBLIC', "unexpected_relation_privileges"],
      ['GRANT SELECT (ctid) ON public."OutboxEvent" TO PUBLIC', "unexpected_relation_privileges"],
      [
        "GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_file(text) TO PUBLIC",
        "unexpected_system_privileges",
      ],
      [
        "GRANT SELECT (rolpassword) ON pg_catalog.pg_authid TO PUBLIC",
        "unexpected_system_privileges",
      ],
      [`GRANT TEMPORARY ON DATABASE ${database} TO PUBLIC`, "unexpected_database_privileges"],
      ["GRANT CONNECT ON DATABASE postgres TO PUBLIC", "unexpected_database_privileges"],
      [`GRANT CREATE ON SCHEMA public TO ${worker}`, "unexpected_schema_privileges"],
      [`GRANT USAGE ON SCHEMA worker_extra TO PUBLIC`, "unexpected_schema_privileges"],
      [`GRANT EXECUTE ON FUNCTION worker_extra.extra() TO PUBLIC`, "unexpected_routine_privileges"],
      [
        `GRANT EXECUTE ON FUNCTION public.merge_outbox_claim() TO ${worker} WITH GRANT OPTION`,
        "unsafe_outbox_routines",
      ],
      [
        "GRANT EXECUTE ON FUNCTION public.merge_outbox_requeue(uuid,text) TO PUBLIC",
        "unsafe_outbox_routines",
      ],
      [
        `GRANT EXECUTE ON FUNCTION public.report_outbox_enqueue() TO ${worker}`,
        "unsafe_outbox_routines",
      ],
      [
        `REVOKE EXECUTE ON FUNCTION public.merge_outbox_retry(uuid,uuid) FROM ${worker}`,
        "unexpected_routine_privileges",
      ],
    ]) {
      await db.query("SAVEPOINT drift");
      await db.query(extra!);
      await expect(check()).rejects.toThrow(expected!);
      await db.query("ROLLBACK TO SAVEPOINT drift; RELEASE SAVEPOINT drift");
    }
    await check();
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
});
