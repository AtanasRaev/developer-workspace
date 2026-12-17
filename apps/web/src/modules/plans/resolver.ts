import "server-only";
import type { EffectivePlan, Plan } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";

export const currentGrantOrder = [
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
) {
  return db.planGrant.findFirst({
    where: { userId, ...activeGrantAt(now) },
    orderBy: currentGrantOrder,
  });
}

export async function resolveEffectivePlan(userId: string, now: Date, db = getDb()) {
  return effectivePlanOf(await findActiveGrant(userId, now, db));
}
