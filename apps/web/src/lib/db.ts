import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PoolConfig } from "pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getDatabaseEnv } from "@/lib/env/server";

/**
 * Maximum time in milliseconds to open a new database connection. Without a limit, pg waits
 * without end when the database cannot be reached, and requests queue in the pool.
 */
export const CONNECTION_TIMEOUT_MS = 5_000;

/** Pool settings for the runtime client. */
export function poolConfig(connectionString: string): PoolConfig {
  return { connectionString, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS };
}

// One client per server instance. The global reference also survives hot reload in development.
const globalForPrisma = globalThis as typeof globalThis & { prisma?: PrismaClient };

/**
 * Returns the Prisma client. The client is created on first use, so modules that import
 * this file do not need database variables at build time.
 */
export function getDb(): PrismaClient {
  if (!globalForPrisma.prisma) {
    const adapter = new PrismaPg(poolConfig(getDatabaseEnv().DATABASE_URL));
    globalForPrisma.prisma = new PrismaClient({ adapter });
  }
  return globalForPrisma.prisma;
}
