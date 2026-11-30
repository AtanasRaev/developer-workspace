import { describe, expect, it } from "vitest";
import { resolveMigrationUrl } from "../../prisma/db-target-guard";

// Synthetic URLs only. They do not point to real servers.
const neonDev = "ep-dev-111.eu-central-1.aws.neon.tech";
const neonDevPooler = "ep-dev-111-pooler.eu-central-1.aws.neon.tech";
const neonTest = "ep-test-222.eu-central-1.aws.neon.tech";
const devPooledUrl = `postgresql://neondb_owner:devpw@${neonDevPooler}/devws_dev?sslmode=require`;
const devDirectUrl = `postgresql://neondb_owner:devpw@${neonDev}/devws_dev?sslmode=require`;
const testUrl = `postgresql://devws_test_owner:testpw@${neonTest}/devws_test?sslmode=require`;
const devEnv = { DATABASE_URL: devPooledUrl, DIRECT_URL: devDirectUrl };

const DEV_DB = /must not point to the development database/;
const SECRET = /neon|devpw|testpw|devws_dev|postgres/i;

function errorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected an error.");
}

describe("resolveMigrationUrl", () => {
  it("uses DIRECT_URL for the default target", () => {
    expect(resolveMigrationUrl({ ...devEnv, TEST_DATABASE_URL: testUrl })).toBe(devDirectUrl);
  });

  it("uses DIRECT_URL for DB_TARGET=development", () => {
    expect(resolveMigrationUrl({ ...devEnv, DB_TARGET: "development" })).toBe(devDirectUrl);
  });

  it("returns undefined without database variables (prisma generate)", () => {
    expect(resolveMigrationUrl({})).toBeUndefined();
  });

  it("rejects an unknown DB_TARGET and does not show its value", () => {
    const message = errorMessage(() => resolveMigrationUrl({ ...devEnv, DB_TARGET: devDirectUrl }));
    expect(message).toMatch(/DB_TARGET must be "development" or "test"/);
    expect(message).not.toMatch(SECRET);
  });

  it("rejects an empty DB_TARGET", () => {
    expect(() => resolveMigrationUrl({ ...devEnv, DB_TARGET: "" })).toThrow(/DB_TARGET must be/);
  });

  it("returns the test URL for a separate test database", () => {
    expect(resolveMigrationUrl({ ...devEnv, DB_TARGET: "test", TEST_DATABASE_URL: testUrl })).toBe(
      testUrl,
    );
  });

  it("rejects DB_TARGET=test without TEST_DATABASE_URL", () => {
    expect(() => resolveMigrationUrl({ ...devEnv, DB_TARGET: "test" })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });

  it("rejects DB_TARGET=test when TEST_DATABASE_URL is the development database", () => {
    expect(() =>
      resolveMigrationUrl({ ...devEnv, DB_TARGET: "test", TEST_DATABASE_URL: devDirectUrl }),
    ).toThrow(/name ends with "_test"/);
  });

  it("rejects a _test database on the development endpoint (same identity as DIRECT_URL)", () => {
    const env = {
      DATABASE_URL: `postgresql://neondb_owner:devpw@${neonDevPooler}/devws_test`,
      DIRECT_URL: `postgresql://neondb_owner:devpw@${neonDev}/devws_test`,
      DB_TARGET: "test",
      TEST_DATABASE_URL: `postgresql://devws_test_owner:testpw@${neonDev}/devws_test`,
    };
    expect(() => resolveMigrationUrl(env)).toThrow(DEV_DB);
  });

  it("rejects a test URL that is the pooled alias of DATABASE_URL", () => {
    const env = {
      DATABASE_URL: `postgresql://neondb_owner:devpw@${neonDevPooler}/devws_test`,
      DB_TARGET: "test",
      TEST_DATABASE_URL: `postgresql://devws_test_owner:testpw@${neonDev}/devws_test`,
    };
    expect(() => resolveMigrationUrl(env)).toThrow(DEV_DB);
  });

  it("rejects a percent-encoded name of the development database", () => {
    const env = {
      DIRECT_URL: `postgresql://neondb_owner:devpw@${neonDev}/devws_test`,
      DB_TARGET: "test",
      TEST_DATABASE_URL: `postgresql://devws_test_owner:testpw@${neonDev}/devws%5Ftest`,
    };
    expect(() => resolveMigrationUrl(env)).toThrow(DEV_DB);
  });

  it.each(["/devws_dev/x_test", "/devws_dev//x_test", "/devws_dev/..%2Fx_test"])(
    "rejects the multi-segment test path %s",
    (path) => {
      const env = {
        ...devEnv,
        DB_TARGET: "test",
        TEST_DATABASE_URL: `postgresql://devws_test_owner:testpw@${neonDev}${path}`,
      };
      expect(() => resolveMigrationUrl(env)).toThrow(/is not a valid PostgreSQL URL/);
    },
  );

  it("rejects a test URL without a user name", () => {
    const env = {
      ...devEnv,
      DB_TARGET: "test",
      TEST_DATABASE_URL: `postgresql://${neonTest}/devws_test`,
    };
    expect(() => resolveMigrationUrl(env)).toThrow(/must contain a user name/);
  });

  it("rejects a test URL with the same user as the development URLs", () => {
    const env = {
      ...devEnv,
      DB_TARGET: "test",
      TEST_DATABASE_URL: `postgresql://neondb_owner:testpw@${neonTest}/devws_test`,
    };
    expect(() => resolveMigrationUrl(env)).toThrow(/must use a different database user/);
  });

  it("does not show URLs or passwords in the error message", () => {
    const env = { ...devEnv, DB_TARGET: "test", TEST_DATABASE_URL: devDirectUrl };
    const message = errorMessage(() => resolveMigrationUrl(env));
    expect(message).toMatch(/_test/);
    expect(message).not.toMatch(SECRET);
  });
});
