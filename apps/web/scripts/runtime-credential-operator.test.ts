import assert from "node:assert/strict";
import crypto, { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "pg";
import { UTC_POSTGRES_OPTIONS, withUtcDatabaseUrl } from "../prisma/postgres-time-zone.ts";
import {
  credentialConfirmation,
  credentialNeonApi,
  credentialVercelApi,
  provisionRuntimeCredentialForTest,
  receiverCredentialConfirmation,
  receiverCredentialVercelApi,
} from "./runtime-credential-operator.ts";

const socket = process.env.DEVWS_CREDENTIAL_TEST_SOCKET ?? "";
const port = Number(process.env.DEVWS_CREDENTIAL_TEST_PORT);
const database = "devws_credential_operator_test";
const runtime = "devws_app_runtime";
const operator = "neondb_owner";
const receiver = "devws_webhook_receiver";
const receiverProjectId = "prj_SyntheticReceiver";
const receiverTeamId = "team_SyntheticReceiver";

if (
  !/^\/tmp\/devws-runtime-credential\.[A-Za-z0-9]+$/.test(socket) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
) {
  throw new Error("Create the documented disposable PostgreSQL cluster first.");
}

const operatorSecret = randomBytes(32).toString("base64url");
const directUrl = `postgresql://${operator}:${operatorSecret}@127.0.0.1:${port}/${database}`;
const token = randomBytes(32).toString("base64url");
const neonKey = randomBytes(32).toString("base64url");
const replacement = randomBytes(32).toString("base64url");
const neonProject = "synthetic-project";
const neonBranch = "br-synthetic-branch";
const neonEndpoint = "ep-synthetic";
const receiverHost = `${neonEndpoint}.c-10.eu-central-1.aws.neon.tech`;
const operationId = "1b26c9fe-bf52-4221-a21b-c5804b959423";
const teamId = "team_SyntheticOperator";
const projectId = "prj_SyntheticOperator";
const appHostname = "app.example.invalid";
const receiverHostname = "receiver.example.invalid";
const settings = {
  key: "DATABASE_URL",
  target: ["production"],
  type: "sensitive",
  visibility: "secret",
  id: "synthetic-setting",
  updatedAt: 1,
};
let admin: Client;

function settingsList(row: unknown, hiddenProductionEnvCount = 0) {
  return Response.json({ envs: [row], hiddenProductionEnvCount });
}

before(async () => {
  const maintenance = new Client({
    host: socket,
    port,
    user: "postgres",
    database: "postgres",
    options: UTC_POSTGRES_OPTIONS,
  });
  await maintenance.connect();
  try {
    // Refuse to reuse a database or roles from another run.
    await maintenance.query(
      `CREATE ROLE ${operator} LOGIN CREATEROLE PASSWORD '${operatorSecret}'`,
    );
    await maintenance.query(`CREATE ROLE ${runtime} LOGIN NOINHERIT`);
    await maintenance.query(`CREATE ROLE ${receiver} LOGIN NOINHERIT`);
    await maintenance.query("CREATE ROLE devws_webhook_owner NOLOGIN NOINHERIT");
    await maintenance.query(`CREATE DATABASE ${database} OWNER ${operator}`);
  } finally {
    await maintenance.end();
  }
  admin = new Client({
    host: socket,
    port,
    user: "postgres",
    database,
    options: UTC_POSTGRES_OPTIONS,
  });
  await admin.connect();
  await admin.query(`
    GRANT SELECT ON pg_catalog.pg_authid TO ${operator};
    GRANT SET ON PARAMETER log_statement TO ${operator};
    GRANT ${runtime}, ${receiver} TO ${operator} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
    CREATE TABLE public."GitHubPullRequestMerge" (id int);
    GRANT SELECT ON public."GitHubPullRequestMerge" TO ${runtime};
  `);
});

beforeEach(async () => {
  await admin.query(
    `ALTER ROLE ${runtime} PASSWORD NULL VALID UNTIL 'infinity'; RESET log_statement;`,
  );
});

after(() => admin?.end());

type Fake = {
  patch?: (value: string, signal: AbortSignal) => Promise<Response>;
  beforeList?: (listCount: number) => Response | undefined;
  wrongDomain?: boolean;
  setting?: unknown;
  timeout?: number;
};

function fake(options: Fake = {}) {
  let listCount = 0;
  let patchCount = 0;
  let stored: unknown = options.setting ?? settings;
  const send: typeof fetch = async (input, init) => {
    assert(input instanceof URL);
    assert.equal(input.origin, "https://api.vercel.com");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization") === `Bearer ${token}`, true);
    if (input.pathname === `/v9/projects/${projectId}`) {
      assert.equal(input.searchParams.get("slug"), "nasko5");
      return Response.json({ id: projectId, name: "devws-development", accountId: teamId });
    }
    assert.equal(input.searchParams.get("teamId"), teamId);
    if (input.pathname === `/v9/projects/${projectId}/domains/${appHostname}`) {
      return Response.json({
        projectId,
        name: appHostname,
        verified: !options.wrongDomain,
      });
    }
    if (input.pathname === `/v10/projects/${projectId}/env`) {
      assert.equal(init?.method, "GET");
      assert.equal(input.searchParams.get("decrypt"), "false");
      return options.beforeList?.(++listCount) ?? settingsList(stored);
    }
    assert.equal(input.pathname, `/v9/projects/${projectId}/env/${settings.id}`);
    assert.equal(init?.method, "PATCH");
    const payload = JSON.parse(String(init?.body)) as { value: string };
    assert.deepEqual(Object.keys(payload), ["value"]);
    patchCount++;
    if (options.patch) return options.patch(payload.value, init!.signal!);
    stored = { ...settings, updatedAt: 2 };
    return Response.json(stored);
  };
  return {
    api: credentialVercelApi(
      { projectId, teamId, token, hostname: appHostname },
      send,
      options.timeout,
    ),
    patches: () => patchCount,
  };
}

function fakeNeon(
  options: {
    endpoint?: Record<string, unknown>;
    reset?: (signal: AbortSignal) => Promise<Response>;
    operation?: Record<string, unknown>;
    timeout?: number;
    role?: typeof runtime | typeof receiver;
  } = {},
) {
  const role = options.role ?? runtime;
  let resets = 0;
  let polls = 0;
  const operation = { id: operationId, project_id: neonProject, branch_id: neonBranch };
  const send: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization") === `Bearer ${neonKey}`, true);
    assert.equal(init?.body, undefined);
    const root = `https://console.neon.tech/api/v2/projects/${neonProject}`;
    if (input === `${root}/endpoints/${neonEndpoint}`) {
      assert.equal(init?.method, "GET");
      return Response.json({
        endpoint: {
          id: neonEndpoint,
          project_id: neonProject,
          branch_id: neonBranch,
          host: `${neonEndpoint}.c-10.eu-central-1.aws.neon.tech`,
          type: "read_write",
          disabled: false,
          pooler_enabled: true,
          ...options.endpoint,
        },
      });
    }
    if (input === `${root}/operations/${operationId}`) {
      assert.equal(init?.method, "GET");
      polls++;
      return Response.json({
        operation: { ...operation, status: "finished", ...options.operation },
      });
    }
    assert.equal(input, `${root}/branches/${neonBranch}/roles/${role}/reset_password`);
    assert.equal(init?.method, "POST");
    resets++;
    // The local API double uses a distinct connection to verify commit visibility.
    assert.equal(await isPasswordless(role), false);
    if (options.reset) return options.reset(init!.signal!);
    await admin.query(`ALTER ROLE ${role} PASSWORD '${replacement}'`);
    return Response.json({
      role: { name: role, branch_id: neonBranch, password: replacement },
      operations: options.operation ? [{ ...operation, status: "running" }] : [],
    });
  };
  return {
    api: credentialNeonApi(
      neonKey,
      receiverHost,
      { projectId: neonProject, branchId: neonBranch },
      send,
      options.timeout,
      role,
    ),
    resets: () => resets,
    polls: () => polls,
  };
}

type Diagnostic = Parameters<
  NonNullable<Parameters<typeof provisionRuntimeCredentialForTest>[6]>
>[0];

function run(
  destination: ReturnType<typeof fake>,
  confirm = async () => credentialConfirmation,
  diagnostics: Diagnostic[] = [],
  neon = fakeNeon(),
) {
  return provisionRuntimeCredentialForTest(
    port,
    directUrl,
    destination.api,
    neon.api,
    confirm,
    undefined,
    (event) => diagnostics.push(event),
  );
}

async function isPasswordless(role: typeof runtime | typeof receiver = runtime) {
  const { rows } = await admin.query<{ passwordless: boolean }>(
    "SELECT rolpassword IS NULL AS passwordless FROM pg_authid WHERE rolname = $1",
    [role],
  );
  return rows[0]?.passwordless;
}

test("cancellation leaves both destinations untouched", async () => {
  const destination = fake();
  assert.equal(await run(destination, async () => ""), "cancelled");
  assert.equal(await isPasswordless(), true);
  assert.equal(destination.patches(), 0);
});

test("rejects a wrong domain, a multi-scope setting, and drift after confirmation", async () => {
  for (const [options, expected] of [
    [{ wrongDomain: true }, "vercel_preflight_failed"],
    [{ setting: { ...settings, target: ["production", "preview"] } }, "vercel_preflight_failed"],
    [
      {
        beforeList: (count: number) =>
          count === 2 ? settingsList({ ...settings, updatedAt: 2 }) : undefined,
      },
      "vercel_setting_changed",
    ],
  ] as const) {
    const destination = fake(options);
    assert.equal(await run(destination), expected);
    assert.equal(await isPasswordless(), true);
    assert.equal(destination.patches(), 0);
  }
});

test("accepts a complete metadata page and refuses hidden or later settings", async () => {
  const full = fake({
    beforeList: () =>
      Response.json({
        envs: [settings],
        pagination: { count: 1, next: null, prev: null },
      }),
  });
  assert.equal(await run(full, async () => ""), "cancelled");

  const hidden = fake({ beforeList: () => settingsList(settings, 1) });
  const paged = fake({
    beforeList: () =>
      Response.json({
        envs: [settings],
        pagination: { count: 1, next: 2, prev: null },
      }),
  });
  for (const destination of [hidden, paged]) {
    assert.equal(await run(destination), "vercel_preflight_failed");
    assert.equal(destination.patches(), 0);
  }
  assert.equal(await isPasswordless(), true);
});

test("deprecated pooler metadata does not block the fixed update after fresh authentication", async (context) => {
  const privileges = `SELECT r.*,
    has_table_privilege(r.oid, 'public."GitHubPullRequestMerge"', 'SELECT') AS read_merge_facts,
    has_schema_privilege(r.oid, 'public', 'CREATE') AS schema_create,
    ARRAY(SELECT to_jsonb(m) FROM pg_auth_members m
      WHERE m.roleid = r.oid OR m.member = r.oid ORDER BY m.oid) AS memberships
    FROM pg_roles r WHERE rolname = '${runtime}'`;
  // pg_roles masks the verifier. Compare attributes, memberships, and representative grants.
  const before = (await admin.query(privileges)).rows;
  // Record the real driver's startup packet. PgBouncer can reject arbitrary parameters.
  const protocol = Client.prototype as unknown as { getStartupConf(): Record<string, string> };
  const startup = protocol.getStartupConf;
  let freshLogins = 0;
  context.mock.method(protocol, "getStartupConf", function (this: typeof protocol) {
    const packet = startup.call(this);
    if (packet.user === runtime && packet.application_name === "devws-runtime-credential") {
      assert.equal("statement_timeout" in packet || "lock_timeout" in packet, false);
      freshLogins++;
    }
    return packet;
  });
  let authenticated = false;
  let written = false;
  const destination = fake({
    beforeList: () => (written ? settingsList({ ...settings, updatedAt: 2 }) : undefined),
    async patch(value) {
      assert.equal(freshLogins, 4);
      const url = new URL(value);
      assert.equal(url.username, runtime);
      assert.equal(url.hostname, "127.0.0.1");
      assert.equal(url.port, String(port));
      assert.equal(url.pathname, `/${database}`);
      assert.equal(url.password === replacement, true);
      assert.equal(
        [operatorSecret, token, neonKey].some((secret) => value.includes(secret)),
        false,
      );
      const client = new Client({ connectionString: withUtcDatabaseUrl(value) });
      try {
        await client.connect();
        authenticated =
          (await client.query("SELECT current_user AS role")).rows[0].role === runtime;
      } finally {
        await client.end();
      }
      written = true;
      return Response.json({ key: "DATABASE_URL", type: "sensitive", value: "" });
    },
  });
  const neon = fakeNeon({
    endpoint: { pooler_enabled: false, pooler_mode: "transaction" },
    operation: { status: "finished" },
  });
  assert.equal(await run(destination, undefined, [], neon), "both_confirmed");
  assert.equal(authenticated, true);
  assert.equal(freshLogins, 4);
  assert.equal(neon.resets(), 1);
  assert.equal(neon.polls(), 1);
  assert.equal(destination.patches(), 1);
  assert.equal(await isPasswordless(), false);
  assert.deepEqual((await admin.query(privileges)).rows, before);
  const old = new Client({ connectionString: withUtcDatabaseUrl(directUrl) });
  try {
    await old.connect();
    assert.equal((await old.query("SELECT current_user AS role")).rows[0].role, operator);
  } finally {
    await old.end();
  }
  assert.equal(await run(destination), "database_preflight_failed");
  assert.equal(destination.patches(), 1);
});

test("a PostgreSQL logging mismatch stops before confirmation or mutation", async () => {
  await admin.query(`ALTER ROLE ${operator} SET log_statement = 'all'`);
  const destination = fake();
  try {
    assert.equal(await run(destination), "database_logging_preflight_failed");
    assert.equal(await isPasswordless(), true);
    assert.equal(destination.patches(), 0);
  } finally {
    await admin.query(`ALTER ROLE ${operator} RESET log_statement`);
  }
});

test("the disposable test path refuses a Neon forwarding setting", async () => {
  for (const forwarding of ["on", "off"]) {
    await admin.query(`ALTER ROLE ${operator} SET neon.forward_ddl = '${forwarding}'`);
    const destination = fake({
      beforeList: () => assert.fail("Unexpected Vercel preflight"),
    });
    const diagnostics: Diagnostic[] = [];
    try {
      const status = await run(
        destination,
        async () => assert.fail("Unexpected confirmation"),
        diagnostics,
      );
      assert.equal(status, "database_preflight_failed");
      assert.equal(await isPasswordless(), true);
      assert.equal(destination.patches(), 0);
      assert.deepEqual(diagnostics, []);
    } finally {
      await admin.query(`ALTER ROLE ${operator} RESET neon.forward_ddl`);
    }
  }
});

for (const failure of ["permission denied", "statement timeout"] as const) {
  test(`nested ALTER ROLE ${failure} does not expose credentials`, async (context) => {
    const passwordBytes = randomBytes(32);
    const generate = randomBytes;
    context.mock.method(crypto, "randomBytes", (size: number) =>
      size === passwordBytes.length ? passwordBytes : generate(size),
    );
    syncBuiltinESMExports();
    context.after(() => {
      context.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const logPath = `${socket}/server.log`;
    const logStart = (await readFile(logPath)).length;
    const query = Client.prototype.query as (
      this: Client,
      sql: string,
      values?: unknown[],
    ) => Promise<unknown>;
    let boundTemporary: string | undefined;
    let clientError: unknown;
    let commitAttempted = false;
    context.mock.method(
      Client.prototype,
      "query",
      async function (this: Client, sql: string, values?: unknown[]) {
        if (sql === "COMMIT") commitAttempted = true;
        if (sql.startsWith("SELECT set_config('devws_credential.temporary'")) {
          boundTemporary = String(values?.[0]);
        }
        if (!sql.startsWith("DO $first_password$")) return query.call(this, sql, values);

        // Enable statement logging only after the actual operator's quiet preflight.
        await query.call(this, "SET LOCAL log_statement = 'all'");
        if (failure === "permission denied") {
          await query.call(admin, `ALTER ROLE ${runtime} SUPERUSER`);
        } else {
          await query.call(admin, "BEGIN; LOCK TABLE pg_catalog.pg_authid IN SHARE MODE");
          await query.call(
            this,
            "SET LOCAL lock_timeout = 0; SET LOCAL statement_timeout = '150ms'",
          );
        }
        try {
          return await query.call(this, sql, values);
        } catch (error) {
          clientError = error;
          await assert.rejects(query.call(this, "SELECT 1"), { code: "25P02" });
          throw error;
        } finally {
          await query.call(
            admin,
            failure === "permission denied" ? `ALTER ROLE ${runtime} NOSUPERUSER` : "ROLLBACK",
          );
        }
      },
    );

    const destination = fake();
    const diagnostics: Diagnostic[] = [];
    assert.equal(await run(destination, undefined, diagnostics), "postgres_update_not_committed");
    assert.deepEqual(diagnostics, [
      { stage: "install_temporary_password", outcome: "P0001", commitTag: "none" },
    ]);
    assert.equal(destination.patches(), 0);
    assert.equal(commitAttempted, false);
    assert.equal(await isPasswordless(), true);
    assert.equal(boundTemporary === passwordBytes.toString("base64url"), true);

    const log = (await readFile(logPath)).subarray(logStart).toString();
    assert.equal(log.includes("statement: DO $first_password$"), true);
    const clientFields = JSON.stringify(clientError, Object.getOwnPropertyNames(clientError));
    const visible = `${log}\n${clientFields}\n${JSON.stringify(diagnostics)}`;
    for (const secret of [
      passwordBytes.toString("base64url"),
      operatorSecret,
      token,
      neonKey,
      replacement,
    ]) {
      assert.equal(visible.includes(secret), false, "A diagnostic contained credential material");
    }
    assert.equal(log.includes("ERROR:  runtime password update failed"), true);
    assert.equal(
      (clientError as Error | undefined)?.message === "runtime password update failed",
      true,
    );
  });
}

const commitTestQuery = Client.prototype.query as (
  this: Client,
  sql: string | { text: string; query_timeout: number },
  values?: unknown[],
) => Promise<{ command: string }>;

test("COMMIT returning ROLLBACK stops before pooled authentication", async (context) => {
  const query = commitTestQuery;
  let command: string | undefined;
  let pooled = false;
  context.mock.method(
    Client.prototype,
    "query",
    async function (this: Client, sql: string, values?: unknown[]) {
      if (sql.includes("session_user = 'devws_app_runtime'")) pooled = true;
      if (sql !== "COMMIT") return query.call(this, sql, values);
      // Simulate arriving at COMMIT with a statement error already swallowed.
      await assert.rejects(query.call(this, "SELECT 1 / 0"), { code: "22012" });
      const result = await query.call(this, sql);
      command = result.command;
      return result;
    },
  );
  const destination = fake();
  const diagnostics: Diagnostic[] = [];
  const status = await run(destination, undefined, diagnostics);
  assert.equal(command, "ROLLBACK");
  assert.equal(pooled, false);
  assert.equal(await isPasswordless(), true);
  assert.equal(destination.patches(), 0);
  assert.equal(status, "postgres_update_not_committed");
  assert.deepEqual(diagnostics, [
    { stage: "commit", outcome: "unexpected_command", commitTag: "ROLLBACK" },
  ]);
});

test("a client timeout during COMMIT keeps Vercel untouched", async (context) => {
  await admin.query(`
    CREATE TABLE public.commit_timeout (id int);
    CREATE FUNCTION public.commit_delay() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_catalog.pg_sleep(0.6); RETURN NEW; END $$;
    CREATE CONSTRAINT TRIGGER commit_delay AFTER INSERT ON public.commit_timeout
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.commit_delay();
    GRANT INSERT ON public.commit_timeout TO neondb_owner;
  `);
  const query = commitTestQuery;
  context.mock.method(
    Client.prototype,
    "query",
    async function (this: Client, sql: string, values?: unknown[]) {
      if (sql === "COMMIT") {
        await query.call(this, "INSERT INTO public.commit_timeout VALUES (1)");
        return query.call(this, { text: sql, query_timeout: 150 });
      }
      return query.call(this, sql, values);
    },
  );
  const destination = fake();
  const diagnostics: Diagnostic[] = [];
  try {
    assert.equal(await run(destination, undefined, diagnostics), "postgres_commit_unconfirmed");
    assert.deepEqual(diagnostics, [
      { stage: "commit", outcome: "client_query_timeout", commitTag: "none" },
    ]);
    assert.equal(destination.patches(), 0);
  } finally {
    // The client can return while the server is still committing. Wait for the
    // synthetic operator connection to release its lock before resetting the role.
    await admin.query("SELECT pg_advisory_lock(126428, 601142)");
    await admin.query("SELECT pg_advisory_unlock(126428, 601142)");
  }
});

test("a lost COMMIT acknowledgment is uncertain even when the password persists", async (context) => {
  const query = commitTestQuery;
  let committed = false;
  context.mock.method(
    Client.prototype,
    "query",
    async function (this: Client, sql: string, values?: unknown[]) {
      const result = await query.call(this, sql, values);
      if (sql !== "COMMIT") return result;
      committed = result.command === "COMMIT";
      throw Object.assign(new Error(operatorSecret), { code: "ECONNRESET", detail: token });
    },
  );
  const destination = fake();
  const diagnostics: Diagnostic[] = [];
  assert.equal(await run(destination, undefined, diagnostics), "postgres_commit_unconfirmed");
  assert.equal(committed, true);
  assert.deepEqual(diagnostics, [
    { stage: "commit", outcome: "connection_closed", commitTag: "none" },
  ]);
  assert.equal(await isPasswordless(), false);
  assert.equal(destination.patches(), 0);
  assert.equal(await run(destination), "database_preflight_failed");
});

test("a failed new login after commit makes no Vercel write", async () => {
  await admin.query(`ALTER ROLE ${runtime} VALID UNTIL '2000-01-01'`);
  const destination = fake();
  assert.equal(await run(destination), "neon_reset_authentication_unconfirmed_immediate_recovery");
  assert.equal(await isPasswordless(), false);
  assert.equal(destination.patches(), 0);
});

test("Neon preflight rejects mismatched or disabled endpoints before confirmation or writes", async () => {
  for (const endpoint of [
    { id: "ep-other" },
    { project_id: "other-project" },
    { branch_id: "br-other" },
    { host: "ep-other.c-10.eu-central-1.aws.neon.tech" },
    { type: "read_only" },
    { disabled: true },
    { disabled: undefined },
  ]) {
    const destination = fake();
    const neon = fakeNeon({ endpoint });
    let confirmed = false;
    assert.equal(
      await run(
        destination,
        async () => {
          confirmed = true;
          return credentialConfirmation;
        },
        [],
        neon,
      ),
      "neon_preflight_failed",
    );
    assert.equal(confirmed, false);
    assert.equal(await isPasswordless(), true);
    assert.equal(neon.resets(), 0);
    assert.equal(destination.patches(), 0);
  }
});

test("Neon reset failure or an uncertain response needs recovery and leaves Vercel unchanged", async () => {
  for (const reset of [
    async () => new Response(replacement, { status: 403 }),
    async () =>
      new Response(neonKey, { status: 307, headers: { Location: "https://example.com" } }),
    async () =>
      Response.json({
        role: { name: "unrelated_role", branch_id: neonBranch, password: replacement },
        operations: [],
      }),
    async () => {
      // Simulate Neon accepting the change and losing the acknowledgment.
      await admin.query(`ALTER ROLE ${runtime} PASSWORD '${replacement}'`);
      throw new Error(replacement + neonKey);
    },
  ]) {
    const destination = fake();
    const neon = fakeNeon({ reset });
    const diagnostics: Diagnostic[] = [];
    assert.equal(
      await run(destination, undefined, diagnostics, neon),
      "neon_reset_unconfirmed_immediate_recovery",
    );
    assert.equal(await isPasswordless(), false);
    assert.deepEqual(diagnostics, []);
    assert.equal(neon.resets(), 1);
    assert.equal(destination.patches(), 0);
    assert.equal(await run(destination, undefined, [], neon), "database_preflight_failed");
    assert.equal(neon.resets(), 1);
    await admin.query(`ALTER ROLE ${runtime} PASSWORD NULL`);
  }
});

test("failed or mismatched Neon operations stop without sending the replacement to Vercel", async () => {
  for (const operation of [{ status: "failed" }, { id: "227ada5f-201b-4ce8-84c8-109e08db2f44" }]) {
    const destination = fake();
    const neon = fakeNeon({ operation });
    assert.equal(
      await run(destination, undefined, [], neon),
      "neon_reset_unconfirmed_immediate_recovery",
    );
    assert.equal(neon.resets(), 1);
    assert.equal(neon.polls(), 1);
    assert.equal(destination.patches(), 0);
    await admin.query(`ALTER ROLE ${runtime} PASSWORD NULL`);
  }
});

test("Neon reset deadline stops without resending the request or changing Vercel", async () => {
  const destination = fake();
  const neon = fakeNeon({
    timeout: 100,
    reset: (signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error(replacement + neonKey)), {
          once: true,
        });
      }),
  });
  assert.equal(
    await run(destination, undefined, [], neon),
    "neon_reset_unconfirmed_immediate_recovery",
  );
  assert.equal(await isPasswordless(), false);
  assert.equal(neon.resets(), 1);
  assert.equal(destination.patches(), 0);
});

test("temporary authentication must fail explicitly on both connections", async (context) => {
  const protocol = Client.prototype as unknown as {
    connect(): Promise<void>;
    getStartupConf(): Record<string, string>;
  };
  const connect = protocol.connect;
  let runtimeConnections = 0;
  let failure: "accepted" | "network" = "accepted";
  context.mock.method(protocol, "connect", async function (this: typeof protocol) {
    if (this.getStartupConf().user === runtime && ++runtimeConnections === 4) {
      if (failure === "network") throw new Error(operatorSecret);
      return;
    }
    return connect.call(this);
  });
  for (const simulated of ["accepted", "network"] as const) {
    failure = simulated;
    runtimeConnections = 0;
    const destination = fake();
    assert.equal(
      await run(destination),
      "neon_reset_authentication_unconfirmed_immediate_recovery",
    );
    assert.equal(runtimeConnections, 4);
    assert.equal(destination.patches(), 0);
    await admin.query(`ALTER ROLE ${runtime} PASSWORD NULL`);
  }
});

test("a rejected, redirected, or malformed Vercel write never reports success", async () => {
  for (const status of [403, 307, 200]) {
    const destination = fake({ patch: async (value) => new Response(value + token, { status }) });
    assert.equal(await run(destination), "vercel_update_unconfirmed");
    assert.equal(await isPasswordless(), false);
    assert.equal(destination.patches(), 1);
    // Reset only the synthetic role after this case.
    await admin.query(`ALTER ROLE ${runtime} PASSWORD NULL`);
  }
});

test("a lost response after Vercel accepts the write is ambiguous and cannot be retried", async () => {
  let received = false;
  const destination = fake({
    timeout: 100,
    patch: async (_value, signal) => {
      received = true;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error(token)), { once: true });
      });
    },
  });
  assert.equal(await run(destination), "vercel_update_unconfirmed");
  assert.equal(received, true);
  assert.equal(await isPasswordless(), false);
  assert.equal(await run(destination), "database_preflight_failed");
  assert.equal(destination.patches(), 1);
});

test("preflight rejects oversized responses and a timeout without writing either destination", async () => {
  const oversized = fake({ beforeList: () => new Response(" ".repeat(256 * 1024 + 1)) });
  assert.equal(await run(oversized), "vercel_preflight_failed");
  const preflightTimeout = credentialVercelApi(
    { projectId, teamId, token, hostname: appHostname },
    async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error(operatorSecret)), {
          once: true,
        });
      }),
    100,
  );
  assert.equal(
    await provisionRuntimeCredentialForTest(
      port,
      directUrl,
      preflightTimeout,
      fakeNeon().api,
      async () => "",
    ),
    "vercel_preflight_failed",
  );
  assert.equal(await isPasswordless(), true);
  assert.equal(oversized.patches(), 0);
});

test("an update acknowledgment without matching read-back remains unconfirmed", async () => {
  const destination = fake({
    patch: async () => Response.json({ ...settings, updatedAt: 2 }),
  });
  assert.equal(await run(destination), "vercel_update_unconfirmed");
  assert.equal(await isPasswordless(), false);
  assert.equal(destination.patches(), 1);
});

test("a cancellation after PostgreSQL commits does not send the Vercel write", async () => {
  const cancellation = new AbortController();
  const destination = fake();
  const neon = fakeNeon();
  const reset = neon.api.reset;
  neon.api.reset = () => {
    cancellation.abort();
    return reset();
  };
  assert.equal(
    await provisionRuntimeCredentialForTest(
      port,
      directUrl,
      destination.api,
      neon.api,
      async () => credentialConfirmation,
      cancellation.signal,
    ),
    "neon_reset_verified_vercel_not_sent",
  );
  assert.equal(await isPasswordless(), false);
  assert.equal(neon.resets(), 1);
  assert.equal(destination.patches(), 0);
});

test("a peer that stays open after PostgreSQL shutdown cannot hold the operation", async (context) => {
  const protocol = Client.prototype as unknown as {
    getStartupConf(): Record<string, string>;
    end(): Promise<void>;
  };
  const end = protocol.end;
  const stalled: Client["connection"]["stream"][] = [];
  context.mock.method(protocol, "end", function (this: Client & typeof protocol) {
    if (this.getStartupConf().application_name !== "devws-runtime-credential") {
      return end.call(this);
    }
    stalled.push(this.connection.stream);
    return new Promise<void>(() => {});
  });
  const destination = fake();
  assert.equal(await run(destination), "both_confirmed");
  assert.equal(stalled.length, 5);
  assert.equal(
    stalled.every((stream) => stream.destroyed),
    true,
  );
  assert.equal(destination.patches(), 1);
});

const ingestSignature =
  "devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz)";
const receiverKeys = ["GITHUB_WEBHOOK_DATABASE_HOST", "GITHUB_WEBHOOK_DATABASE_URL"];

async function withReceiverIngest(run: () => Promise<void>) {
  await admin.query(`
    CREATE SCHEMA devws_webhook AUTHORIZATION neondb_owner;
    CREATE FUNCTION ${ingestSignature} RETURNS int SECURITY DEFINER
      SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s'
      LANGUAGE sql AS 'SELECT 1';
    ALTER FUNCTION ${ingestSignature} OWNER TO devws_webhook_owner;
    REVOKE ALL ON FUNCTION ${ingestSignature} FROM PUBLIC;
    GRANT USAGE ON SCHEMA devws_webhook TO ${receiver};
  `);
  try {
    await run();
  } finally {
    await admin.query(`
      DROP SCHEMA devws_webhook CASCADE;
      ALTER ROLE ${receiver} PASSWORD NULL;
      REVOKE ALL ON public."GitHubPullRequestMerge" FROM ${receiver};
    `);
  }
}

function fakeReceiver(
  options: {
    wrongProject?: boolean;
    occupied?: boolean;
    lostResponse?: boolean;
    rejectHost?: boolean;
    onUrlWrite?: () => Promise<void>;
  } = {},
) {
  const saved: Record<string, unknown>[] = options.occupied
    ? [{ key: receiverKeys[1], type: "sensitive", target: ["preview"] }]
    : [];
  const writes: string[] = [];
  const target = {
    token,
    projectId: receiverProjectId,
    teamId: receiverTeamId,
    hostname: receiverHostname,
  };
  const api = receiverCredentialVercelApi(target, receiverHost, async (input, init) => {
    assert(input instanceof URL);
    assert.equal(input.origin, "https://api.vercel.com");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization") === `Bearer ${token}`, true);
    if (input.pathname === `/v9/projects/${receiverProjectId}`) {
      assert.equal(init?.method, "GET");
      assert.equal(input.searchParams.get("slug"), "nasko5");
      return Response.json({
        id: options.wrongProject ? projectId : receiverProjectId,
        name: "devws-webhook-development",
        accountId: receiverTeamId,
        rootDirectory: "apps/github-webhook",
        nodeVersion: "24.x",
        deployHooks: [],
      });
    }
    assert.equal(input.searchParams.get("teamId"), receiverTeamId);
    if (input.pathname.endsWith(`/domains/${receiverHostname}`)) {
      assert.equal(input.pathname, `/v9/projects/${receiverProjectId}/domains/${receiverHostname}`);
      return Response.json({
        projectId: receiverProjectId,
        name: receiverHostname,
        verified: true,
      });
    }
    assert.equal(input.pathname, `/v10/projects/${receiverProjectId}/env`);
    if (init?.method === "GET") {
      assert.equal(input.searchParams.get("decrypt"), "false");
      return Response.json({ envs: saved, hiddenProductionEnvCount: 0 });
    }
    assert.equal(init?.method, "POST");
    assert.equal(input.searchParams.has("upsert"), false);
    const { key, value, type, target } = JSON.parse(String(init.body));
    assert.equal(typeof key, "string");
    assert.equal(key === receiverKeys[writes.length], true);
    assert.deepEqual(target, ["production"]);
    assert.equal(type, "sensitive");
    writes.push(key);
    if (key === receiverKeys[0]) {
      assert.equal(value, receiverHost);
      if (options.rejectHost) return new Response(null, { status: 403 });
    } else {
      const connection = new URL(value);
      assert.equal(connection.hostname, "127.0.0.1");
      assert.equal(connection.username, receiver);
      assert.equal(decodeURIComponent(connection.password) === replacement, true);
      assert.equal(connection.pathname, `/${database}`);
      await options.onUrlWrite?.();
    }
    const row = { key, type, target, id: `test-${writes.length}`, updatedAt: writes.length };
    saved.push(row);
    if (key === receiverKeys[1] && options.lostResponse) throw new Error(value);
    return Response.json({ created: row, failed: [] }, { status: 201 });
  });
  return { api, writes };
}

function runReceiver(
  destination: ReturnType<typeof fakeReceiver>,
  neon = fakeNeon({ role: receiver }),
  confirm = async () => receiverCredentialConfirmation,
) {
  return provisionRuntimeCredentialForTest(
    port,
    directUrl,
    destination.api,
    neon.api,
    confirm,
    undefined,
    undefined,
    receiver,
  );
}

test("receiver resets only its own login, authenticates directly, and retains denied access", async () => {
  await withReceiverIngest(async () => {
    const neon = fakeNeon({ role: receiver });
    const destination = fakeReceiver({
      async onUrlWrite() {
        const client = new Client({
          host: "127.0.0.1",
          port,
          database,
          user: receiver,
          password: replacement,
          options: UTC_POSTGRES_OPTIONS,
        });
        await client.connect();
        try {
          await assert.rejects(
            client.query('SELECT 1 FROM public."GitHubPullRequestMerge" LIMIT 0'),
            { code: "42501" },
          );
          await assert.rejects(
            client.query(
              `SELECT devws_webhook.github_webhook_ingest(NULL,NULL,NULL,NULL,NULL,NULL,NULL)`,
            ),
            { code: "42501" },
          );
        } finally {
          await client.end();
        }
      },
    });
    assert.equal(await runReceiver(destination, neon), "both_confirmed");
    assert.equal(neon.resets(), 1);
    assert.equal(await isPasswordless(runtime), true);
    assert.deepEqual(destination.writes, receiverKeys);
  });
});

test("receiver refuses wrong projects, existing settings, cancellation and privilege drift before writes", async () => {
  await withReceiverIngest(async () => {
    const neon = fakeNeon({ role: receiver });
    for (const options of [{ wrongProject: true }, { occupied: true }]) {
      const destination = fakeReceiver(options);
      assert.equal(await runReceiver(destination, neon), "vercel_preflight_failed");
      assert.deepEqual(destination.writes, []);
    }
    const destination = fakeReceiver();
    assert.equal(await runReceiver(destination, neon, async () => ""), "cancelled");
    assert.equal(
      await runReceiver(destination, neon, async () => {
        await admin.query(`GRANT EXECUTE ON FUNCTION ${ingestSignature} TO ${receiver}`);
        return receiverCredentialConfirmation;
      }),
      "database_preflight_failed",
    );
    assert.equal(neon.resets(), 0);
    assert.equal(await isPasswordless(receiver), true);
    assert.deepEqual(destination.writes, []);
  });
});

test("receiver checks column grants again after reset", async () => {
  await withReceiverIngest(async () => {
    const destination = fakeReceiver();
    const neon = fakeNeon({
      role: receiver,
      async reset() {
        await admin.query(`ALTER ROLE ${receiver} PASSWORD '${replacement}';
          GRANT SELECT (id) ON public."GitHubPullRequestMerge" TO ${receiver}`);
        return Response.json({
          role: { name: receiver, branch_id: neonBranch, password: replacement },
          operations: [],
        });
      },
    });
    assert.equal(
      await runReceiver(destination, neon),
      "neon_reset_authentication_unconfirmed_immediate_recovery",
    );
    assert.deepEqual(destination.writes, []);
  });
});

test("receiver refuses to save settings if its temporary password still authenticates", async (context) => {
  const protocol = Client.prototype as unknown as {
    connect(): Promise<void>;
    getStartupConf(): Record<string, string>;
  };
  const connect = protocol.connect;
  let receiverConnections = 0;
  context.mock.method(protocol, "connect", async function (this: typeof protocol) {
    if (this.getStartupConf().user === receiver && ++receiverConnections === 2) return;
    return connect.call(this);
  });
  await withReceiverIngest(async () => {
    const destination = fakeReceiver();
    assert.equal(
      await runReceiver(destination),
      "neon_reset_authentication_unconfirmed_immediate_recovery",
    );
    assert.equal(receiverConnections, 2);
    assert.deepEqual(destination.writes, []);
  });
});

test("receiver stops at either Vercel failure and refuses a rerun with a password already set", async () => {
  for (const options of [{ rejectHost: true }, { lostResponse: true }]) {
    await withReceiverIngest(async () => {
      const neon = fakeNeon({ role: receiver });
      const destination = fakeReceiver(options);
      assert.equal(await runReceiver(destination, neon), "vercel_update_unconfirmed");
      assert.deepEqual(
        destination.writes,
        options.rejectHost ? receiverKeys.slice(0, 1) : receiverKeys,
      );
      assert.equal(await runReceiver(destination, neon), "database_preflight_failed");
      assert.equal(neon.resets(), 1);
    });
  }
});
