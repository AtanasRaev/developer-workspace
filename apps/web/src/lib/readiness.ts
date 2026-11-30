import "server-only";
import type { PrismaClient } from "@/generated/prisma/client";
import { getLogger, reduceLogArg } from "@/lib/logger";

/** Maximum time in milliseconds for the readiness query. */
export const READINESS_TIMEOUT_MS = 2_000;

class ReadinessTimeout extends Error {
  constructor() {
    super("Readiness check timed out.");
    this.name = "ReadinessTimeout";
  }
}

/**
 * Returns true if the database answers `SELECT 1` within `timeoutMs`. It never throws. On failure
 * it logs the error class name and the safe code only (no message, no host, no connection string).
 */
export async function checkReadiness(
  db: Pick<PrismaClient, "$queryRaw">,
  timeoutMs: number = READINESS_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReadinessTimeout()), timeoutMs);
  });
  try {
    await Promise.race([db.$queryRaw`SELECT 1`, timeout]);
    return true;
  } catch (error) {
    getLogger().error(
      { event: "readiness_failed", error: reduceLogArg(error) },
      "Readiness check failed",
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}
