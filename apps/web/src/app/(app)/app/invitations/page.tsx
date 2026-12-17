import type { Metadata } from "next";
import { OverviewLink } from "@/components/app/overview-link";
import { TeamInvitationActionButton } from "@/components/app/team-invitation-actions";
import { VerifyAccountEmail } from "@/components/app/verify-account-email";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { readAccountEmailStatus } from "@/modules/identity/email-verification";
import { listIncomingTeamInvitations } from "@/modules/workspaces/invitations";

export const metadata: Metadata = { title: "Team invitations · Developer Workspace" };

export default async function TeamInvitationsPage() {
  const principal = await requirePageSession();
  const account = await withPageErrors(() => readAccountEmailStatus(principal));
  const invitations = account.verified
    ? await withPageErrors(() => listIncomingTeamInvitations(principal))
    : [];
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <h1 className="text-2xl font-semibold">Team invitations</h1>
      {!account.verified ? (
        <VerifyAccountEmail key={account.email} email={account.email} />
      ) : invitations.length ? (
        <ul
          aria-label="Pending team invitations"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {invitations.map(({ id, workspaceName, expiresAt }) => (
            <li key={id} className="grid gap-2 px-4 py-3 text-sm">
              <p className="font-medium wrap-anywhere">{workspaceName}</p>
              <p>
                Expires{" "}
                <time dateTime={expiresAt}>{expiresAt.slice(0, 16).replace("T", " ")} UTC</time>
              </p>
              <TeamInvitationActionButton id={id} />
            </li>
          ))}
        </ul>
      ) : (
        <p>No pending invitations for your verified email address.</p>
      )}
    </main>
  );
}
