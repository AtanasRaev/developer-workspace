import { describe, expect, it } from "vitest";
import { CONNECTION_TIMEOUT_MS, poolConfig } from "@/lib/db";

describe("poolConfig", () => {
  it("bounds the time to open a connection", () => {
    const config = poolConfig("postgresql://u:p@localhost:5432/x_test");
    expect(CONNECTION_TIMEOUT_MS).toBe(5_000);
    expect(config.connectionTimeoutMillis).toBe(CONNECTION_TIMEOUT_MS);
    expect(config.connectionString).toBe("postgresql://u:p@localhost:5432/x_test");
  });
});
