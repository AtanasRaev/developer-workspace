import { requirePageSession } from "@/lib/page-session";
import { withPageErrors } from "@/lib/page-errors";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";
import { historyLabels } from "@/components/app/herdr-labels";
import { Panel, Row } from "@/components/app/settings/panels";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";
import { buttonVariants } from "@/components/ui/button";
import { OverviewFocus } from "@/components/app/overview-focus";
import { TeamsHeader } from "./teams-header";
import { CreateTeam } from "./create-team";

export const metadata = { title: "My teams · DevAxis" };
export default async function MyTeams() {
  const principal = await requirePageSession();
  const teams = await withPageErrors(async () => {
    const items = [];
    let after: string | undefined;
    do {
      const page = await listWorkspacesForUser(principal, { limit: 100, after, order: "desc" });
      items.push(...page.items.filter((item) => item.type === "TEAM"));
      after = page.pagination.nextCursor ? page.items.at(-1)?.id : undefined;
    } while (after);
    return items;
  });
  const labels = historyLabels(teams);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-6 text-sm wrap-anywhere"
    >
      <TeamsHeader userId={principal.userId} />
      <OverviewFocus />
      <Panel title="My teams" icon="team">
        {teams.length ? (
          <ul aria-label="My teams" className="divide-y">
            {teams.map((team) => (
              <li key={team.id}>
                <Row
                  title={labels.get(team.id)}
                  hint={"Your role: " + WORKSPACE_ROLE_LABELS[team.role]}
                >
                  <a
                    className={buttonVariants({ variant: "outline" })}
                    href={"/app/workspaces/" + team.id + "/team"}
                  >
                    Switch to team
                  </a>
                </Row>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5">No teams yet. Create a Team or accept an incoming invitation.</p>
        )}
      </Panel>
      <CreateTeam key={principal.userId} userId={principal.userId} />
    </main>
  );
}
