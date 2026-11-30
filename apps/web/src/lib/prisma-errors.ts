import "server-only";
import { Prisma } from "@/generated/prisma/client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Returns true when `error` is a Prisma unique constraint violation (P2002) on the
 * database constraint or index `constraint`.
 *
 * With a driver adapter (Prisma 7 + @prisma/adapter-pg), P2002 has no `meta.target`.
 * The constraint name is in `meta.driverAdapterError.cause.constraint.index`. This applies
 * to unique indexes, partial unique indexes and primary keys, also inside interactive
 * transactions (verified in tests/integration/prisma-errors.test.ts).
 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const adapterError = isRecord(error.meta) ? error.meta.driverAdapterError : undefined;
  const cause = isRecord(adapterError) ? adapterError.cause : undefined;
  if (!isRecord(cause) || cause.kind !== "UniqueConstraintViolation") {
    return false;
  }
  const target = cause.constraint;
  return isRecord(target) && target.index === constraint;
}
