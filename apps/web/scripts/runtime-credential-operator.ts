import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Client, DatabaseError } from "pg";

const runtime = "devws_app_runtime";
const operator = "neondb_owner";
const projectName = "devws-development";
const teamSlug = "nasko5";
const domain = "project-hxr8y.vercel.app";
const neonProject = "mute-firefly-76322409";
const neonBranch = "br-solitary-credit-bhzv9v4p";
const neonEndpoint = "ep-holy-grass-bhq8xvrq";
const directHost = `${neonEndpoint}.c-10.eu-central-1.aws.neon.tech`;
const developmentTeamId = "team_5wbl3L8VpvgQMWGvKs3MLN33";
const developmentProjectId = "prj_AJUBIwf8LZd5XLwUHhiX4gTAbj9F";
export const credentialConfirmation = "accept temporary password exposure on devws_dev";

type Targets = {
  directHost: string;
  pooledHost: string;
  port: number;
  database: string;
  tls: boolean;
};

function developmentTargets(host: string, teamId: string, projectId: string): Targets {
  if (host !== directHost || teamId !== developmentTeamId || projectId !== developmentProjectId) {
    throw new Error("invalid_target");
  }
  return {
    directHost: host,
    pooledHost: host.replace(".", "-pooler."),
    port: 5432,
    database: "devws_dev",
    tls: true,
  };
}

function operatorPassword(raw: string, target: Targets) {
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== target.directHost ||
    (url.port || "5432") !== String(target.port) ||
    url.username !== operator ||
    url.pathname !== `/${target.database}` ||
    url.hash ||
    [...url.searchParams].some(([name, value]) => name !== "sslmode" || value !== "verify-full") ||
    [...url.searchParams].length > 1
  ) {
    throw new Error("invalid_target");
  }
  const password = decodeURIComponent(url.password);
  if (!password || /^endpoint=/i.test(password)) throw new Error("invalid_target");
  return password;
}

function connection(target: Targets, host: string, user: string, password: string) {
  const client = new Client({
    host,
    port: target.port,
    user,
    password,
    database: target.database,
    ssl: target.tls ? { rejectUnauthorized: true } : false,
    connectionTimeoutMillis: 5_000,
    query_timeout: 7_000,
    // The pooler does not promise to accept arbitrary startup parameters.
    ...(user === operator ? { statement_timeout: 5_000, lock_timeout: 3_000 } : {}),
    application_name: "devws-runtime-credential",
  });
  // An idle connection error must not print a driver exception.
  client.on("error", () => {});
  return client;
}

async function closeDatabase(db: Client) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      db.end(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          // Use the driver's current stream. It is the TLS stream after negotiation.
          db.connection.stream.destroy();
          resolve();
        }, 1_000);
      }),
    ]);
  } catch {
    db.connection.stream.destroy();
  } finally {
    clearTimeout(timer);
  }
}

async function assertDatabase(db: Client, target: Targets) {
  const { rows } = await db.query<{ safe: boolean }>(
    `SELECT current_database() = $1 AND session_user = $2 AND current_user = $2
      AND pg_get_userbyid(d.datdba) = $2
      AND EXISTS (
        SELECT FROM pg_authid r WHERE r.rolname = '${runtime}' AND r.rolcanlogin
          AND r.rolpassword IS NULL AND NOT r.rolinherit AND NOT (
            r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
          ) AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
          AND (SELECT rolcreaterole FROM pg_roles WHERE rolname = $2)
          AND EXISTS (
            SELECT FROM pg_auth_members m
            WHERE m.roleid = r.oid AND m.member = (SELECT oid FROM pg_roles WHERE rolname = $2)
              AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option
          )
      )
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE usename = '${runtime}')
      AND to_regnamespace('devws_webhook') IS NULL
      AND to_regclass('public."GitHubPullRequestMerge"') IS NOT NULL
      AS safe FROM pg_database d WHERE d.datname = current_database()`,
    [target.database, operator],
  );
  if (rows[0]?.safe !== true) throw new Error("database_preflight_failed");
}

// Avoid avoidable PostgreSQL logging. This check cannot exclude provider telemetry.
async function assertQuietDatabase(db: Client) {
  const { rows } = await db.query<{ safe: boolean }>(`
    SELECT current_setting('log_statement') = 'none'
      AND current_setting('log_duration') = 'off'
      AND current_setting('debug_print_parse') = 'off'
      AND current_setting('debug_print_rewritten') = 'off'
      AND current_setting('debug_print_plan') = 'off'
      AND current_setting('log_min_messages') IN ('notice', 'warning', 'error', 'log', 'fatal', 'panic')
      AND current_setting('log_min_duration_statement') = '-1'
      AND current_setting('log_min_duration_sample') = '-1'
      AND current_setting('log_transaction_sample_rate')::numeric = 0
      AND current_setting('log_parameter_max_length_on_error') = '0'
      AND coalesce(current_setting('pgaudit.log', true), 'none') = 'none'
      AND coalesce(current_setting('auto_explain.log_min_duration', true), '-1') = '-1'
      AND coalesce(current_setting('pg_stat_statements.track', true), 'top') <> 'all'
      AS safe
  `);
  if (rows[0]?.safe !== true) throw new Error("database_logging_preflight_failed");
}

async function installTemporaryPassword(db: Client, password: string) {
  // Neon requires plaintext for the first password. Bind it outside the utility
  // statement and exclude the nested statement from ordinary error context.
  await db.query("SELECT set_config('devws_credential.temporary', $1, true) IS NOT NULL", [
    password,
  ]);
  await db.query(`DO $first_password$
    BEGIN
      EXECUTE format('ALTER ROLE ${runtime} PASSWORD %L', current_setting('devws_credential.temporary'));
    EXCEPTION WHEN query_canceled OR OTHERS THEN
      RAISE EXCEPTION 'runtime password update failed';
    END $first_password$`);
  await db.query("SET LOCAL devws_credential.temporary = ''");
}

async function confirmLogin(target: Targets, host: string, password: string) {
  const db = connection(target, host, runtime, password);
  try {
    await db.connect();
    const { rows } = await db.query<{ safe: boolean }>(
      `SELECT pg_catalog.current_database() = $1 AND session_user = '${runtime}'
        AND current_user = session_user AND NOT pg_catalog.has_schema_privilege('public', 'CREATE')
        AS safe`,
      [target.database],
    );
    if (rows[0]?.safe !== true) throw new Error("invalid_runtime");
    await db.query('SELECT 1 FROM public."GitHubPullRequestMerge" LIMIT 0');
  } finally {
    await closeDatabase(db);
  }
}

async function confirmPasswordRejected(target: Targets, host: string, password: string) {
  const db = connection(target, host, runtime, password);
  try {
    await db.connect();
  } catch (error) {
    if (error instanceof DatabaseError && error.code === "28P01") return;
    throw error;
  } finally {
    await closeDatabase(db);
  }
  throw new Error("temporary_password_still_accepted");
}

type Setting = { id: string; updatedAt: number };

function sensitiveProduction(
  value: unknown,
  allowOmittedTarget = false,
): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return;
  const row = value as Record<string, unknown>;
  const target = row.target;
  const productionOnly =
    (allowOmittedTarget && target === undefined) ||
    target === "production" ||
    (Array.isArray(target) && target.length === 1 && target[0] === "production");
  if (
    row.key !== "DATABASE_URL" ||
    row.type !== "sensitive" ||
    (row.visibility !== undefined && row.visibility !== "secret") ||
    !productionOnly ||
    row.gitBranch ||
    row.configurationId ||
    row.system ||
    row.decrypted === true ||
    (row.customEnvironmentIds !== undefined &&
      (!Array.isArray(row.customEnvironmentIds) || row.customEnvironmentIds.length))
  ) {
    return;
  }
  return row;
}

function metadata(value: unknown): Setting | undefined {
  const row = sensitiveProduction(value);
  if (!row || typeof row.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(row.id)) return;
  const timestamp = row.updatedAt ?? row.createdAt;
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp < 1) return;
  return { id: row.id, updatedAt: timestamp };
}

function completeSettings(response: unknown): unknown[] {
  if (
    typeof response !== "object" ||
    response === null ||
    !("envs" in response) ||
    !Array.isArray(response.envs) ||
    (!("pagination" in response) && !("hiddenProductionEnvCount" in response)) ||
    ("hiddenProductionEnvCount" in response && response.hiddenProductionEnvCount !== 0)
  ) {
    throw new Error("invalid_vercel_setting");
  }
  if ("pagination" in response) {
    const page = response.pagination as Record<string, unknown> | null;
    if (page?.count !== response.envs.length || page.next !== null || page.prev !== null) {
      throw new Error("invalid_vercel_setting");
    }
  }
  return response.envs;
}

async function json(response: Response) {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error("provider_request_failed");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let contents = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(contents + decoder.decode()) as unknown;
      size += value.byteLength;
      if (size > 256 * 1024) throw new Error("provider_response_too_large");
      contents += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid_neon_response");
  return value as Record<string, unknown>;
}

export function credentialNeonApi(token: string, send: typeof fetch = fetch, timeout = 8_000) {
  if (!/^[A-Za-z0-9._-]{20,512}$/.test(token)) throw new Error("invalid_neon_key");
  const projectPath = `https://console.neon.tech/api/v2/projects/${neonProject}`;

  async function request(path: string, method: "GET" | "POST", deadline: AbortSignal) {
    return object(
      await json(
        await send(projectPath + path, {
          method,
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.any([deadline, AbortSignal.timeout(timeout)]),
        }),
      ),
    );
  }

  function operation(value: unknown) {
    const row = object(value);
    if (
      typeof row.id !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.id) ||
      row.project_id !== neonProject ||
      (row.branch_id !== undefined && row.branch_id !== neonBranch) ||
      (row.endpoint_id !== undefined && row.endpoint_id !== neonEndpoint)
    ) {
      throw new Error("invalid_neon_operation");
    }
    return { id: row.id, status: row.status };
  }

  return {
    async preflight() {
      const { endpoint } = await request(
        `/endpoints/${neonEndpoint}`,
        "GET",
        AbortSignal.timeout(timeout),
      );
      const row = object(endpoint);
      // Neon deprecated pooler_enabled. The fresh pooled login checks availability.
      if (
        row.id !== neonEndpoint ||
        row.project_id !== neonProject ||
        row.branch_id !== neonBranch ||
        row.host !== directHost ||
        row.type !== "read_write" ||
        row.disabled !== false
      ) {
        throw new Error("invalid_neon_endpoint");
      }
    },
    async reset() {
      // One POST. Timeout or an invalid acknowledgment requires operator recovery.
      const deadline = AbortSignal.timeout(60_000);
      const { role, operations } = await request(
        `/branches/${neonBranch}/roles/${runtime}/reset_password`,
        "POST",
        deadline,
      );
      const row = object(role);
      const password = row.password;
      if (
        row.name !== runtime ||
        row.branch_id !== neonBranch ||
        typeof password !== "string" ||
        !/^[!-~]{12,256}$/.test(password) ||
        !Array.isArray(operations) ||
        operations.length > 20
      ) {
        throw new Error("invalid_neon_reset");
      }
      for (const entry of operations) {
        let current = operation(entry);
        const { id } = current;
        while (current.status === "scheduling" || current.status === "running") {
          await delay(500, undefined, { signal: deadline });
          current = operation((await request(`/operations/${id}`, "GET", deadline)).operation);
          if (current.id !== id) throw new Error("invalid_neon_operation");
        }
        if (current.status !== "finished") throw new Error("unconfirmed_neon_operation");
      }
      return password;
    },
  };
}

type VercelInput = { projectId: string; teamId: string; token: string };

export function credentialVercelApi(
  { projectId, teamId, token }: VercelInput,
  send: typeof fetch = fetch,
  timeout = 8_000,
) {
  if (
    !/^prj_[A-Za-z0-9]+$/.test(projectId) ||
    !/^team_[A-Za-z0-9]+$/.test(teamId) ||
    !/^[A-Za-z0-9._-]{20,512}$/.test(token)
  ) {
    throw new Error("invalid_vercel_target");
  }

  async function request(path: string, parameters: Record<string, string>, value?: string) {
    const url = new URL(path, "https://api.vercel.com");
    url.search = new URLSearchParams(
      parameters.slug ? parameters : { teamId, ...parameters },
    ).toString();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (value !== undefined) headers["Content-Type"] = "application/json";
    return json(
      await send(url, {
        method: value === undefined ? "GET" : "PATCH",
        headers,
        body: value === undefined ? undefined : JSON.stringify({ value }),
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      }),
    );
  }

  async function setting() {
    const response = await request(`/v10/projects/${projectId}/env`, { decrypt: "false" });
    const rows = completeSettings(response).filter(
      (row: unknown) =>
        typeof row === "object" && row !== null && "key" in row && row.key === "DATABASE_URL",
    );
    // Refuse ambiguous projects or a setting that also applies to other targets.
    const result = rows.length === 1 ? metadata(rows[0]) : undefined;
    if (!result) throw new Error("invalid_vercel_setting");
    return result;
  }

  return {
    async preflight() {
      const project = (await request(`/v9/projects/${projectId}`, { slug: teamSlug })) as Record<
        string,
        unknown
      >;
      if (
        project?.id !== projectId ||
        project.name !== projectName ||
        project.accountId !== teamId
      ) {
        throw new Error("invalid_vercel_project");
      }
      const alias = (await request(`/v9/projects/${projectId}/domains/${domain}`, {})) as Record<
        string,
        unknown
      >;
      if (
        alias?.projectId !== projectId ||
        alias.name !== domain ||
        alias.verified !== true ||
        alias.redirect ||
        alias.gitBranch ||
        alias.customEnvironmentId
      ) {
        throw new Error("invalid_vercel_domain");
      }
      return setting();
    },
    setting,
    async replace(previous: Setting, url: string) {
      const acknowledgment = sensitiveProduction(
        await request(`/v9/projects/${projectId}/env/${previous.id}`, {}, url),
        true,
      );
      if (
        !acknowledgment ||
        (acknowledgment.id !== undefined && acknowledgment.id !== previous.id)
      ) {
        throw new Error("unconfirmed_vercel_update");
      }
      const confirmed = await setting();
      if (
        confirmed.id !== previous.id ||
        confirmed.updatedAt <= previous.updatedAt ||
        (acknowledgment.updatedAt !== undefined && acknowledgment.updatedAt !== confirmed.updatedAt)
      ) {
        throw new Error("unconfirmed_vercel_update");
      }
    },
  };
}

type VercelApi = ReturnType<typeof credentialVercelApi>;
type NeonApi = ReturnType<typeof credentialNeonApi>;
type Status =
  | "database_preflight_failed"
  | "database_logging_preflight_failed"
  | "neon_preflight_failed"
  | "vercel_preflight_failed"
  | "vercel_setting_changed"
  | "cancelled"
  | "postgres_update_not_committed"
  | "postgres_commit_unconfirmed"
  | "neon_reset_unconfirmed_immediate_recovery"
  | "neon_reset_authentication_unconfirmed_immediate_recovery"
  | "neon_reset_verified_vercel_not_sent"
  | "vercel_update_unconfirmed"
  | "both_confirmed";

type DatabaseStage = "install_temporary_password" | "commit";
type CommitTag = "ROLLBACK" | "unexpected" | "none";
type DatabaseDiagnostic = (event: {
  stage: DatabaseStage;
  outcome: ReturnType<typeof databaseFailure> | "unexpected_command";
  commitTag: CommitTag;
}) => void;

function databaseFailure(error: unknown) {
  if (error instanceof DatabaseError) {
    switch (error.code) {
      case "08003":
      case "08006":
      case "25P02":
      case "40001":
      case "40P01":
      case "55P03":
      case "57014":
      case "57P01":
      case "P0001":
        return error.code;
    }
  } else if (error instanceof Error) {
    if (error.message === "Query read timeout") return "client_query_timeout";
    if (
      error.message === "Connection terminated unexpectedly" ||
      error.message === "Connection terminated" ||
      ("code" in error && (error.code === "ECONNRESET" || error.code === "EPIPE"))
    ) {
      return "connection_closed";
    }
  }
  return "unknown";
}

async function provision(
  target: Targets,
  directUrl: string,
  vercel: VercelApi,
  neon: NeonApi,
  confirm: () => Promise<string>,
  signal?: AbortSignal,
  diagnose?: DatabaseDiagnostic,
): Promise<Status> {
  let db: Client | undefined;
  let status: Status = "database_preflight_failed";
  let stage: DatabaseStage | undefined;
  try {
    db = connection(target, target.directHost, operator, operatorPassword(directUrl, target));
    await db.connect();
    const { rows } = await db.query<{ forwarding: string | null }>(
      "SELECT pg_catalog.current_setting('neon.forward_ddl', true) AS forwarding",
    );
    if (rows[0]?.forwarding !== (target.tls ? "on" : null)) return status;
    await db.query("SET search_path = pg_catalog, pg_temp");
    const guard = await db.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(126428, 601142) AS locked",
    );
    if (guard.rows[0]?.locked !== true) return status;
    await assertDatabase(db, target);
    status = "database_logging_preflight_failed";
    await assertQuietDatabase(db);
    status = "neon_preflight_failed";
    await neon.preflight();
    status = "vercel_preflight_failed";
    const previous = await vercel.preflight();
    status = "cancelled";
    if ((await confirm()) !== credentialConfirmation || signal?.aborted) return status;

    status = "vercel_preflight_failed";
    const current = await vercel.preflight();
    if (current.id !== previous.id || current.updatedAt !== previous.updatedAt)
      return "vercel_setting_changed";
    status = "database_preflight_failed";
    await db.query("BEGIN; SET LOCAL search_path = pg_catalog, pg_temp");
    await assertDatabase(db, target);
    status = "database_logging_preflight_failed";
    await assertQuietDatabase(db);

    if (signal?.aborted) return "cancelled";
    status = "postgres_update_not_committed";
    const temporary = randomBytes(32).toString("base64url");
    stage = "install_temporary_password";
    await installTemporaryPassword(db, temporary);
    if (signal?.aborted) return status;
    stage = "commit";
    status = "postgres_commit_unconfirmed";
    const result = await db.query("COMMIT");
    if (result.command !== "COMMIT") {
      const commitTag = result.command === "ROLLBACK" ? "ROLLBACK" : "unexpected";
      diagnose?.({ stage, outcome: "unexpected_command", commitTag });
      return commitTag === "ROLLBACK" ? "postgres_update_not_committed" : status;
    }
    stage = undefined;
    // Reset even if cancellation arrives after commit. The temporary password may
    // be usable and visible in provider telemetry. Cancellation still blocks Vercel.
    status = "neon_reset_unconfirmed_immediate_recovery";
    const replacement = await neon.reset();
    status = "neon_reset_authentication_unconfirmed_immediate_recovery";
    if (replacement === temporary) return status;
    for (const host of [target.directHost, target.pooledHost]) {
      await confirmLogin(target, host, replacement);
      await confirmPasswordRejected(target, host, temporary);
    }

    status = "neon_reset_verified_vercel_not_sent";
    if (signal?.aborted) return status;
    const latest = await vercel.setting();
    if (latest.id !== previous.id || latest.updatedAt !== previous.updatedAt || signal?.aborted)
      return status;

    const url = new URL(`postgresql://${target.pooledHost}:${target.port}/${target.database}`);
    url.username = runtime;
    url.password = encodeURIComponent(replacement);
    if (target.tls) url.searchParams.set("sslmode", "verify-full");
    status = "vercel_update_unconfirmed";
    await vercel.replace(previous, url.toString());
    return "both_confirmed";
  } catch (error) {
    if (stage) diagnose?.({ stage, outcome: databaseFailure(error), commitTag: "none" });
    // Provider responses, raw SQL errors, and input values cannot escape this boundary.
    return status;
  } finally {
    if (db) await closeDatabase(db);
  }
}

// Test-only entry point: use one named disposable database on literal loopback.
// The executable has no switch for changing the production API or its database mode.
export function provisionRuntimeCredentialForTest(
  port: number,
  directUrl: string,
  vercel: VercelApi,
  neon: NeonApi,
  confirm: () => Promise<string>,
  signal?: AbortSignal,
  diagnose?: DatabaseDiagnostic,
) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("invalid_test_port");
  return provision(
    {
      directHost: "127.0.0.1",
      pooledHost: "127.0.0.1",
      port,
      database: "devws_credential_operator_test",
      tls: false,
    },
    directUrl,
    vercel,
    neon,
    confirm,
    signal,
    diagnose,
  );
}

async function main() {
  const [host, teamId, projectId, ...extra] = process.argv.slice(2);
  if (
    !host ||
    !teamId ||
    !projectId ||
    extra.length ||
    process.execArgv.join(" ") !== "--disable-sigusr1" ||
    [
      "NODE_OPTIONS",
      "NODE_DEBUG",
      "NODE_DEBUG_NATIVE",
      "NODE_V8_COVERAGE",
      "NODE_TLS_REJECT_UNAUTHORIZED",
      "NODE_USE_ENV_PROXY",
      "SSLKEYLOGFILE",
      "DEBUG",
    ].some((name) => process.env[name] !== undefined) ||
    Object.keys(process.env).some((name) => name.startsWith("PG")) ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    throw new Error("unsafe_invocation");
  }
  const target = developmentTargets(host, teamId, projectId);
  const muted = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  });
  const cancelled = new AbortController();
  reader.on("SIGINT", () => cancelled.abort());
  async function ask(prompt: string) {
    process.stderr.write(prompt + "\n");
    return reader.question("", {
      signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000)]),
    });
  }

  try {
    const directUrl = await ask("Enter the approved direct database URL in this hidden prompt.");
    const neonToken = await ask("Enter the project-scoped Neon API key in this hidden prompt.");
    const token = await ask("Enter the authorized Vercel API token in this hidden prompt.");
    const status = await provision(
      target,
      directUrl,
      credentialVercelApi({ teamId, projectId, token }),
      credentialNeonApi(neonToken),
      () =>
        ask(
          "The temporary password can appear in Neon telemetry and remain usable if reset fails. " +
            "The reset can drop existing development connections. Hold deployments and credential or setting edits. To continue, type: " +
            credentialConfirmation,
        ),
      cancelled.signal,
      ({ stage, outcome, commitTag }) =>
        process.stderr.write(
          `runtime_credential_database: stage=${stage} outcome=${outcome} commit_tag=${commitTag}\n`,
        ),
    );
    process.stderr.write(`runtime_credential: ${status}\n`);
    process.exitCode = status === "both_confirmed" ? 0 : 1;
  } finally {
    reader.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("runtime_credential: operator_stopped_check_state\n");
    process.exitCode = 1;
  });
}
