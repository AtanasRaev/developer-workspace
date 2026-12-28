import "server-only";
import { cache } from "react";
import { MeResponse, type ChangePreferences } from "@devws/contracts";
import type { PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { localCalendar } from "@/lib/calendar-range";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { lockAccount } from "./account-lock";

/**
 * Returns the user and the preferences of the principal. `requireAuth()` makes sure that the
 * preferences exist, so a missing row is an internal error.
 */
export async function getMe(
  principal: Principal,
  db: Pick<PrismaClient, "user"> = getDb(),
): Promise<MeResponse> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: principal.userId },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      createdAt: true,
      preferences: { select: { timezone: true, currency: true, appearance: true } },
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
    preferences: MeResponse.shape.preferences.parse(user.preferences),
  };
}

export async function changeDisplayName(principal: Principal, name: string) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(async (db) => {
    await lockAccount(db, principal.userId);
    const { user } = await getMe(principal, db);
    if (user.name === name) return user;
    await db.user.update({
      where: { id: principal.userId },
      data: { name },
      select: { id: true },
    });
    return { ...user, name };
  });
}

export async function changePreferences(principal: Principal, input: ChangePreferences) {
  const db = getDb();
  const { timezone } = input;
  if (timezone !== undefined) {
    if (/^SystemV\//i.test(timezone)) throw new ApiError("VALIDATION_ERROR");
    const { local, timeZoneFallback } = localCalendar(new Date(), timezone);
    if (timeZoneFallback || local.timeZoneId !== timezone) throw new ApiError("VALIDATION_ERROR");

    // Parse one named zone with the database time zone files, without scanning pg_timezone_names.
    const [zone] = await db.$queryRaw<[{ valid: boolean }]>`
      SELECT pg_input_is_valid('2000-01-01 12:00:00 ' || ${timezone}::text, 'timestamptz') AS valid
    `;
    if (!zone.valid) throw new ApiError("VALIDATION_ERROR");
  }
  return db.userPreferences.update({
    where: { userId: principal.userId },
    data: input,
    select: { timezone: true, currency: true, appearance: true },
  });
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
