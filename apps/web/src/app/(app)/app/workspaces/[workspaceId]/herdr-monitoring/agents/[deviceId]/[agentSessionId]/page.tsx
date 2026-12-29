import { HerdrId } from "@devws/contracts/herdr-values";
import { notFound } from "next/navigation";
import { AgentDetails } from "@/components/app/herdr-details";
import { requirePageSession } from "@/lib/page-session";
import { listAlerts } from "@/modules/herdr/alerts";
import { getAgentDetails } from "@/modules/herdr/monitoring";
import { listProfiles } from "@/modules/herdr/profiles";
import { loadProjectPage } from "../../../../projects/page-data";

export const metadata = { title: "Agent details · AI agents · DevAxis" };

export default async function AgentPage({
  params,
}: {
  params: Promise<{ workspaceId: string; deviceId: string; agentSessionId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId, deviceId, agentSessionId } = await params;
  if (!HerdrId.safeParse(deviceId).success || !HerdrId.safeParse(agentSessionId).success)
    notFound();
  const [detail, alerts, profiles] = await loadProjectPage(() =>
    Promise.all([
      getAgentDetails(principal, workspaceId, deviceId, agentSessionId),
      listAlerts(principal, workspaceId, { deviceId, agentSessionId }),
      listProfiles(principal, workspaceId, { archived: "false" }),
    ]),
  );
  if (!detail) notFound();
  return (
    <AgentDetails
      workspaceId={workspaceId}
      userId={principal.userId}
      detail={detail}
      profiles={profiles.data}
      alerts={alerts.data
        .slice(0, 10)
        .map(({ id, kind, observedAt }) => ({ id, kind, observedAt }))}
    />
  );
}
