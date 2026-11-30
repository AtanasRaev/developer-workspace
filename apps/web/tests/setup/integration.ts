import { existsSync } from "node:fs";
import { assertTestDatabaseUrl } from "../../prisma/db-target-guard";

// Load apps/web/.env for local runs. Values that are already set (CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const testUrl = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL, [
  process.env.DATABASE_URL,
  process.env.DIRECT_URL,
]);

// Application code reads DATABASE_URL. During integration tests it must be the test database.
process.env.DATABASE_URL = testUrl;
delete process.env.DIRECT_URL;
