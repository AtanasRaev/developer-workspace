import { describe, expect, it } from "vitest";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseName,
} from "../setup/db-guard";

const testUrl = "postgresql://u:p@ep-test.eu-central-1.aws.neon.tech/devws_test?sslmode=require";
const devUrl = "postgresql://u:p@ep-dev.eu-central-1.aws.neon.tech/devws_dev?sslmode=require";

describe("assertTestDatabaseUrl", () => {
  it("accepts a database whose name ends with _test", () => {
    expect(assertTestDatabaseUrl(testUrl, [devUrl])).toBe(testUrl);
  });

  it("rejects a missing URL", () => {
    expect(() => assertTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL is not set/);
  });

  it("rejects a database without the _test suffix", () => {
    expect(() => assertTestDatabaseUrl(devUrl)).toThrow(/ends with "_test"/);
  });

  it("rejects a database name that only contains test", () => {
    expect(() => assertTestDatabaseUrl("postgres://u:p@localhost/test_main")).toThrow();
  });

  it("rejects a test URL that is the same database as DATABASE_URL or DIRECT_URL", () => {
    const sameDb = "postgres://other:pw@localhost:5432/devws_test";
    expect(() =>
      assertTestDatabaseUrl("postgres://u:p@localhost/devws_test", [undefined, sameDb]),
    ).toThrow(/must not point to the development database/);
  });
});

describe("assertConnectedToTestDatabase", () => {
  it("accepts a test database", () => {
    expect(() => assertConnectedToTestDatabase("devws_test")).not.toThrow();
  });

  it("rejects any other database", () => {
    expect(() => assertConnectedToTestDatabase("devws_dev")).toThrow(/Tests stopped/);
  });
});

describe("databaseName", () => {
  it("reads the database name from the URL path", () => {
    expect(databaseName(testUrl)).toBe("devws_test");
  });
});
