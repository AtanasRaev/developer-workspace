import { setTimeout as delay } from "node:timers/promises";
import { Client, type ClientConfig } from "pg";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseIdentity,
} from "../prisma/db-target-guard.ts";
import {
  processMergeOutboxBatch,
  requeueMergeOutboxEvent,
} from "../src/modules/github-repositories/merge-outbox.ts";
import { UTC_POSTGRES_OPTIONS } from "../prisma/postgres-time-zone.ts";

async function readReason() {
  let reason = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    reason += chunk;
    if (reason.length > 2002) throw new Error("invalid_reason");
  }
  reason = reason.trim();
  if ([...reason].length < 1 || [...reason].length > 500 || /[\p{Cc}]/u.test(reason)) {
    throw new Error("invalid_reason");
  }
  return reason;
}

function localDatabaseUrl(env: NodeJS.ProcessEnv) {
  const url = assertTestDatabaseUrl(env.TEST_DATABASE_URL, [env.DATABASE_URL, env.DIRECT_URL]);
  const { host } = databaseIdentity(url);
  const query = [...new URL(url).searchParams];
  if (
    !["127.0.0.1", "::1"].includes(host) ||
    query.some(([name, value]) => name !== "sslmode" || value !== "disable") ||
    query.length > 1
  ) {
    throw new Error("invalid_local_database");
  }
  return url;
}

const workerUser = "devws_outbox_worker";
const workerDatabase = "devws_dev";
const workerConnectAttempts = 3;
const workerConnectTimeoutMs = 10_000;
const workerRetryDelayMs = 1_000;

function workerConnection(connectionString: string) {
  const { database, port, user } = databaseIdentity(connectionString);
  const url = new URL(connectionString);
  if (
    database !== workerDatabase ||
    user !== workerUser ||
    !url.password ||
    url.hash ||
    (url.search !== "" && url.search !== "?sslmode=verify-full")
  ) {
    throw new Error("invalid_worker_database");
  }
  return {
    host: url.hostname.replace(/^\[(.+)\]$/, "$1"),
    port: Number(port),
    database,
    user,
    password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true },
  };
}

function isAuthenticationFailure(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^28[A-Z0-9]{3}$/.test(error.code)
  );
}

async function connectWorker(config: ClientConfig) {
  for (let attempt = 1; ; attempt++) {
    const db = new Client({ ...config, connectionTimeoutMillis: workerConnectTimeoutMs });
    // pg emits client errors for socket failures after startup, even during a query.
    db.on("error", () => db.connection.stream.destroy());
    try {
      await db.connect();
      return db;
    } catch (error) {
      process.stderr.write("Merge outbox worker connection attempt failed.\n");
      // pg clears its connect timer on startup errors. The peer can keep its socket open.
      db.connection.stream.destroy();
      await db.end();
      if (attempt === workerConnectAttempts || isAuthenticationFailure(error)) throw error;
      await delay(attempt * workerRetryDelayMs);
    }
  }
}

const workerUrl = process.env.DEVWS_OUTBOX_WORKER_DATABASE_URL;

async function main(args: string[]) {
  const requeue =
    args.length === 2 &&
    args[0] === "--requeue" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args[1]!);
  if (args.length && !requeue) {
    process.stderr.write(
      "Use outbox:merge or outbox:merge --requeue EVENT_ID with a reason on stdin.\n",
    );
    return 1;
  }
  if (requeue && workerUrl !== undefined) {
    process.stderr.write("Use the local test database to requeue an event.\n");
    return 1;
  }

  const connection =
    workerUrl === undefined
      ? { connectionString: localDatabaseUrl(process.env) }
      : workerConnection(workerUrl);
  const reason = requeue ? await readReason() : null;
  const config = {
    ...connection,
    connectionTimeoutMillis: 2500,
    statement_timeout: 5000,
    options: `-c search_path=pg_catalog ${UTC_POSTGRES_OPTIONS}`,
  };
  const db = workerUrl === undefined ? new Client(config) : await connectWorker(config);
  try {
    if (workerUrl === undefined) {
      await db.connect();
      const { rows } = await db.query<{ name: string }>("SELECT current_database() AS name");
      assertConnectedToTestDatabase(rows[0]!.name);
    } else {
      const { rows } = await db.query<{ name: string; role: string }>(
        "SELECT current_database() AS name, current_user AS role",
      );
      if (rows[0]!.name !== workerDatabase || rows[0]!.role !== workerUser) {
        throw new Error("invalid_worker_session");
      }
    }
    if (reason !== null) {
      const requeued = await requeueMergeOutboxEvent(db, args[1]!, reason);
      process.stdout.write(requeued ? "Event requeued.\n" : "No terminal event found.\n");
      return requeued ? 0 : 1;
    }

    const { selected, delivered, unhealthy } = await processMergeOutboxBatch(db);
    process.stdout.write(`Selected ${selected} events. Delivered ${delivered} events.\n`);
    if (unhealthy) process.stderr.write("Terminal or delayed merge events require attention.\n");
    return unhealthy ? 1 : 0;
  } finally {
    await db.end();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch {
  process.stderr.write(
    workerUrl === undefined
      ? "Merge outbox command failed. Check the local database and command inputs.\n"
      : "Merge outbox command failed. Check the worker database connection and access.\n",
  );
  process.exitCode = 1;
}
