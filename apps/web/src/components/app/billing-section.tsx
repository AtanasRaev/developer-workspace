import { BillingActions } from "@/components/app/billing-actions";
import type { AccountBilling } from "@/modules/billing/account";
import { subscriptionStatusLabel } from "@/modules/billing/presentation";
import { PLAN_CATALOG } from "@/modules/plans/catalog";

function DateTime({ value }: { value: string }) {
  return <time dateTime={value}>{value.slice(0, 16).replace("T", " ")} UTC</time>;
}

export function BillingSection({
  billing,
  checkoutReturn,
}: {
  billing: AccountBilling;
  checkoutReturn?: string | string[];
}) {
  const { plan, source, subscription, enabled, hasCustomer } = billing;
  const showUpgrade = enabled && plan.plan !== "PRO";
  const showManage = enabled && hasCustomer;

  return (
    <section aria-labelledby="billing-heading" className="grid gap-3">
      <h2 id="billing-heading" className="text-lg font-semibold">
        Billing
      </h2>
      <dl className="grid gap-1 wrap-anywhere">
        <dt className="font-medium">Plan</dt>
        <dd>
          {PLAN_CATALOG[plan.plan].label}
          {plan.endsAt ? (
            <>
              {" "}
              until <DateTime value={plan.endsAt} />
            </>
          ) : source === "ADMIN_GRANT" ? (
            " · No end date"
          ) : null}
        </dd>
        <dt className="font-medium">Source</dt>
        <dd>
          {source === "STRIPE"
            ? "Stripe subscription"
            : source === "ADMIN_GRANT"
              ? "Admin grant"
              : "Free plan"}
        </dd>
        {subscription && (
          <>
            <dt className="font-medium">Subscription status</dt>
            <dd>{subscriptionStatusLabel(subscription.status)}</dd>
            <dt className="font-medium">Current period end</dt>
            <dd>
              {subscription.currentPeriodEnd ? (
                <DateTime value={subscription.currentPeriodEnd} />
              ) : (
                "Unavailable"
              )}
            </dd>
          </>
        )}
      </dl>
      {enabled && checkoutReturn === "success" && (
        <p role="status">Your plan updates when Stripe confirms your subscription.</p>
      )}
      {enabled && checkoutReturn === "cancelled" && <p role="status">Checkout was canceled.</p>}
      {(showUpgrade || showManage) && (
        <BillingActions showUpgrade={showUpgrade} showManage={showManage} />
      )}
    </section>
  );
}
