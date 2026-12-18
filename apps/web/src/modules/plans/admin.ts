import "server-only";
import {
  type AdminUserItem,
  type CreatePlanGrantInput,
  DEFAULT_PAGE_LIMIT,
  Plan,
  PlanGrantSource,
  type ListAdminUsersQuery,
  type ListPlanGrantsQuery,
  type PlanGrantItem,
} from "@devws/contracts";
import { z } from "zod";
import { type PlanGrant, Prisma, type User } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { lockPlatformAdmin } from "./authorization";
import { lockPlanGrants, planDatabaseTime } from "./grant-lock";
import {
  currentGrantForUser,
  effectivePlanOf,
  findActiveGrant,
  resolveCurrentPlan,
} from "./resolver";

type UserFields = Pick<User, "id" | "name" | "email" | "createdAt" | "platformRole">;

function userItem(
  { id, name, email, platformRole, createdAt }: UserFields,
  effectivePlan: AdminUserItem["effectivePlan"],
): AdminUserItem {
  return { id, name, email, role: platformRole, effectivePlan, createdAt: createdAt.toISOString() };
}

function grantItem(grant: PlanGrant): PlanGrantItem {
  return {
    id: grant.id,
    userId: grant.userId,
    plan: grant.plan,
    source: PlanGrantSource.parse(grant.source),
    startsAt: grant.startsAt.toISOString(),
    endsAt: grant.endsAt?.toISOString() ?? null,
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    revokedBy: grant.revokedBy,
    grantedBy: grant.grantedBy,
    reason: grant.reason,
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
  };
}

const historyCursor = z.tuple([z.iso.datetime({ precision: 3 }), z.uuid()]);

function encodeHistoryCursor({ startsAt, id }: Pick<PlanGrant, "startsAt" | "id">) {
  return encodeCursor(`${startsAt.toISOString()}|${id}`);
}

function decodeHistoryCursor(cursor: string) {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const parsed = historyCursor.safeParse(decoded.split("|"));
  if (parsed.success) {
    const [timestamp, id] = parsed.data;
    const startsAt = new Date(timestamp);
    if (
      Number.isFinite(+startsAt) &&
      id === id.toLowerCase() &&
      encodeHistoryCursor({ startsAt, id }) === cursor
    ) {
      return { startsAt, id };
    }
  }
  throw new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
}

type AdminListRow = UserFields & {
  grantId: string | null;
  plan: Plan | null;
  endsAt: Date | null;
};

export async function listAdminUsers(query: ListAdminUsersQuery, db = getDb()) {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const after = query.cursor ? decodeCursor(query.cursor) : undefined;
  const escapedPrefix = (query.emailPrefix ?? "").replace(/[\\%_]/g, "\\$&");
  const prefix = escapedPrefix ? `${escapedPrefix}%` : null;
  const users = await db.$queryRaw<AdminListRow[]>`
    SELECT u.*, g.id AS "grantId", g.plan, g."endsAt"
    FROM (
      SELECT id, name, email, "platformRole", "createdAt"
      FROM "User"
      WHERE (${after ?? null}::uuid IS NULL OR id > ${after ?? null}::uuid)
        AND (${prefix}::text IS NULL OR lower(email) LIKE lower(${prefix}::text))
      ORDER BY id
      LIMIT ${limit + 1}
    ) AS u
    LEFT JOIN LATERAL (${currentGrantForUser(Prisma.sql`u.id`)}) AS g ON true
    ORDER BY u.id
  `;
  return {
    data: users.slice(0, limit).map((user) => {
      const { grantId, plan, endsAt } = user;
      return userItem(
        user,
        effectivePlanOf(grantId && plan ? { id: grantId, plan, endsAt } : null),
      );
    }),
    pagination: { nextCursor: users.length > limit ? encodeCursor(users[limit - 1]!.id) : null },
  };
}

/** Read the page history from one snapshot. The REST API requests admin grants only. */
export async function getAdminUserGrantHistory(
  userId: string,
  query: ListPlanGrantsQuery,
  db = getDb(),
  source?: "ADMIN_GRANT",
) {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const after = query.cursor ? decodeHistoryCursor(query.cursor) : undefined;
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, platformRole: true, createdAt: true },
      });
      if (!user) throw new ApiError("NOT_FOUND");
      const effectivePlan = await resolveCurrentPlan(user.id, tx);
      const grants = await tx.$queryRaw<(PlanGrant & { active: boolean })[]>`
      SELECT *, ("revokedAt" IS NULL AND "startsAt" <= now()
        AND ("endsAt" IS NULL OR "endsAt" > now())) AS active
      FROM "PlanGrant"
      WHERE "userId" = ${userId}::uuid
      ${source ? Prisma.sql`AND source = ${source}::"PlanGrantSource"` : Prisma.empty}
      ${after ? Prisma.sql`AND ("startsAt", id) < (${after.startsAt}::timestamptz, ${after.id}::uuid)` : Prisma.empty}
      ORDER BY "startsAt" DESC, id DESC
      LIMIT ${limit + 1}
    `;
      return {
        data: {
          user: userItem(user, effectivePlan),
          grants: grants.slice(0, limit),
        },
        pagination: {
          nextCursor: grants.length > limit ? encodeHistoryCursor(grants[limit - 1]!) : null,
        },
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function getAdminUserGrants(userId: string, query: ListPlanGrantsQuery, db = getDb()) {
  const { data, pagination } = await getAdminUserGrantHistory(userId, query, db, "ADMIN_GRANT");
  return { data: { user: data.user, grants: data.grants.map(grantItem) }, pagination };
}

/** Hold the actor's current role through the write. Serialize all grant changes for the target. */
async function lockGrantWrite(tx: Prisma.TransactionClient, actorId: string, userId: string) {
  await lockPlatformAdmin(tx, actorId);
  await lockPlanGrants(tx, userId);
}

export async function grantPlan(actorId: string, userId: string, input: CreatePlanGrantInput) {
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  return getDb().$transaction(async (tx) => {
    await lockGrantWrite(tx, actorId, userId);
    const target = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!target) throw new ApiError("NOT_FOUND");
    const now = await planDatabaseTime(tx);
    if (endsAt && (!Number.isFinite(endsAt.getTime()) || endsAt <= now)) {
      throw new ApiError("VALIDATION_ERROR", {
        details: [{ path: ["endsAt"], code: "must_be_future" }],
      });
    }
    const current = await findActiveGrant(target.id, now, tx, "ADMIN_GRANT");
    if (current) {
      if (
        current.plan === input.plan &&
        current.endsAt?.getTime() === endsAt?.getTime() &&
        current.reason === input.reason
      ) {
        return grantItem(current);
      }
      throw new ApiError("CONFLICT");
    }
    const grant = await tx.planGrant.create({
      data: {
        userId: target.id,
        plan: input.plan,
        startsAt: now,
        createdAt: now,
        updatedAt: now,
        endsAt,
        reason: input.reason,
        source: "ADMIN_GRANT",
        grantedBy: actorId,
      },
    });
    await tx.platformAuditEvent.createMany({
      data: {
        actorId,
        targetUserId: target.id,
        action: "PLAN_GRANTED",
        grantId: grant.id,
        createdAt: now,
      },
    });
    return grantItem(grant);
  });
}

export async function revokePlan(actorId: string, userId: string, grantId: string) {
  return getDb().$transaction(async (tx) => {
    await lockGrantWrite(tx, actorId, userId);
    const grant = await tx.planGrant.findUnique({ where: { id: grantId, userId } });
    if (!grant) throw new ApiError("NOT_FOUND");
    if (grant.source !== "ADMIN_GRANT") throw new ApiError("CONFLICT");
    if (grant.revokedAt) return grantItem(grant);
    const now = await planDatabaseTime(tx);
    const revoked = await tx.planGrant.update({
      where: { id: grant.id },
      data: { revokedAt: now, revokedBy: actorId, updatedAt: now },
    });
    await tx.platformAuditEvent.createMany({
      data: {
        actorId,
        targetUserId: grant.userId,
        action: "PLAN_REVOKED",
        grantId: grant.id,
        createdAt: now,
      },
    });
    return grantItem(revoked);
  });
}
