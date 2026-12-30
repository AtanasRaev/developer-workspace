import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrDevices } from "@/components/app/herdr-devices";
import { requirePageSession } from "@/lib/page-session";
import { alertSummary } from "@/modules/herdr/alerts";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { getHerdrMonitoringSummary } from "@/modules/herdr/monitoring";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "Devices · AI agents · DevAxis" };

export default async function HerdrDevicesPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const [devices, monitoring, alerts] = await loadProjectPage(() =>
    Promise.all([
      listHerdrDevices(principal, workspaceId),
      getHerdrMonitoringSummary(principal, workspaceId, 20),
      alertSummary(principal, workspaceId),
    ]),
  );
  return (
    <HerdrDevices
      userId={principal.userId}
      workspaceId={workspaceId}
      initial={{ devices, monitoring, unread: alerts.unread }}
    >
      <div id="herdr-consent" className="grid gap-3">
        {herdrConsent.split("\n\n").map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        <p>Select Enroll device to agree.</p>
      </div>
    </HerdrDevices>
  );
}
