import type { Client } from "pg";
import { notStrictEqual } from "node:assert";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";

// Change the receipt clock only in an isolated test database. Restore the original function.
export async function installHerdrReceiptClock(operator: Client, testUrl: string) {
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseIdentity(testUrl).host)) {
    throw new Error("Herdr receipt tests require an isolated loopback PostgreSQL cluster.");
  }
  const { rows } = await operator.query<{ name: string }>("SELECT current_database() AS name");
  assertConnectedToTestDatabase(rows[0]!.name);
  const definition = await operator.query<{ body: string }>(
    "SELECT pg_get_functiondef('accept_herdr_submission()'::regprocedure) AS body",
  );
  const original = definition.rows[0]!.body;
  const testClock = original.replace(
    'NEW."receivedAt" := clock_timestamp();',
    `NEW."receivedAt" := coalesce(nullif(current_setting('herdr_test.received_at', true), '')::timestamptz, clock_timestamp());`,
  );
  notStrictEqual(testClock, original);
  await operator.query(testClock);
  return original;
}
