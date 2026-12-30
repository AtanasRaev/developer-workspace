import { AgentNames } from "@/components/app/herdr-names";
import { suggestions } from "@/components/app/herdr-name-data";
import { requirePageSession } from "@/lib/page-session";
import { alertSummary } from "@/modules/herdr/alerts";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { listProfiles } from "@/modules/herdr/profiles";
import { loadProjectPage } from "../../projects/page-data";

export const metadata = { title: "Names · AI agents · DevAxis" };

export default async function NamesPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const [devices, profiles, summary] = await loadProjectPage(() =>
    Promise.all([
      listHerdrDevices(principal, workspaceId, true),
      listProfiles(principal, workspaceId, { archived: "all" }),
      alertSummary(principal, workspaceId),
    ]),
  );
  return (
    <AgentNames
      userId={principal.userId}
      workspaceId={workspaceId}
      initial={{
        names: profiles.data,
        offers: suggestions(devices),
        unread: summary.unread,
        checked: new Date().toISOString(),
      }}
    />
  );
}
