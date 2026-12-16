import { setTimeout as delay } from "node:timers/promises";
import pg, { type PoolClient, type PoolConfig } from "pg";
import type { Ingest, IngestResult, MergeDelivery } from "./receiver.ts";

const retryDelayMs = 100;
const databaseTimeouts = {
  connectionTimeoutMillis: 3_250,
  lock_timeout: 750,
  statement_timeout: 1_750,
  query_timeout: 2_500,
};
type ReceiverDatabaseConfig = PoolConfig & typeof databaseTimeouts;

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
  const pool = new pg.Pool(config);
  pool.on("error", () => {
    // The pool removes failed idle connections and opens a new connection when needed.
  });
  async function connect(deadline: number) {
    try {
      return await pool.connect();
    } catch (error) {
      const retryBudgetMs = config.connectionTimeoutMillis + config.query_timeout;
      if (deadline - performance.now() < retryDelayMs + retryBudgetMs) throw error;
      await delay(retryDelayMs);
      if (deadline - performance.now() < retryBudgetMs) throw error;
      return await pool.connect();
    }
  }

  const ingest: Ingest = async (delivery: MergeDelivery, deadline: number) => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("receiver_deadline_exceeded");
    let client: PoolClient | undefined;
    let finished = false;
    let destroyClient = true;
    let onError!: (error: Error) => void;
    const failure = new Promise<never>((_, reject) => {
      onError = reject;
    });
    const timer = setTimeout(
      () => onError(new Error("receiver_deadline_exceeded")),
      Math.ceil(remaining),
    );

    async function run() {
      const connection = await connect(deadline);
      if (finished || performance.now() >= deadline) {
        // The pool can finish a checkout after the request deadline.
        connection.release();
        throw new Error("receiver_deadline_exceeded");
      }
      client = connection;
      client.once("error", onError);
      const result = await client.query<{ outcome: IngestResult }>(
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
      if (result.rows.length !== 1 || !result.rows[0]) throw new Error("invalid_ingest_result");
      if (performance.now() >= deadline) throw new Error("receiver_deadline_exceeded");
      destroyClient = false;
      return result.rows[0].outcome;
    }

    try {
      return await Promise.race([failure, run()]);
    } finally {
      finished = true;
      clearTimeout(timer);
      if (client) {
        client.removeListener("error", onError);
        client.release(destroyClient);
      }
    }
  };
  return { ingest, end: () => pool.end() };
}
