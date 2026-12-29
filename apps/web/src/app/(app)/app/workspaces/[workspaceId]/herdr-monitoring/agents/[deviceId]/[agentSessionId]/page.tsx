import { HerdrId } from "@devws/contracts/herdr-values";
import { notFound } from "next/navigation";
import { AgentDetails } from "@/components/app/herdr-details";
import { requirePageSession } from "@/lib/page-session";
import { getAgentDetails } from "@/modules/herdr/monitoring";
import { listProfiles } from "@/modules/herdr/profiles";
import { loadProjectPage } from "../../../../projects/page-data";

export const metadata = { title: "Agent details · AI agents · DevAxis" };

export default async function AgentPage({
  params,
  searchParams,
}: {
  searchParams: Promise<{ durable?: string | string[] }>;
  params: Promise<{ workspaceId: string; deviceId: string; agentSessionId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId, deviceId, agentSessionId } = await params;
  if (!HerdrId.safeParse(deviceId).success || !HerdrId.safeParse(agentSessionId).success)
    notFound();
  const durableOnly = (await searchParams).durable === "true";
  const [detail, profiles] = await loadProjectPage(() =>
    Promise.all([
      getAgentDetails(principal, workspaceId, deviceId, agentSessionId, durableOnly),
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
    />
  );
}
