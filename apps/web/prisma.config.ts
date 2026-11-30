import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Prisma 7 does not load .env files. Next.js loads them for the app at runtime.
// Values that are already in the environment (for example in CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

// DB_TARGET=test points the Prisma CLI at the test database.
// The default target is the development database (direct, not pooled, connection).
const target = process.env.DB_TARGET ?? "development";
if (target !== "development" && target !== "test") {
  throw new Error(`DB_TARGET must be "development" or "test". Received "${target}".`);
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  // Optional for `prisma generate`. Required for migrate commands, which fail if it is missing.
  datasource: {
    url: target === "test" ? process.env.TEST_DATABASE_URL : process.env.DIRECT_URL,
  },
});
