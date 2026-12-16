import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";
import { resolveMigrationUrl } from "./prisma/db-target-guard";
import { withUtcDatabaseUrl } from "./prisma/postgres-time-zone";
import { matchesProductionMigrationEndpoint } from "./src/lib/env/production.ts";

// Prisma 7 does not load .env files. Next.js loads them for the app at runtime.
// Values that are already in the environment (for example in CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const migrationUrl = resolveMigrationUrl(process.env);
if (
  migrationUrl &&
  !matchesProductionMigrationEndpoint(migrationUrl, process.env.PRODUCTION_DB_ENDPOINT)
) {
  throw new Error("The migration URL must match PRODUCTION_DB_ENDPOINT.");
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  // DB_TARGET=test: TEST_DATABASE_URL, checked by the test database guard.
  // Default: DIRECT_URL. Optional for `prisma generate`; migrate commands fail without it.
  datasource: {
    url: migrationUrl ? withUtcDatabaseUrl(migrationUrl) : migrationUrl,
  },
});
