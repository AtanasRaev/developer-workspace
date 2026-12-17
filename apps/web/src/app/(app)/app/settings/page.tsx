import type { Metadata } from "next";
import { readWorkspacePageCursor, WorkspacePageLinks } from "@/components/app/workspace-page-links";
import { buttonVariants } from "@/components/ui/button";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { isPlatformAdmin } from "@/modules/plans/authorization";
import { PLAN_CATALOG } from "@/modules/plans/catalog";
import { resolveCurrentPlan } from "@/modules/plans/resolver";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Account settings · Developer Workspace" };

export default async function AccountSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const after = readWorkspacePageCursor((await searchParams).cursor);
  const [{ items, pagination }, plan, isAdmin] = await withPageErrors(() =>
    Promise.all([
      listWorkspacesForUser(principal, {
        limit: 20,
        order: "desc",
        after,
        roles: ["OWNER", "ADMIN"],
      }),
      resolveCurrentPlan(principal.userId),
      isPlatformAdmin(principal.userId),
    ]),
  );
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Account settings</h1>
      <dl className="flex flex-wrap gap-2">
        <dt className="font-medium">Plan</dt>
        <dd>
          {PLAN_CATALOG[plan.plan].label}
          {plan.endsAt ? (
            <>
              {" "}
              until{" "}
              <time dateTime={plan.endsAt}>{plan.endsAt.slice(0, 16).replace("T", " ")} UTC</time>
            </>
          ) : plan.grantId ? (
            " · No end date"
          ) : null}
        </dd>
      </dl>
      {isAdmin && (
        <a href="/admin" className="w-fit underline underline-offset-4">
          Platform administration
        </a>
      )}
      <section aria-labelledby="account-export-heading" className="grid justify-items-start gap-3">
        <h2 id="account-export-heading" className="text-lg font-semibold">
          Export
        </h2>
        <p>
          The ZIP file contains your profile, preferences, sessions, memberships, time entries,
          timers, assigned tasks, CLI token details, Herdr device details, and feedback.
        </p>
        <p>The download limit is 4 MB or 20,000 records. The file contains private data.</p>
        <a href="/api/v1/account/export.zip" className={buttonVariants({ variant: "outline" })}>
          Download personal export
        </a>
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
        <WorkspacePageLinks path="/app/settings" after={after} nextCursor={pagination.nextCursor} />
      </section>
    </main>
  );
}
