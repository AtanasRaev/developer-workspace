import "server-only";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { uuidv7 } from "@/lib/uuidv7";

/** Partial unique index: one PERSONAL workspace per owner (manual constraint, docs/database.md). */
export const PERSONAL_WORKSPACE_INDEX = "workspace_one_personal_per_owner";

/** Number of transaction attempts when concurrent calls create the personal workspace. */
export const MAX_ATTEMPTS = 3;

/**
 * Makes sure that the user has a complete personal workspace setup:
 * one PERSONAL workspace, an OWNER membership in it and a UserPreferences row.
 * The function is idempotent and repairs missing rows.
 *
 * Each attempt is one interactive transaction. When a concurrent call creates the
 * personal workspace first (unique violation on PERSONAL_WORKSPACE_INDEX), the function
 * runs the complete transaction again. All other errors are thrown immediately.
 */
export async function ensurePersonalWorkspace(
  userId: string,
  db: PrismaClient = getDb(),
): Promise<{ workspaceId: string }> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const [user] = await tx.$queryRaw<{ emailVerified: boolean }[]>`
          SELECT "emailVerified" FROM "User" WHERE id = ${userId}::uuid FOR SHARE
        `;
        if (!user?.emailVerified) throw new ApiError("UNAUTHENTICATED");
        const existing = await tx.workspace.findFirst({
          where: { ownerId: userId, type: "PERSONAL" },
          select: { id: true },
        });
        let workspaceId = existing?.id;
        if (!workspaceId) {
          const id = uuidv7();
          await tx.workspace.create({
            data: { id, name: "Personal", slug: `p-${id}`, type: "PERSONAL", ownerId: userId },
          });
          workspaceId = id;
        }

        // Ownership invariant: the owner always has an OWNER membership.
        await tx.workspaceMember.createMany({
          data: [{ workspaceId, userId, role: "OWNER" }],
          skipDuplicates: true,
        });
        await tx.workspaceMember.updateMany({
          where: { workspaceId, userId, role: { not: "OWNER" } },
          data: { role: "OWNER" },
        });

        // The database defaults set the timezone (UTC) and the currency (EUR).
        await tx.userPreferences.createMany({ data: [{ userId }], skipDuplicates: true });

        return { workspaceId };
      });
    } catch (error) {
      if (!isUniqueViolation(error, PERSONAL_WORKSPACE_INDEX)) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Returns true if the user has a complete personal workspace setup: a UserPreferences row and a
 * PERSONAL workspace that the user owns, with an OWNER membership of the user. It is one read-only
 * query, so `requireAuth()` can check each request cheaply and repair only when necessary.
 */
export async function hasCompletePersonalSetup(
  userId: string,
  db: PrismaClient = getDb(),
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "UserPreferences" WHERE "userId" = ${userId}::uuid)
       AND EXISTS (
         SELECT 1 FROM "Workspace" w
         JOIN "WorkspaceMember" m ON m."workspaceId" = w."id" AND m."userId" = w."ownerId"
         WHERE w."ownerId" = ${userId}::uuid AND w."type" = 'PERSONAL' AND m."role" = 'OWNER'
       ) AS ok`;
  return row?.ok === true;
}

function errorCode(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code;
  }
  if (error instanceof Error) {
    return error.name;
  }
  return "UnknownError";
}

/**
 * Runs the personal workspace bootstrap from an authentication hook. It never throws.
 * On failure it logs one fixed message with the error code only (no error message, no stack).
 * Only the `/api/auth` hooks call it. That route sets the request ID but no user ID, so the log
 * line has the request ID and no user ID.
 */
export async function bootstrapInAuthHook(
  userId: string,
  ensure: (userId: string) => Promise<unknown> = ensurePersonalWorkspace,
): Promise<void> {
  try {
    await ensure(userId);
  } catch (error) {
    getLogger().error(
      { event: "bootstrap_failed", code: errorCode(error) },
      "Personal workspace bootstrap failed.",
    );
  }
}
