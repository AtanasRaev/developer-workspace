import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireAuth } from "@/modules/workspaces/authorization";

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const account = await getDb().user.findUnique({
    where: { id: userId },
    select: { platformRole: true },
  });
  return account?.platformRole === "ADMIN";
}

export async function authenticatePlatformAdmin(request: Request) {
  if (request.headers.has("authorization") || !request.headers.has("cookie")) {
    throw new ApiError("NOT_FOUND");
  }
  try {
    const principal = await requireAuth(request.headers, { refresh: false });
    if (await isPlatformAdmin(principal.userId)) return principal;
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "UNAUTHENTICATED") throw error;
  }
  throw new ApiError("NOT_FOUND");
}

export async function authorizePlatformAdmin(request: Request): Promise<void> {
  await authenticatePlatformAdmin(request);
}
