import "server-only";
import {
  type AdminUserItem,
  type CreatePlanGrantInput,
  DEFAULT_PAGE_LIMIT,
  type ListAdminUsersQuery,
  type ListPlanGrantsQuery,
  type PlanGrantItem,
} from "@devws/contracts";
import type { PlanGrant, Prisma, User } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  activeGrantAt,
  currentGrantOrder,
  effectivePlanOf,
  resolveEffectivePlan,
  findActiveGrant,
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
    ...grant,
    startsAt: grant.startsAt.toISOString(),
    endsAt: grant.endsAt?.toISOString() ?? null,
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    createdAt: grant.createdAt.toISOString(),
    updatedAt: grant.updatedAt.toISOString(),
  };
}

function pagination(rows: { id: string }[], limit: number) {
  return { nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]!.id) : null };
}

export async function listAdminUsers(query: ListAdminUsersQuery, now = new Date(), db = getDb()) {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const after = query.cursor ? decodeCursor(query.cursor) : undefined;
  const escapedPrefix = (query.emailPrefix ?? "").replace(/[\\%_]/g, "\\$&");
  const prefix = escapedPrefix ? `${escapedPrefix}%` : null;
  const users = await db.$queryRaw<UserFields[]>`
    SELECT id, name, email, "platformRole", "createdAt"
    FROM "User"
    WHERE (${after ?? null}::uuid IS NULL OR id > ${after ?? null}::uuid)
      AND (${prefix}::text IS NULL OR lower(email) LIKE lower(${prefix}::text))
    ORDER BY id
    LIMIT ${limit + 1}
  `;
  const page = users.slice(0, limit);
  const grants = await db.planGrant.findMany({
    where: { userId: { in: page.map(({ id }) => id) }, ...activeGrantAt(now) },
    orderBy: currentGrantOrder,
    distinct: ["userId"],
    select: { userId: true, id: true, plan: true, endsAt: true },
  });
  const byUser = new Map(grants.map((grant) => [grant.userId, grant]));
  return {
    data: page.map((user) => userItem(user, effectivePlanOf(byUser.get(user.id) ?? null))),
    pagination: pagination(users, limit),
  };
}

export async function getAdminUserGrants(
  userId: string,
  query: ListPlanGrantsQuery,
  now = new Date(),
  db = getDb(),
) {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const after = query.cursor ? decodeCursor(query.cursor) : undefined;
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, platformRole: true, createdAt: true },
  });
  if (!user) throw new ApiError("NOT_FOUND");
  const [effectivePlan, grants] = await Promise.all([
    resolveEffectivePlan(userId, now, db),
    db.planGrant.findMany({
      where: { userId, id: { lt: after } },
      orderBy: { id: "desc" },
      take: limit + 1,
    }),
  ]);
  return {
    data: { user: userItem(user, effectivePlan), grants: grants.slice(0, limit).map(grantItem) },
    pagination: pagination(grants, limit),
  };
}

/** Hold the actor's current role through the write. Serialize all grant changes for the target. */
async function lockGrantWrite(tx: Prisma.TransactionClient, actorId: string, userId: string) {
  const [actor] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE id = ${actorId}::uuid AND "platformRole" = 'ADMIN' FOR SHARE
  `;
  if (!actor) throw new ApiError("NOT_FOUND");
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('plan-grant:' || (${userId}::uuid)::text, 0))
  `;
}

async function databaseTime(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<
    [{ now: Date }]
  >`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
  return row.now;
}

export async function grantPlan(actorId: string, userId: string, input: CreatePlanGrantInput) {
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  return getDb().$transaction(async (tx) => {
    await lockGrantWrite(tx, actorId, userId);
    const target = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!target) throw new ApiError("NOT_FOUND");
    const now = await databaseTime(tx);
    if (endsAt && (!Number.isFinite(endsAt.getTime()) || endsAt <= now)) {
      throw new ApiError("VALIDATION_ERROR", {
        details: [{ path: ["endsAt"], code: "must_be_future" }],
      });
    }
    const current = await findActiveGrant(target.id, now, tx);
    if (current) {
      if (
        current.source === "ADMIN_GRANT" &&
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
    if (grant.revokedAt) return grantItem(grant);
    if (grant.source !== "ADMIN_GRANT") throw new ApiError("CONFLICT");
    const now = await databaseTime(tx);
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
