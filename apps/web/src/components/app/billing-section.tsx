import { Panel, Row } from "./settings/panels";
import { Badge } from "@/components/ui/surfaces";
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
    <section
      aria-label="Billing"
      className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
    >
      <Panel title="Subscription" icon="report">
        <dl className="divide-y wrap-anywhere [&>div]:flex [&>div]:flex-wrap [&>div]:justify-between [&>div]:gap-3 [&>div]:px-5 [&>div]:py-4">
          <div>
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
          </div>
          <div>
            <dt className="font-medium">Source</dt>
            <dd>
              {source === "STRIPE"
                ? "Stripe subscription"
                : source === "ADMIN_GRANT"
                  ? "Admin grant"
                  : "Free plan"}
            </dd>
          </div>
          {subscription && (
            <>
              <div>
                <dt className="font-medium">Subscription status</dt>
                <dd>{subscriptionStatusLabel(subscription.status)}</dd>
              </div>
              <div>
                <dt className="font-medium">Current period end</dt>
                <dd>
                  {subscription.currentPeriodEnd ? (
                    <DateTime value={subscription.currentPeriodEnd} />
                  ) : (
                    "Unavailable"
                  )}
                </dd>
              </div>
            </>
          )}
        </dl>
        {enabled && checkoutReturn === "success" && (
          <p className="px-5 py-4" role="status">
            Your plan updates when Stripe confirms your subscription.
          </p>
        )}
        {enabled && checkoutReturn === "cancelled" && (
          <p className="px-5 py-4" role="status">
            Checkout was canceled.
          </p>
        )}
        {(showUpgrade || showManage) && (
          <div className="px-5 py-4">
            <BillingActions showUpgrade={showUpgrade} showManage={showManage} />
          </div>
        )}
      </Panel>
      <Panel title="Billing availability" icon="settings">
        {enabled ? (
          <Row title="Development" hint="Stripe uses test payments. You will not be charged.">
            <Badge>Test mode</Badge>
          </Row>
        ) : (
          <Row
            title="Production billing is off."
            hint="Checkout and billing management are unavailable."
          />
        )}
      </Panel>
    </section>
  );
}
