import { PageHead } from "@/components/app/shell/page-head";
import { SUPPORTED_PROJECT_CURRENCIES } from "@devws/contracts/project-values";
import type { Metadata } from "next";
import { Integrations } from "@/components/app/settings/integrations";
import { DataPrivacy } from "@/components/app/settings/data-privacy";
import { listPersonalTerminalTokens } from "@/modules/terminal-tokens/settings";
import { Account } from "@/components/app/settings/account";
import { Preferences } from "@/components/app/settings/preferences";
import { SignedIn } from "@/components/app/session-keep-alive";
import { Security } from "@/components/app/settings/security";
import { Tabs } from "@/components/ui/surfaces";
import { alertPreferences } from "@/modules/herdr/alerts";
import { readAccountEmailStatus } from "@/modules/identity/email-verification";
import { getPageMe } from "@/modules/identity/me";
import { readOnboardingSteps, readOnboardingPreference } from "@/modules/onboarding";
import { BillingSection } from "@/components/app/billing-section";
import { readWorkspacePageCursor } from "@/components/app/workspace-page-links";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getAccountBilling } from "@/modules/billing/account";
import { isPlatformAdmin } from "@/modules/plans/authorization";
import { listWorkspacesForUser, personalWorkspaceForMenu } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Settings · DevAxis" };

import { Icon } from "@/components/ui/icon";
const tabIcons = {
  account: "person",
  preferences: "settings",
  security: "shield",
  integrations: "layers",
  billing: "wallet",
  data: "archive",
} as const;
const tabs = [
  ["account", "Account"],
  ["preferences", "Preferences"],
  ["security", "Security"],
  ["integrations", "Integrations"],
  ["billing", "Billing"],
  ["data", "Data and privacy"],
] as const;
type Query = { tab?: string | string[]; cursor?: string | string[]; billing?: string | string[] };

export default async function AccountSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const query = await searchParams;
  const tab =
    query.billing !== undefined
      ? "billing"
      : query.cursor !== undefined
        ? "data"
        : (tabs.find(([key]) => key === query.tab)?.[0] ?? "account");
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <SignedIn fallback={<PageHead title="DevAxis" simple />}>
        <PageHead title="Settings" across />
        <Tabs label="Settings">
          {tabs.map(([key, label]) => (
            <a
              key={key}
              href={key === "account" ? "/app/settings" : `/app/settings?tab=${key}`}
              aria-current={tab === key ? "page" : undefined}
            >
              <Icon name={tabIcons[key]} />
              {label}
            </a>
          ))}
        </Tabs>
      </SignedIn>
      <Settings tab={tab} query={query} />
    </main>
  );
}

async function Settings({ tab, query }: { tab: (typeof tabs)[number][0]; query: Query }) {
  if (tab === "integrations") {
    const principal = await requirePageSession({ readOnly: true });
    const data = await withPageErrors(() => listPersonalTerminalTokens(principal));
    return <Integrations data={data} />;
  }
  const principal = await requirePageSession();
  if (tab === "billing") {
    const [billing, isAdmin] = await withPageErrors(() =>
      Promise.all([getAccountBilling(principal.userId), isPlatformAdmin(principal.userId)]),
    );
    return (
      <>
        <BillingSection billing={billing} checkoutReturn={query.billing} />
        {isAdmin && (
          <a href="/admin" className="w-fit underline underline-offset-4">
            Platform administration
          </a>
        )}
      </>
    );
  }
  if (tab === "data") {
    const after = readWorkspacePageCursor(query.cursor);
    const { items, pagination } = await withPageErrors(() =>
      listWorkspacesForUser(principal, {
        limit: 20,
        order: "desc",
        after,
      }),
    );
    return <DataPrivacy items={items} after={after} nextCursor={pagination.nextCursor} />;
  }
  const { user, preferences } = await withPageErrors(() => getPageMe(principal));
  if (tab === "security") return <Security email={user.email} />;
  if (tab === "preferences") {
    const [checklist, alerts, complete] = await withPageErrors(() =>
      Promise.all([
        readOnboardingPreference(principal),
        alertPreferences(principal),
        personalWorkspaceForMenu(principal).then(async (workspace) => {
          if (!workspace) return false;
          const steps = await readOnboardingSteps(principal, workspace.id);
          return steps.every((step) => step.optional || step.done);
        }),
      ]),
    );
    return (
      <Preferences
        complete={complete}
        initial={{ ...preferences, ...checklist, ...alerts }}
        currencies={SUPPORTED_PROJECT_CURRENCIES}
        zones={[...new Set(["UTC", preferences.timezone, ...Intl.supportedValuesOf("timeZone")])]}
      />
    );
  }
  const { email, verified } = await withPageErrors(() => readAccountEmailStatus(principal));
  return <Account name={user.name} email={email} verified={verified} createdAt={user.createdAt} />;
}
