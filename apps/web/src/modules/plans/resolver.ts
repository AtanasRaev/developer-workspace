import "server-only";
import type { EffectivePlan, Plan } from "@devws/contracts";
import { Prisma, type PlanGrantSource } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";

export const currentGrantOrder = [
  { plan: "desc" },
  { startsAt: "desc" },
  { id: "desc" },
] satisfies Prisma.PlanGrantOrderByWithRelationInput[];

export function activeGrantAt(now: Date): Prisma.PlanGrantWhereInput {
  return {
    revokedAt: null,
    startsAt: { lte: now },
    OR: [{ endsAt: null }, { endsAt: { gt: now } }],
  };
}

export function effectivePlanOf(
  grant: { id: string; plan: Plan; endsAt: Date | null } | null,
): EffectivePlan {
  return grant
    ? { plan: grant.plan, grantId: grant.id, endsAt: grant.endsAt?.toISOString() ?? null }
    : { plan: "FREE", grantId: null, endsAt: null };
}

export function findActiveGrant(
  userId: string,
  now: Date,
  db: Pick<Prisma.TransactionClient, "planGrant">,
  source?: PlanGrantSource,
) {
  return db.planGrant.findFirst({
    where: { userId, ...activeGrantAt(now), ...(source ? { source } : {}) },
    orderBy: currentGrantOrder,
  });
}

export async function resolveEffectivePlan(userId: string, now: Date, db = getDb()) {
  return effectivePlanOf(await findActiveGrant(userId, now, db));
}

/** Select the current grant for one user. Use PostgreSQL time in each read. */
export function currentGrantForUser(userId: Prisma.Sql) {
  return Prisma.sql`
    SELECT id, plan, "endsAt", source
    FROM "PlanGrant"
    WHERE "userId" = ${userId}
      AND "revokedAt" IS NULL
      AND "startsAt" <= now()
      AND ("endsAt" IS NULL OR "endsAt" > now())
    ORDER BY plan DESC, "startsAt" DESC, id DESC
    LIMIT 1
  `;
}

export async function resolveCurrentGrant(
  userId: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = getDb(),
) {
  const [grant] = await db.$queryRaw<
    { id: string; plan: Plan; endsAt: Date | null; source: PlanGrantSource }[]
  >(currentGrantForUser(Prisma.sql`${userId}::uuid`));
  return grant ?? null;
}

export async function resolveCurrentPlan(
  userId: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = getDb(),
) {
  return effectivePlanOf(await resolveCurrentGrant(userId, db));
}
