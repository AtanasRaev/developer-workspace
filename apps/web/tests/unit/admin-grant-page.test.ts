import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AdminUserPage from "@/app/(app)/admin/users/[userId]/page";
import { getAdminUserGrantHistory } from "@/modules/plans/admin";
import { STRIPE_SYSTEM_ACTOR_ID } from "@/modules/plans/stripe-grants";

vi.mock("@/app/(app)/admin/require-admin-page", () => ({
  requireAdminPage: vi.fn(async () => {}),
}));
vi.mock("@/modules/plans/admin", () => ({ getAdminUserGrantHistory: vi.fn() }));
vi.mock("@/app/(app)/admin/plan-form", () => ({
  PlanForm: ({ grantId }: { grantId?: string }) =>
    createElement("button", { type: "button" }, grantId ? `Revoke ${grantId}` : "Grant plan"),
}));

it("labels Stripe and admin grants and offers revocation only for active admin grants", async () => {
  const userId = "00000000-0000-4000-8000-000000000001";
  const adminId = "00000000-0000-4000-8000-000000000002";
  const stripeId = "00000000-0000-4000-8000-000000000003";
  const adminGrantId = "00000000-0000-4000-8000-000000000004";
  const revokedStripeId = "00000000-0000-4000-8000-000000000005";
  const now = new Date("2026-12-18T12:00:00Z");
  const base = {
    userId,
    plan: "PRO" as const,
    startsAt: now,
    endsAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: now,
    updatedAt: now,
    active: true,
  };
  vi.mocked(getAdminUserGrantHistory).mockResolvedValue({
    data: {
      user: {
        id: userId,
        name: "Fixture",
        email: "fixture@example.test",
        role: "USER",
        effectivePlan: { plan: "PRO", grantId: stripeId, endsAt: null },
        createdAt: now.toISOString(),
      },
      grants: [
        {
          ...base,
          id: stripeId,
          source: "STRIPE",
          grantedBy: STRIPE_SYSTEM_ACTOR_ID,
          reason: "Stripe subscription",
        },
        {
          ...base,
          id: adminGrantId,
          source: "ADMIN_GRANT",
          grantedBy: adminId,
          reason: "Admin fixture",
        },
        {
          ...base,
          id: revokedStripeId,
          source: "STRIPE",
          grantedBy: STRIPE_SYSTEM_ACTOR_ID,
          reason: "Stripe subscription",
          revokedBy: STRIPE_SYSTEM_ACTOR_ID,
          revokedAt: now,
          active: false,
        },
      ],
    },
    pagination: { nextCursor: null },
  });
  const html = renderToStaticMarkup(
    await AdminUserPage({ params: Promise.resolve({ userId }), searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain("<dd>STRIPE</dd>");
  expect(html).toContain("<dd>ADMIN_GRANT</dd>");
  expect(html.match(/<dd>Stripe<\/dd>/g)).toHaveLength(3);
  expect(html).not.toContain(STRIPE_SYSTEM_ACTOR_ID);
  expect(html).toContain(`Revoke ${adminGrantId}`);
  expect(html).not.toContain(`Revoke ${stripeId}`);
  expect(html).not.toContain(`Revoke ${revokedStripeId}`);
});
