import { VerifyAccountEmail } from "@/components/app/verify-account-email";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { readAccountEmailStatus } from "@/modules/identity/email-verification";
import { currentTeamReceipts, listIncomingTeamInvitations } from "@/modules/workspaces/invitations";
import { TeamsHeader } from "../teams-header";
import { Incoming } from "./incoming";
import { invitationZone } from "@/components/app/teams/zone";

export const metadata = { title: "Incoming invitations · DevAxis" };
export default async function Inbox() {
  const principal = await requirePageSession();
  const account = await withPageErrors(() => readAccountEmailStatus(principal));
  const inbox = account.verified
    ? await withPageErrors(() =>
        Promise.all([
          listIncomingTeamInvitations(principal),
          currentTeamReceipts(principal),
          invitationZone(principal),
        ]),
      )
    : null;
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-6 text-sm wrap-anywhere"
    >
      <TeamsHeader userId={principal.userId} incoming />
      {inbox ? (
        <Incoming
          key={principal.userId}
          userId={principal.userId}
          items={inbox[0]}
          receipts={inbox[1]}
          zone={inbox[2]}
        />
      ) : (
        <VerifyAccountEmail key={account.email} email={account.email} />
      )}
    </main>
  );
}
