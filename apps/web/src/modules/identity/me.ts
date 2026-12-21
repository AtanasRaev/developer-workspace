import "server-only";
import { cache } from "react";
import type { MeResponse } from "@devws/contracts";
import type { PrismaClient } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";

/**
 * Returns the user and the preferences of the principal. `requireAuth()` makes sure that the
 * preferences exist, so a missing row is an internal error.
 */
export async function getMe(principal: Principal, db: PrismaClient = getDb()): Promise<MeResponse> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: principal.userId },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      createdAt: true,
      preferences: { select: { timezone: true, currency: true } },
    },
  });
  if (!user.preferences) {
    throw new Error("User preferences are missing.");
  }
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      createdAt: user.createdAt.toISOString(),
    },
    preferences: { timezone: user.preferences.timezone, currency: user.preferences.currency },
  };
}

/** Server components share the profile read within one render. */
export const getPageMe = cache(getMe);

/** Reads the name for the signed-in layout without requiring Personal setup. */
export async function getUserName(
  principal: Principal,
  db: PrismaClient = getDb(),
): Promise<string> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: principal.userId },
    select: { name: true },
  });
  return user.name;
}
