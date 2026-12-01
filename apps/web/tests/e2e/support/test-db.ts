import pg from "pg";
import { assertConnectedToTestDatabase } from "../../../prisma/db-target-guard";
import { E2E_USERS, testDatabaseUrl } from "./env";

/**
 * Runs `fn` with a connection to the test database. The connection URL passed the guard, and the
 * server must report a database name that ends with `_test`.
 */
async function withTestDatabase<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: testDatabaseUrl() });
  try {
    await client.connect();
  } catch {
    // Do not attach the original error: its message can contain the host name.
    throw new Error("E2E: cannot connect to the test database.");
  }
  try {
    const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
    assertConnectedToTestDatabase(rows[0]?.name ?? "");
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Deletes all rate-limit counters. The E2E server has no trusted proxy, so all requests share one
 * counter for each path (sign-up: 3, sign-in: 5 in 60 seconds).
 */
export function clearRateLimits(): Promise<void> {
  return withTestDatabase(async (client) => {
    await client.query('DELETE FROM "RateLimit"');
  });
}

/** Deletes the E2E users and their data. Workspaces first: `Workspace.ownerId` is `RESTRICT`. */
export function deleteE2eUsers(): Promise<void> {
  const emails = Object.values(E2E_USERS).map((user) => user.email);
  return withTestDatabase(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(
        'DELETE FROM "Workspace" WHERE "ownerId" IN (SELECT id FROM "User" WHERE email = ANY($1))',
        [emails],
      );
      await client.query('DELETE FROM "User" WHERE email = ANY($1)', [emails]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
