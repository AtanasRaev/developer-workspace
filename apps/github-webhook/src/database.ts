import pg, { type PoolConfig } from "pg";
import type { IngestResult, MergeDelivery } from "./receiver.ts";

export function receiverDatabaseConfig(raw: string | undefined): PoolConfig {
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
      connectionTimeoutMillis: 1_000,
      lock_timeout: 750,
      statement_timeout: 1_750,
      query_timeout: 2_500,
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
): PoolConfig {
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
      connectionTimeoutMillis: 1_500,
      lock_timeout: 750,
      statement_timeout: 1_750,
      query_timeout: 2_500,
      idleTimeoutMillis: 5_000,
      max: 2,
    };
  } catch {
    throw new Error("invalid_receiver_database_configuration");
  }
}

export function createReceiverDatabase(config: PoolConfig, schema: string) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith("pg_")) {
    throw new Error("invalid_receiver_database_schema");
  }
  const pool = new pg.Pool(config);
  pool.on("error", () => {
    // The pool removes failed idle connections and opens a new connection when needed.
  });
  return {
    async ingest(delivery: MergeDelivery) {
      const result = await pool.query<{ outcome: IngestResult }>(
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
      return result.rows[0].outcome;
    },
    end: () => pool.end(),
  };
}
