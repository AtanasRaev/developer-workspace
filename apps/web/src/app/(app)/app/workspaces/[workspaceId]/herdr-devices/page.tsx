import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrDevices } from "@/components/app/herdr-devices";
import { requirePageSession } from "@/lib/page-session";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "Herdr devices · Developer Workspace" };

export default async function HerdrDevicesPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const devices = await loadProjectPage(() => listHerdrDevices(principal, workspaceId));
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Herdr devices</h1>
      <a
        href={`/app/workspaces/${workspaceId}/herdr-monitoring`}
        className="w-fit underline underline-offset-4"
      >
        Back to Herdr monitoring
      </a>
      <HerdrDevices devices={devices} apiPath={`/api/v1/workspaces/${workspaceId}/herdr-devices`}>
        {!devices.length && (
          <div className="text-sm text-muted-foreground">
            <p>No enrolled devices.</p>
            <p>Enroll a device to get a credential for the Herdr connector.</p>
          </div>
        )}
        <h2 className="text-xl font-semibold">Enroll a device</h2>
        <div id="herdr-consent" className="grid gap-2">
          {herdrConsent.split("\n\n").map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          <p>Select Enroll device to agree.</p>
        </div>
      </HerdrDevices>
    </main>
  );
}
