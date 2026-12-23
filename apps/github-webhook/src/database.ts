import { setTimeout as delay } from "node:timers/promises";
import pg, { type PoolClient, type PoolConfig } from "pg";
import type { Ingest, IngestResult, Recheck } from "./receiver.ts";

const retryDelayMs = 100;
const clientCloseTimeoutMs = 100;
const databaseTimeouts = {
  connectionTimeoutMillis: 3_250,
  lock_timeout: 750,
  statement_timeout: 1_750,
  query_timeout: 2_500,
};
type ReceiverDatabaseConfig = PoolConfig & typeof databaseTimeouts & { max: number };

class ReceiverClient extends pg.Client {
  override connect(): Promise<pg.Client>;
  override connect(callback: Parameters<pg.Client["connect"]>[0]): void;
  override connect(callback?: Parameters<pg.Client["connect"]>[0]) {
    if (!callback) {
      return super.connect().catch((error: unknown) => {
        this.connection.stream.destroy();
        throw error;
      });
    }

    const done = callback as (error: Error | null, client?: pg.Client) => void;
    super.connect((error: Error | null, client?: pg.Client) => {
      // pg clears its startup timers on error. Close the stream even if the peer keeps it open.
      if (error) this.connection.stream.destroy();
      done(error, client);
    });
  }

  override end(): Promise<void>;
  override end(callback: Parameters<pg.Client["end"]>[0]): void;
  override end(callback?: Parameters<pg.Client["end"]>[0]) {
    const stream = this.connection.stream;
    if (!stream.destroyed) {
      // Let pg send Terminate, but close the local stream if the peer keeps its side open.
      const forceClose = setTimeout(() => stream.destroy(), clientCloseTimeoutMs).unref();
      stream.once("close", () => clearTimeout(forceClose));
    }
    return callback ? super.end(callback) : super.end();
  }
}

export function receiverDatabaseConfig(raw: string | undefined): ReceiverDatabaseConfig {
  try {
    if (!raw || raw.length > 4096) throw new Error();
    const url = new URL(raw);
    const database = url.pathname.slice(1);
    const query = [...url.searchParams];
    if (
      !["postgresql:", "postgres:"].includes(url.protocol) ||
      !["127.0.0.1", "[::1]"].includes(url.hostname) ||
      !/^[a-z][a-z0-9_]{0,57}_test$/.test(database) ||
      !url.username ||
      !url.password ||
      url.hash ||
      (query.length > 0 && (query.length !== 1 || url.searchParams.get("sslmode") !== "disable"))
    ) {
      throw new Error();
    }
    const port = url.port === "" ? 5432 : Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port,
      database,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      application_name: "devws_github_webhook",
      ssl: false,
      options: "-c search_path=pg_catalog -c timezone=UTC",
      ...databaseTimeouts,
      max: 4,
    };
  } catch {
    // URL parser errors can quote their inputs. Do not retain or print that error.
    throw new Error("invalid_receiver_database_configuration");
  }
}

export function hostedReceiverDatabaseConfig(
  raw: string | undefined,
  expectedHost: string | undefined,
): ReceiverDatabaseConfig {
  try {
    // Use the independently verified direct Neon endpoint, with no URL overrides.
    if (
      !raw ||
      raw.length > 4096 ||
      !expectedHost ||
      expectedHost.length > 253 ||
      !/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(expectedHost) ||
      expectedHost.split(".")[0]?.endsWith("-pooler")
    )
      throw new Error();
    const url = new URL(raw);
    const query = [...url.searchParams];
    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== expectedHost ||
      (url.port !== "" && url.port !== "5432") ||
      url.pathname !== "/devws_dev" ||
      url.username !== "devws_webhook_receiver" ||
      !url.password ||
      raw.includes("#") ||
      query.length !== 1 ||
      url.searchParams.get("sslmode") !== "verify-full"
    )
      throw new Error();
    const password = decodeURIComponent(url.password);
    if (!password || /^endpoint=/i.test(password) || /[\x00-\x1f\x7f]/u.test(password)) {
      throw new Error();
    }
    return {
      host: expectedHost,
      port: 5432,
      database: "devws_dev",
      user: "devws_webhook_receiver",
      password,
      application_name: "devws_github_webhook",
      ssl: { rejectUnauthorized: true, servername: expectedHost },
      sslnegotiation: "postgres",
      options: "-c search_path=pg_catalog -c timezone=UTC",
      ...databaseTimeouts,
      idleTimeoutMillis: 5_000,
      max: 2,
    };
  } catch {
    throw new Error("invalid_receiver_database_configuration");
  }
}

export function createReceiverDatabase(config: ReceiverDatabaseConfig, schema: string) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith("pg_")) {
    throw new Error("invalid_receiver_database_schema");
  }
  const pool = new pg.Pool({ ...config, Client: ReceiverClient });
  pool.on("error", () => {
    // The pool removes failed idle connections and opens a new connection when needed.
  });
  const checkoutBudgetMs = config.connectionTimeoutMillis + config.query_timeout;
  let activeIngests = 0;

  function checkout(onClientError: (error: Error) => void) {
    return new Promise<PoolClient>((resolve, reject) => {
      pool.connect((error, client) => {
        if (error || !client) {
          reject(error ?? new Error("receiver_checkout_failed"));
          return;
        }
        // The driver can emit an error while parsing the rest of this socket read.
        client.on("error", onClientError);
        resolve(client);
      });
    });
  }

  async function connect(deadline: number, onClientError: (error: Error) => void) {
    // The request deadline already reserves the headroom under the function limit.
    if (deadline - performance.now() < checkoutBudgetMs)
      throw new Error("receiver_deadline_exceeded");
    try {
      return await checkout(onClientError);
    } catch (error) {
      if (deadline - performance.now() < retryDelayMs + checkoutBudgetMs) throw error;
      await delay(retryDelayMs);
      if (deadline - performance.now() < checkoutBudgetMs) throw error;
      return await checkout(onClientError);
    }
  }

  async function execute<T extends string>(deadline: number, sql: string, values: unknown[]) {
    // Hold a slot through release so the pool never waits for a client to become free.
    if (activeIngests >= config.max) throw new Error("receiver_pool_busy");
    activeIngests += 1;
    let client: PoolClient | undefined;
    let clientError: Error | undefined;
    let destroyClient = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectQuery: ((error: Error) => void) | undefined;
    function onClientError(error: Error) {
      clientError = error;
      rejectQuery?.(error);
    }

    try {
      client = await connect(deadline, onClientError);
      if (clientError) throw clientError;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error("receiver_deadline_exceeded");
      const failure = new Promise<never>((_, reject) => {
        rejectQuery = reject;
        timer = setTimeout(
          () => reject(new Error("receiver_deadline_exceeded")),
          Math.ceil(remaining),
        );
      });
      const result = await Promise.race([failure, client.query<{ outcome: T }>(sql, values)]);
      if (clientError) throw clientError;
      if (result.rows.length !== 1 || !result.rows[0]) throw new Error("invalid_ingest_result");
      if (performance.now() >= deadline) throw new Error("receiver_deadline_exceeded");
      destroyClient = false;
      return result.rows[0].outcome;
    } finally {
      clearTimeout(timer);
      try {
        if (client) {
          client.removeListener("error", onClientError);
          try {
            client.release(destroyClient);
          } finally {
            // The pool can close only the write side when the peer keeps its socket open.
            if (destroyClient) client.connection.stream.destroy();
          }
        }
      } finally {
        activeIngests -= 1;
      }
    }
  }
  const ingest: Ingest = (delivery, deadline) =>
    execute<IngestResult>(
      deadline,
      `SELECT "${schema}".github_webhook_ingest($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::bigint, $7::timestamptz) AS outcome`,
      [
        delivery.deliveryId,
        delivery.digest,
        delivery.installationId,
        delivery.repositoryId,
        delivery.ownerId,
        delivery.number,
        delivery.mergedAt,
      ],
    );
  const recheck: Recheck = async (hint, deadline) => {
    const outcome = await execute(
      deadline,
      `SELECT "${schema}".github_webhook_access($1::text, $2::text, $3::text, $4::text[]) AS outcome`,
      [hint.appId, hint.installationId, hint.accountId, hint.repositoryIds],
    );
    if (outcome !== "recheck") throw new Error("invalid_ingest_result");
  };
  return { ingest, recheck, end: () => pool.end() };
}
