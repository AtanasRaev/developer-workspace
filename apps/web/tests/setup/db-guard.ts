/**
 * Protects development and production data from automated tests.
 * Tests may connect only to a database whose name ends with "_test".
 */

export const TEST_DATABASE_SUFFIX = "_test";

function databaseIdentity(url: string): string {
  const parsed = new URL(url);
  return `${parsed.hostname}:${parsed.port || "5432"}/${parsed.pathname.slice(1)}`;
}

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

/**
 * Checks the test database URL before any connection.
 * @param testUrl value of TEST_DATABASE_URL
 * @param otherUrls values of DATABASE_URL and DIRECT_URL from the developer environment
 */
export function assertTestDatabaseUrl(
  testUrl: string | undefined,
  otherUrls: (string | undefined)[] = [],
): string {
  if (!testUrl) {
    throw new Error("TEST_DATABASE_URL is not set. Integration tests need a test database.");
  }
  if (!databaseName(testUrl).endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(
      `TEST_DATABASE_URL must point to a database whose name ends with "${TEST_DATABASE_SUFFIX}".`,
    );
  }
  const testIdentity = databaseIdentity(testUrl);
  for (const other of otherUrls) {
    if (other && databaseIdentity(other) === testIdentity) {
      throw new Error("TEST_DATABASE_URL must not point to the development database.");
    }
  }
  return testUrl;
}

/** Checks the database that the server actually reports after connection. */
export function assertConnectedToTestDatabase(currentDatabase: string): void {
  if (!currentDatabase.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(
      `Connected database "${currentDatabase}" is not a test database. Tests stopped.`,
    );
  }
}
