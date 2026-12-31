import { ClientId } from "@devws/contracts/client-values";
import { notFound } from "next/navigation";
import { historyLabels } from "@/components/app/herdr-labels";
import { ownerRead } from "@/modules/finance/owner-read";
import { searchWorkspaceInvoices } from "@/modules/invoices/search";
import { projectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import { FinanceHeader } from "../../finance-header";
import { ProjectMark } from "../../finances/chart";
import { Invoices } from "../../finances/figures";
import { loadProjectPage } from "../../projects/page-data";
import { clientData } from "../data";
import { Directory } from "../directory";

export const metadata = { title: "Client · DevAxis" };
export default async function ClientPage({
  params,
}: {
  params: Promise<{ workspaceId: string; clientId: string }>;
}) {
  const { workspaceId, clientId } = await params;
  if (!ClientId.safeParse(clientId).success) notFound();
  const { principal, clients, totals } = await clientData(workspaceId);
  const path = "/app/workspaces/" + workspaceId;
  const { client, projects } = await loadProjectPage(() =>
    ownerRead(principal, workspaceId, async (db, id) => {
      const client = totals
        ? clients.get(clientId)
        : await db.client.findFirst({
            where: { workspaceId: id, id: clientId },
            select: { id: true, name: true },
          });
      if (!client) notFound();
      const projects = await db.project.findMany({
        where: { workspaceId: id, clientId },
        select: { id: true, ...projectDisplaySelect, archivedAt: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      return {
        client,
        projects: projects.map((p) => ({
          id: p.id,
          ...projectDisplay(p),
          archived: !!p.archivedAt,
        })),
      };
    }),
  );
  const invoices = await loadProjectPage(() =>
    searchWorkspaceInvoices(principal, workspaceId, { clientId, limit: 5 }),
  );
  const labels = historyLabels(projects);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere"
    >
      <FinanceHeader workspaceId={workspaceId} userId={principal.userId} current="clients" />
      <Directory
        workspaceId={workspaceId}
        clients={totals ? [...clients.values()] : [client]}
        clientId={clientId}
        rows={totals?.rows.filter((row) => row.client?.id === clientId)}
      />
      <section className="grid gap-3 rounded-xl border bg-card p-4">
        <h2 className="text-base font-semibold">Current projects</h2>
        {projects.length ? (
          projects.map((p) => (
            <a key={p.id} className="w-fit underline" href={path + "/projects/" + p.id}>
              <ProjectMark {...p} name={labels.get(p.id)!} />
            </a>
          ))
        ) : (
          <a className="underline" href={path + "/projects"}>
            Open a project and assign a client in Settings
          </a>
        )}
      </section>
      <Invoices filters={{ clientId }} items={invoices.items} path={path} client />
    </main>
  );
}
