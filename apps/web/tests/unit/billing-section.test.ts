import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BillingSection } from "@/components/app/billing-section";
import type { AccountBilling } from "@/modules/billing/account";
import { billingErrorMessage } from "@/modules/billing/presentation";

const free: AccountBilling = {
  enabled: true,
  plan: { plan: "FREE", grantId: null, endsAt: null },
  source: null,
  hasCustomer: false,
  subscription: null,
};
const pro: AccountBilling = {
  ...free,
  plan: { plan: "PRO", grantId: "00000000-0000-4000-8000-000000000001", endsAt: null },
  source: "ADMIN_GRANT",
};
const stripe: AccountBilling = {
  ...pro,
  source: "STRIPE",
  hasCustomer: true,
  subscription: { status: "trialing", currentPeriodEnd: "2027-01-15T12:30:00.000Z" },
};

function render(billing: AccountBilling, checkoutReturn?: string | string[]) {
  return renderToStaticMarkup(createElement(BillingSection, { billing, checkoutReturn }));
}

it("identifies test billing and disabled billing without a renewal estimate", () => {
  expect(render(stripe)).toContain("Test mode");
  expect(render(stripe)).not.toContain("Renewal");
  const disabled = render({ ...free, enabled: false });
  expect(disabled).toContain("Production billing is off.");
  expect(disabled).not.toContain("Test mode");
});

it("keeps billing controls disabled until the browser hydrates", () => {
  const html = render({ ...free, hasCustomer: true });
  expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
});

it.each([
  [free, true, false],
  [{ ...free, hasCustomer: true }, true, true],
  [pro, false, false],
  [{ ...pro, hasCustomer: true }, false, true],
  [stripe, false, true],
  [{ ...free, enabled: false }, false, false],
  [{ ...free, enabled: false, hasCustomer: true }, false, false],
  [{ ...stripe, enabled: false }, false, false],
] as const)("shows the appropriate billing action buttons for %j", (billing, upgrade, manage) => {
  const html = render(billing);
  expect(html.includes("Upgrade to Pro")).toBe(upgrade);
  expect(html.includes("Manage billing")).toBe(manage);
});

it("shows the effective plan source and saved Stripe subscription details", () => {
  expect(render(free)).toContain("Free plan");
  expect(render(pro)).toContain("Admin grant");
  const html = render(stripe);
  expect(html).toContain("Stripe subscription");
  expect(html).toContain("Trialing");
  expect(html).toContain('dateTime="2027-01-15T12:30:00.000Z"');
  expect(html).toContain("2027-01-15 12:30 UTC");
  expect(
    render({
      ...free,
      hasCustomer: true,
      subscription: { status: "past_due", currentPeriodEnd: null },
    }),
  ).toContain("Past due");
});

it("shows return notices without changing the saved plan or implying checkout is available when disabled", () => {
  const success = render(free, "success");
  expect(success).toContain("Your plan updates when Stripe confirms your subscription.");
  expect(success).toContain("Free plan");
  expect(render(free, "cancelled")).toContain("Checkout was canceled.");
  for (const value of ["unknown", ["success", "cancelled"]]) {
    expect(render(free, value)).not.toContain('role="status"');
  }
  expect(render({ ...free, enabled: false }, "success")).not.toContain('role="status"');
});

it.each([
  [409, "You already have Pro. Refresh the page to see your current plan."],
  [429, "Too many billing requests. Wait a minute and try again."],
  [502, "We could not connect to Stripe. Try again later."],
  [503, "Billing is unavailable right now. Try again later."],
  [0, "We could not open billing. Try again."],
])("shows a fixed user message for status %s", (status, message) => {
  expect(billingErrorMessage(status)).toBe(message);
});
