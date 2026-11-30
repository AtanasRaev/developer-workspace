import { describe, expect, it } from "vitest";
import { EnvValidationError, parseDatabaseEnv } from "@/lib/env/server";

describe("parseDatabaseEnv", () => {
  it("accepts a postgres URL", () => {
    const url = "postgresql://user:secret@db.example.com:5432/devws_dev?sslmode=require";
    expect(parseDatabaseEnv({ DATABASE_URL: url })).toEqual({ DATABASE_URL: url });
  });

  it("accepts the postgres:// scheme", () => {
    const url = "postgres://user:secret@localhost/devws_dev";
    expect(parseDatabaseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("rejects a missing DATABASE_URL and names the variable", () => {
    expect(() => parseDatabaseEnv({})).toThrow(EnvValidationError);
    expect(() => parseDatabaseEnv({})).toThrow(/DATABASE_URL/);
  });

  it("rejects a URL with another scheme", () => {
    expect(() => parseDatabaseEnv({ DATABASE_URL: "mysql://user:pw@localhost/db" })).toThrow(
      /DATABASE_URL: must be a postgres:\/\/ URL/,
    );
  });

  it("does not include the value in the error message", () => {
    const secret = "TOP-SECRET-PASSWORD";
    try {
      parseDatabaseEnv({ DATABASE_URL: `mysql://user:${secret}@localhost/db` });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});
