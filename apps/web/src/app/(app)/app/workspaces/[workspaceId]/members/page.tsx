import { ListWorkspacesQuery } from "@devws/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  IssueTeamInvitationForm,
  TeamInvitationActionButton,
} from "@/components/app/team-invitation-actions";
import { listOutgoingTeamInvitations } from "@/modules/workspaces/invitations";
import { TeamMembershipAction } from "@/components/app/team-membership-action";
import { OverviewLink } from "@/components/app/overview-link";
import { buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { listTeamMembers } from "@/modules/workspaces/members";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";

export const metadata: Metadata = { title: "Team members · Developer Workspace" };

interface TeamMembersPageProps {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}

export default async function TeamMembersPage({ params, searchParams }: TeamMembersPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId }, { cursor }] = await Promise.all([params, searchParams]);
  const query = ListWorkspacesQuery.safeParse({ cursor });
  if (!query.success) notFound();

  const page = await withPageErrors(() =>
    listTeamMembers(principal, workspaceId, query.data).catch((error: unknown) => {
      if (error instanceof ApiError && ["FORBIDDEN", "WORKSPACE_NOT_FOUND"].includes(error.code)) {
        notFound();
      }
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }),
  );
  const invitations = page
    ? await withPageErrors(() =>
        listOutgoingTeamInvitations(principal, page.workspaceId).catch((error: unknown) => {
          if (
            error instanceof ApiError &&
            ["FORBIDDEN", "WORKSPACE_NOT_FOUND"].includes(error.code)
          ) {
            notFound();
          }
          throw error;
        }),
      )
    : [];
  const path = `/app/workspaces/${page?.workspaceId ?? workspaceId}/members`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <h1 className="text-2xl font-semibold tracking-tight">Team members</h1>
      {page ? (
        <>
          <p className="text-sm wrap-anywhere text-muted-foreground">{page.workspaceName}</p>
          {page.items.length === 0 ? (
            <p className="text-sm">No more team members.</p>
          ) : (
            <ul
              aria-label="Team members"
              className="divide-y divide-border rounded-lg border border-border"
            >
              {page.items.map(({ userId, name, role, membershipVersion }) => (
                <li
                  key={userId}
                  className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
                >
                  <span className="font-medium wrap-anywhere">{name}</span>
                  <span>{WORKSPACE_ROLE_LABELS[role]}</span>
                  {role === "MEMBER" && (
                    <div className="flex w-full flex-wrap gap-2">
                      <TeamMembershipAction
                        action="remove"
                        key={membershipVersion ?? "legacy"}
                        workspaceId={page.workspaceId}
                        userId={userId}
                        name={name}
                        membershipVersion={membershipVersion}
                      />
                      <TeamMembershipAction
                        key={`transfer-${membershipVersion ?? "legacy"}`}
                        action="transfer"
                        workspaceId={page.workspaceId}
                        userId={userId}
                        name={name}
                        membershipVersion={membershipVersion}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-sm">This page is no longer available. Open the first page.</p>
      )}
      {page ? (
        <section
          aria-labelledby="team-invite-heading"
          className="grid gap-3 rounded-lg border border-border p-4"
        >
          <h2 id="team-invite-heading" className="font-semibold">
            Invite a team member
          </h2>
          <p className="text-sm">
            Use the verified email address of an existing account. Invitations expire in 7 days. The
            app does not send email.
          </p>
          <IssueTeamInvitationForm workspaceId={page.workspaceId} />
          {invitations.length ? (
            <ul aria-label="Pending invitations" className="grid gap-3">
              {invitations.map(({ id, email, expiresAt }) => (
                <li key={id} className="grid gap-2 border-t border-border pt-3 text-sm">
                  <p className="wrap-anywhere">{email}</p>
                  <p>
                    Expires{" "}
                    <time dateTime={expiresAt}>{expiresAt.slice(0, 16).replace("T", " ")} UTC</time>
                  </p>
                  <TeamInvitationActionButton id={id} workspaceId={page.workspaceId} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm">No pending invitations.</p>
          )}
        </section>
      ) : null}
      {query.data.cursor || page?.pagination.nextCursor ? (
        <nav aria-label="Team member pages" className="flex flex-wrap gap-2">
          {query.data.cursor ? (
            <a href={path} className={buttonVariants({ variant: "outline" })}>
              First page
            </a>
          ) : null}
          {page?.pagination.nextCursor ? (
            <a
              href={`${path}?cursor=${page.pagination.nextCursor}`}
              className={buttonVariants({ variant: "outline" })}
            >
              Next page
            </a>
          ) : null}
        </nav>
      ) : null}
    </main>
  );
}
