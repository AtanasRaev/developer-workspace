import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getDatabaseEnv } from "@/lib/env/server";

// One client per server instance. The global reference also survives hot reload in development.
const globalForPrisma = globalThis as typeof globalThis & { prisma?: PrismaClient };

/**
 * Returns the Prisma client. The client is created on first use, so modules that import
 * this file do not need database variables at build time.
 */
export function getDb(): PrismaClient {
  if (!globalForPrisma.prisma) {
    const adapter = new PrismaPg({ connectionString: getDatabaseEnv().DATABASE_URL });
    globalForPrisma.prisma = new PrismaClient({ adapter });
  }
  return globalForPrisma.prisma;
}
