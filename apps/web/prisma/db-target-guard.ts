/**
 * Protects development and production data from automated tests and from the Prisma CLI
 * (prisma.config.ts with DB_TARGET=test). Both may use only a database whose name ends with "_test".
 *
 * prisma.config.ts imports this file through jiti. Keep it free of imports.
 * Do not use enums, namespaces, path aliases or "server-only" here.
 *
 * Error messages must not contain URLs, hosts, user names, passwords or database names.
 */

export const TEST_DATABASE_SUFFIX = "_test";

const DEFAULT_PORT = "5432";
const POSTGRES_PROTOCOLS = new Set(["postgres:", "postgresql:"]);

/**
 * Query parameters that change the server, port, user, password or database that the driver uses.
 * pg-connection-string lets these parameters override the URL parts, so the guard cannot
 * compare such a URL safely. Names are compared in lowercase.
 */
const FORBIDDEN_QUERY_PARAMETERS = new Set([
  "host",
  "hostaddr",
  "port",
  "user",
  "password",
  "dbname",
  "database",
]);

/** Neon selects an endpoint or a project with these values in `options` or in the password. */
const NEON_OPTIONS_SELECTOR = /(endpoint|project)\s*=/i;
const NEON_PASSWORD_SELECTOR = /^endpoint=/i;

/** The driver uses only the first path segment as the database name. Permit exactly one segment. */
const SINGLE_PATH_SEGMENT = /^\/[^/]+$/;

/** Normalized connection target. Two URLs with the same identity use the same database. */
export type DatabaseIdentity = {
  host: string;
  port: string;
  database: string;
  user: string;
};

function parseUrl(url: string, invalidMessage: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Do not attach the original error: it can contain the input URL.
    throw new Error(invalidMessage);
  }
  if (!POSTGRES_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(invalidMessage);
  }
  return parsed;
}

function decode(value: string, invalidMessage: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(invalidMessage);
  }
}

/** Lowercase, remove IPv6 brackets and one trailing dot, and map a Neon pooler host to its endpoint. */
function normalizeHost(rawHost: string, invalidMessage: string): string {
  let host = decode(rawHost, invalidMessage).toLowerCase();
  host = host.replace(/^\[(.+)\]$/, "$1");
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  if (host.endsWith(".neon.tech")) {
    const dot = host.indexOf(".");
    const firstLabel = host.slice(0, dot).replace(/-pooler$/, "");
    host = firstLabel + host.slice(dot);
  }
  return host;
}

function assertNoTargetOverrides(parsed: URL, message: string): void {
  for (const [name, value] of parsed.searchParams) {
    const key = name.toLowerCase();
    if (FORBIDDEN_QUERY_PARAMETERS.has(key)) {
      throw new Error(message);
    }
    if (key === "options" && NEON_OPTIONS_SELECTOR.test(value)) {
      throw new Error(message);
    }
  }
}

/**
 * Returns the normalized identity of a PostgreSQL URL.
 * Throws when the URL cannot be parsed, is not a PostgreSQL URL, has no host, does not have
 * exactly one database path segment, or selects a different host, port, user, password,
 * database, Neon endpoint or Neon project in the query string or the password.
 */
export function databaseIdentity(url: string, label = "Database URL"): DatabaseIdentity {
  const invalidMessage = `${label} is not a valid PostgreSQL URL.`;
  const parsed = parseUrl(url, invalidMessage);
  assertNoTargetOverrides(
    parsed,
    `${label} must not set host, hostaddr, port, user, password, dbname, database, a Neon endpoint or a Neon project in the query string.`,
  );
  if (NEON_PASSWORD_SELECTOR.test(decode(parsed.password, invalidMessage))) {
    throw new Error(`${label} must not select a Neon endpoint in the password.`);
  }
  // Without a host, pg uses PGHOST or a local socket, which the guard cannot compare.
  const host = normalizeHost(parsed.hostname, invalidMessage);
  if (!host) {
    throw new Error(`${label} must contain a host.`);
  }
  if (!SINGLE_PATH_SEGMENT.test(parsed.pathname)) {
    throw new Error(invalidMessage);
  }
  const database = decode(parsed.pathname.slice(1), invalidMessage);
  if (!database || database.includes("/")) {
    throw new Error(invalidMessage);
  }
  return {
    host,
    port: parsed.port || DEFAULT_PORT,
    database,
    user: decode(parsed.username, invalidMessage),
  };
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
    throw new Error(
      "TEST_DATABASE_URL is not set. Integration tests and DB_TARGET=test need a test database.",
    );
  }
  const test = databaseIdentity(testUrl, "TEST_DATABASE_URL");
  // Without a user name, pg uses PGUSER or the OS user, which the guard cannot compare.
  if (!test.user) {
    throw new Error("TEST_DATABASE_URL must contain a user name.");
  }
  if (!test.database.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(
      `TEST_DATABASE_URL must point to a database whose name ends with "${TEST_DATABASE_SUFFIX}".`,
    );
  }
  for (const otherUrl of otherUrls) {
    if (!otherUrl) {
      continue;
    }
    // A development URL that the guard cannot compare stops the tests (fail closed).
    const other = databaseIdentity(otherUrl, "DATABASE_URL or DIRECT_URL");
    if (other.host === test.host && other.port === test.port && other.database === test.database) {
      throw new Error("TEST_DATABASE_URL must not point to the development database.");
    }
    if (other.user && other.user === test.user) {
      throw new Error(
        "TEST_DATABASE_URL must use a different database user than DATABASE_URL and DIRECT_URL.",
      );
    }
  }
  return testUrl;
}

/** Checks the database that the server actually reports after connection. */
export function assertConnectedToTestDatabase(currentDatabase: string): void {
  if (!currentDatabase.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error("The connected database is not a test database. Tests stopped.");
  }
}

export const DB_TARGETS = ["development", "test"] as const;
export type DbTarget = (typeof DB_TARGETS)[number];

/**
 * Returns the URL for the Prisma CLI (prisma.config.ts).
 * DB_TARGET=development (default): DIRECT_URL. It can be undefined, because `prisma generate` needs no URL.
 * DB_TARGET=test: TEST_DATABASE_URL after the test database guard. Throws if the guard fails.
 */
export function resolveMigrationUrl(env: Record<string, string | undefined>): string | undefined {
  const target = env.DB_TARGET ?? "development";
  if (!(DB_TARGETS as readonly string[]).includes(target)) {
    // Do not show the received value: it can be a URL that was put in the wrong variable.
    throw new Error('DB_TARGET must be "development" or "test".');
  }
  if (target === "development") {
    return env.DIRECT_URL;
  }
  return assertTestDatabaseUrl(env.TEST_DATABASE_URL, [env.DATABASE_URL, env.DIRECT_URL]);
}
