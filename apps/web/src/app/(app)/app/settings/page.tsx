import { SUPPORTED_PROJECT_CURRENCIES } from "@devws/contracts/project-values";
import type { Metadata } from "next";
import { Account, DownloadLink } from "@/components/app/settings/account";
import { Preferences } from "@/components/app/settings/preferences";
import { Security } from "@/components/app/settings/security";
import { Tabs } from "@/components/ui/surfaces";
import { alertPreferences } from "@/modules/herdr/alerts";
import { readAccountEmailStatus } from "@/modules/identity/email-verification";
import { getPageMe } from "@/modules/identity/me";
import { readOnboardingPreference } from "@/modules/onboarding";
import { BillingSection } from "@/components/app/billing-section";
import { readWorkspacePageCursor, WorkspacePageLinks } from "@/components/app/workspace-page-links";
import { buttonVariants } from "@/components/ui/button";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getAccountBilling } from "@/modules/billing/account";
import { isPlatformAdmin } from "@/modules/plans/authorization";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Account settings · DevAxis" };

const tabs = [
  ["account", "Account"],
  ["preferences", "Preferences"],
  ["security", "Security"],
  ["billing", "Billing"],
  ["data", "Data"],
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
      <h1 className="text-2xl font-semibold tracking-tight">Account settings</h1>
      <Tabs label="Settings">
        {tabs.map(([key, label]) => (
          <a
            key={key}
            href={key === "account" ? "/app/settings" : `/app/settings?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
          >
            {label}
          </a>
        ))}
      </Tabs>
      <Settings tab={tab} query={query} />
    </main>
  );
}

async function Settings({ tab, query }: { tab: (typeof tabs)[number][0]; query: Query }) {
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
        <p className="text-sm text-muted-foreground">Production billing is off.</p>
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
        roles: ["OWNER", "ADMIN"],
      }),
    );
    return (
      <>
        <section
          aria-labelledby="account-export-heading"
          className="grid justify-items-start gap-3"
        >
          <h2 id="account-export-heading" className="text-lg font-semibold">
            Export
          </h2>
          <p>
            The ZIP file contains your profile, preferences, sessions, memberships, time entries,
            timers, assigned tasks, CLI token details, Herdr device details, and feedback.
          </p>
          <p>The download limit is 4 MB or 20,000 records. The file contains private data.</p>
          <DownloadLink>
            <a href="/api/v1/account/export.zip" className={buttonVariants({ variant: "outline" })}>
              Download personal export
            </a>
          </DownloadLink>
        </section>
        <section aria-labelledby="my-feedback-heading" className="grid gap-2">
          <h2 id="my-feedback-heading" className="text-lg font-semibold">
            My feedback
          </h2>
          <a href="/app/settings/feedback" className="w-fit underline underline-offset-4">
            View your submissions and their status
          </a>
        </section>
        <section aria-labelledby="workspace-export-heading" className="grid gap-3">
          <h2 id="workspace-export-heading" className="text-lg font-semibold">
            Workspace export
          </h2>
          <ul aria-label="Workspaces for export" className="grid gap-2">
            {items.map(({ id, name }) => (
              <li key={id}>
                <a
                  href={`/app/workspaces/${id}/settings`}
                  className="wrap-anywhere underline underline-offset-4"
                >
                  {name}
                </a>
              </li>
            ))}
          </ul>
          <WorkspacePageLinks
            path="/app/settings?tab=data"
            after={after}
            nextCursor={pagination.nextCursor}
          />
        </section>
      </>
    );
  }
  const { user, preferences } = await withPageErrors(() => getPageMe(principal));
  if (tab === "security") return <Security email={user.email} />;
  if (tab === "preferences") {
    const [checklist, alerts] = await withPageErrors(() =>
      Promise.all([readOnboardingPreference(principal), alertPreferences(principal)]),
    );
    return (
      <Preferences
        initial={{ ...preferences, ...checklist, ...alerts }}
        currencies={SUPPORTED_PROJECT_CURRENCIES}
        zones={[...new Set(["UTC", preferences.timezone, ...Intl.supportedValuesOf("timeZone")])]}
      />
    );
  }
  const { email, verified } = await withPageErrors(() => readAccountEmailStatus(principal));
  return <Account name={user.name} email={email} verified={verified} createdAt={user.createdAt} />;
}
