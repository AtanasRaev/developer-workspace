import { PageHead } from "@/components/app/shell/page-head";
import { AdminUserParams, ListPlanGrantsQuery, MAX_PLAN_REASON_LENGTH } from "@devws/contracts";
import { notFound } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { getAdminUserGrantHistory } from "@/modules/plans/admin";
import { PLAN_CATALOG } from "@/modules/plans/catalog";
import { STRIPE_SYSTEM_ACTOR_ID } from "@/modules/plans/stripe-grants";
import { PlanForm } from "../../plan-form";
import { requireAdminPage } from "../../require-admin-page";

export const metadata = { title: "User details · DevAxis" };

function DateTime({ value }: { value: string }) {
  return <time dateTime={value}>{value.slice(0, 16).replace("T", " ")} UTC</time>;
}

function actorLabel(actorId: string) {
  return actorId === STRIPE_SYSTEM_ACTOR_ID ? "Stripe" : actorId;
}

export default async function AdminUserPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  await requireAdminPage();
  const target = AdminUserParams.safeParse(await params);
  const query = ListPlanGrantsQuery.safeParse(await searchParams);
  if (!target.success || !query.success) notFound();
  const { userId } = target.data;
  const path = `/admin/users/${userId}`;
  const {
    data: { user, grants },
    pagination,
  } = await withPageErrors(async () => {
    try {
      return await getAdminUserGrantHistory(userId, query.data);
    } catch (error) {
      if (error instanceof ApiError && ["NOT_FOUND", "VALIDATION_ERROR"].includes(error.code))
        notFound();
      throw error;
    }
  });

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <PageHead title="User" parent={{ href: "/admin", label: "Users", icon: "team" }} />
      <h1 className="text-2xl font-semibold wrap-anywhere">{user.name}</h1>
      <dl className="grid gap-1 wrap-anywhere">
        <dt className="font-medium">Email</dt>
        <dd>{user.email}</dd>
        <dt className="font-medium">Platform role</dt>
        <dd>{user.role === "ADMIN" ? "Platform admin" : "User"}</dd>
        <dt className="font-medium">Current plan</dt>
        <dd aria-live="polite">
          {PLAN_CATALOG[user.effectivePlan.plan].label}
          {user.effectivePlan.endsAt && (
            <>
              {" "}
              until <DateTime value={user.effectivePlan.endsAt} />
            </>
          )}
        </dd>
        <dt className="font-medium">Account created</dt>
        <dd>
          <DateTime value={user.createdAt} />
        </dd>
      </dl>
      <section aria-labelledby="grant-heading" className="grid gap-3">
        <h2 id="grant-heading" className="text-lg font-semibold">
          Grant a plan
        </h2>
        <noscript>
          <p>Enable JavaScript to grant or revoke a plan.</p>
        </noscript>
        <PlanForm userId={userId} maxReasonLength={MAX_PLAN_REASON_LENGTH} />
      </section>
      <section aria-labelledby="history-heading" className="grid gap-3">
        <h2 id="history-heading" tabIndex={-1} className="text-lg font-semibold">
          Grant history
        </h2>
        {grants.length === 0 ? (
          <p>No grants.</p>
        ) : (
          <ul className="grid gap-3">
            {grants.map((grant) => (
              <li key={grant.id} className="grid gap-2 rounded-md border p-3 wrap-anywhere">
                <p className="font-medium">{PLAN_CATALOG[grant.plan].label}</p>
                <p>{grant.reason}</p>
                <dl className="grid gap-1">
                  <dt className="font-medium">Source</dt>
                  <dd>{grant.source}</dd>
                  <dt className="font-medium">Granted by</dt>
                  <dd>{actorLabel(grant.grantedBy)}</dd>
                  {grant.revokedBy && (
                    <>
                      <dt className="font-medium">Revoked by</dt>
                      <dd>{actorLabel(grant.revokedBy)}</dd>
                    </>
                  )}
                </dl>
                <p>
                  Start <DateTime value={grant.startsAt.toISOString()} />
                </p>
                <p>
                  {grant.endsAt ? (
                    <>
                      End <DateTime value={grant.endsAt.toISOString()} />
                    </>
                  ) : (
                    "No end date"
                  )}
                </p>
                {grant.revokedAt ? (
                  <p>
                    Revoked <DateTime value={grant.revokedAt.toISOString()} />
                  </p>
                ) : (
                  grant.source === "ADMIN_GRANT" &&
                  grant.active && <PlanForm userId={userId} grantId={grant.id} />
                )}
              </li>
            ))}
          </ul>
        )}
        <nav aria-label="Grant history pages" className="flex flex-wrap gap-4">
          {query.data.cursor && (
            <a className="underline underline-offset-4" href={path}>
              First page
            </a>
          )}
          {pagination.nextCursor && (
            <a
              className="underline underline-offset-4"
              href={`${path}?${new URLSearchParams({ cursor: pagination.nextCursor })}`}
            >
              Next page
            </a>
          )}
        </nav>
      </section>
    </main>
  );
}
