import { PrismaPg } from "@prisma/adapter-pg";
import { expect, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";

export async function inDatabaseTimeZone<T>(
  timeZone: "UTC" | "America/Los_Angeles",
  read: () => Promise<T>,
): Promise<T> {
  // Deliberately use a different session zone to test UTC SQL and readiness.
  const config = database.poolConfig(process.env.DATABASE_URL!);
  const url = new URL(config.connectionString!);
  url.searchParams.set("options", `-c timezone=${timeZone}`);
  const db = new PrismaClient({
    adapter: new PrismaPg({
      ...config,
      connectionString: url.toString(),
    }),
  });
  try {
    const [session] = await db.$queryRaw<{ name: string; timeZone: string }[]>`
      SELECT current_database() AS name, current_setting('TimeZone') AS "timeZone"
    `;
    assertConnectedToTestDatabase(session?.name ?? "");
    expect(session?.timeZone).toBe(timeZone);
    const getDb = vi.spyOn(database, "getDb").mockReturnValue(db);
    try {
      return await read();
    } finally {
      getDb.mockRestore();
    }
  } finally {
    await db.$disconnect();
  }
}
