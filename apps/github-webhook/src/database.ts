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
      options: "-c search_path=pg_catalog",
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
