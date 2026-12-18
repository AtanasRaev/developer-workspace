import { expect, it, vi } from "vitest";
import { PLAN_CATALOG } from "@/modules/plans/catalog";
import { activeGrantAt, currentGrantOrder, resolveEffectivePlan } from "@/modules/plans/resolver";

const now = new Date("2026-12-17T15:00:00Z");
const before = new Date(+now - 1);
const after = new Date(+now + 1);
const planGrant = (
  startsAt: Date,
  options: { revokedAt?: Date; endsAt?: Date; plan?: "FREE" | "PRO"; id?: string } = {},
) => ({
  startsAt,
  revokedAt: options.revokedAt ?? null,
  endsAt: options.endsAt ?? null,
  plan: options.plan ?? "PRO",
  id: options.id ?? "00000000-0000-4000-8000-000000000001",
});

type Grant = ReturnType<typeof planGrant>;

function fixture(rows: Grant[]) {
  // Model the database predicate and ordering. The integration suite runs the real query.
  const findMany = vi.fn(
    async ({
      where,
      orderBy,
    }: {
      where: ReturnType<typeof activeGrantAt>;
      orderBy: typeof currentGrantOrder;
    }) => {
      expect(orderBy).toEqual([{ plan: "desc" }, { startsAt: "desc" }, { id: "desc" }]);
      const start = where.startsAt as { lte: Date };
      const end = where.OR?.[1]?.endsAt as { gt: Date };
      return rows
        .filter(
          (row) =>
            row.revokedAt === where.revokedAt &&
            row.startsAt <= start.lte &&
            (row.endsAt === where.OR?.[0]?.endsAt || (row.endsAt !== null && row.endsAt > end.gt)),
        )
        .sort(
          (a, b) =>
            b.plan.localeCompare(a.plan) || +b.startsAt - +a.startsAt || b.id.localeCompare(a.id),
        );
    },
  );
  return {
    findMany,
    db: { planGrant: { findMany } } as unknown as NonNullable<
      Parameters<typeof resolveEffectivePlan>[2]
    >,
  };
}

it.each([
  ["no rows", []],
  ["future start", [planGrant(after)]],
  ["expired exactly now", [planGrant(before, { endsAt: now })]],
  ["revoked", [planGrant(before, { revokedAt: before })]],
])("resolves Free for %s", async (_label, grants) => {
  const { db } = fixture(grants);
  expect(await resolveEffectivePlan("user-id", now, db)).toEqual({
    plan: "FREE",
    endsAt: null,
    grantId: null,
  });
});

it("includes the exact start and the millisecond before expiry", async () => {
  const row = planGrant(now, { endsAt: after });
  const { db, findMany } = fixture([row]);
  expect(await resolveEffectivePlan("user-id", now, db)).toEqual({
    plan: "PRO",
    endsAt: after.toISOString(),
    grantId: row.id,
  });
  expect(findMany.mock.calls[0]?.[0].where).toHaveProperty("userId", "user-id");
});

it("gives an active Pro grant priority over a later Free grant", async () => {
  const pro = planGrant(before);
  const free = planGrant(now, { id: "00000000-0000-4000-8000-000000000002", plan: "FREE" });
  const { db } = fixture([pro, free]);
  expect(await resolveEffectivePlan("user-id", now, db)).toEqual({
    plan: "PRO",
    endsAt: null,
    grantId: pro.id,
  });
});

it("takes the latest active grant for the highest plan and breaks ties by ID", async () => {
  const latest = planGrant(now, { id: "00000000-0000-4000-8000-000000000002" });
  const { db } = fixture([planGrant(before), planGrant(now), latest]);
  expect(await resolveEffectivePlan("user-id", now, db)).toEqual({
    plan: "PRO",
    endsAt: null,
    grantId: latest.id,
  });
});

it.each([null, new Date(+after + 1000)])(
  "uses the end of all active Pro grants (%s), with the latest grant ID",
  async (olderEnd) => {
    const older = planGrant(before, { ...(olderEnd ? { endsAt: olderEnd } : {}) });
    const latest = planGrant(now, {
      id: "00000000-0000-4000-8000-000000000002",
      endsAt: after,
    });
    const { db } = fixture([older, latest]);
    expect(await resolveEffectivePlan("user-id", now, db)).toEqual({
      plan: "PRO",
      endsAt: olderEnd?.toISOString() ?? null,
      grantId: latest.id,
    });
  },
);

it("gives Pro the same entitlements and limits as Free", () => {
  expect(PLAN_CATALOG.PRO.entitlements).toEqual(PLAN_CATALOG.FREE.entitlements);
  expect(PLAN_CATALOG.PRO.limits).toEqual(PLAN_CATALOG.FREE.limits);
});
