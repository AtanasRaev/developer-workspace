import { describe, expect, it } from "vitest";
import { CONNECTION_TIMEOUT_MS, poolConfig, QUERY_TIMEOUT_MS } from "@/lib/db";
import { READINESS_TIMEOUT_MS } from "@/lib/readiness";

describe("poolConfig", () => {
  it("bounds the time to open a connection", () => {
    const config = poolConfig("postgresql://u:p@localhost:5432/x_test");
    expect(CONNECTION_TIMEOUT_MS).toBe(5_000);
    expect(config.connectionTimeoutMillis).toBe(CONNECTION_TIMEOUT_MS);
    expect(config.connectionString).toBe("postgresql://u:p@localhost:5432/x_test");
  });

  it("bounds the time to wait for a query result, above the readiness timeout", () => {
    const config = poolConfig("postgresql://u:p@localhost:5432/x_test");
    expect(QUERY_TIMEOUT_MS).toBe(10_000);
    expect(config.query_timeout).toBe(QUERY_TIMEOUT_MS);
    expect(QUERY_TIMEOUT_MS).toBeGreaterThan(READINESS_TIMEOUT_MS);
    expect(config).not.toHaveProperty("statement_timeout");
  });
});
