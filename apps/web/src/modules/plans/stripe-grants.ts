import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { planDatabaseTime } from "./grant-lock";
import { activeGrantAt } from "./resolver";

/** Reserved for Stripe webhook writes. Account IDs use UUID version 7. */
export const STRIPE_SYSTEM_ACTOR_ID = "00000000-0000-4000-8000-000000000000";

/** The caller must hold the per-user plan grant lock in this transaction. */
export async function reconcileStripeGrant(tx: Prisma.TransactionClient, userId: string) {
  const givesPro = (await tx.billingSubscription.count({ where: { userId, givesPro: true } })) > 0;
  const now = await planDatabaseTime(tx);
  const grants = await tx.planGrant.findMany({
    where: { userId, source: "STRIPE", ...activeGrantAt(now) },
    select: { id: true, endsAt: true, plan: true },
  });
  if (givesPro) {
    if (grants.some((grant) => grant.plan === "PRO" && grant.endsAt === null)) return;
    const grant = await tx.planGrant.create({
      data: {
        userId,
        plan: "PRO",
        source: "STRIPE",
        startsAt: now,
        endsAt: null,
        grantedBy: STRIPE_SYSTEM_ACTOR_ID,
        reason: "Stripe subscription",
        createdAt: now,
        updatedAt: now,
      },
    });
    await tx.platformAuditEvent.createMany({
      data: {
        action: "PLAN_GRANTED",
        actorId: STRIPE_SYSTEM_ACTOR_ID,
        targetUserId: userId,
        grantId: grant.id,
        createdAt: now,
      },
    });
    return;
  }

  for (const grant of grants) {
    await tx.planGrant.update({
      where: { id: grant.id, userId, source: "STRIPE" },
      data: { revokedAt: now, revokedBy: STRIPE_SYSTEM_ACTOR_ID, updatedAt: now },
    });
    await tx.platformAuditEvent.createMany({
      data: {
        action: "PLAN_REVOKED",
        actorId: STRIPE_SYSTEM_ACTOR_ID,
        targetUserId: userId,
        grantId: grant.id,
        createdAt: now,
      },
    });
  }
}
