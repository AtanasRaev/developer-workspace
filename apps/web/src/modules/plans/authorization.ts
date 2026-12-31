import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { getLogger, reduceLogArg } from "@/lib/logger";
import { requireAuth } from "@/modules/workspaces/authorization";

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const account = await getDb().user.findUnique({
    where: { id: userId },
    select: { platformRole: true },
  });
  return account?.platformRole === "ADMIN";
}

/** Holds the current platform role through an admin write. */
export async function lockPlatformAdmin(tx: Prisma.TransactionClient, actorId: string) {
  const [actor] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE id = ${actorId}::uuid AND "platformRole" = 'ADMIN' FOR SHARE
  `;
  if (!actor) throw new ApiError("NOT_FOUND");
}

export async function readPlatformAdmin(request: Request, options?: { readOnly: true }) {
  if (!request.headers.has("cookie")) return null;
  try {
    const principal = await requireAuth(request.headers, options ?? { refresh: false });
    if (await isPlatformAdmin(principal.userId)) return principal;
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "UNAUTHENTICATED") {
      getLogger().error(
        { event: "platform.access_failed", error: reduceLogArg(error) },
        "Platform access check failed",
      );
    }
  }
  return null;
}

export function readApiPlatformAdmin(request: Request, options?: { readOnly: true }) {
  if (request.headers.has("authorization")) return Promise.resolve(null);
  return readPlatformAdmin(request, options);
}

export async function authorizePlatformAdmin(request: Request) {
  return (await readApiPlatformAdmin(request)) !== null;
}

export async function checkUnknownPlatformRoute(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/v1/admin" || pathname.startsWith("/api/v1/admin/")) {
    await readApiPlatformAdmin(request);
  }
}
