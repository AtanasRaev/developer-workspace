import { ListClientsQuery } from "@devws/contracts";
import { notFound } from "next/navigation";
import { listClientPage } from "@/modules/clients";
import { FinanceHeader } from "../finance-header";
import { loadProjectPage } from "../projects/page-data";
import { clientData } from "./data";
import { Directory } from "./directory";

export const metadata = { title: "Clients · DevAxis" };

export default async function ClientsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ currency?: string | string[]; cursor?: string | string[] }>;
}) {
  const { workspaceId } = await params;
  const input = await searchParams;
  const { principal, totals, clients, currency } = await clientData(workspaceId, input.currency);
  const query = ListClientsQuery.safeParse({ cursor: input.cursor });
  if (!query.success) notFound();
  const page = totals
    ? null
    : await loadProjectPage(() => listClientPage(principal, workspaceId, query.data));
  const path = "/app/workspaces/" + workspaceId;
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere"
    >
      <FinanceHeader workspaceId={workspaceId} userId={principal.userId} current="clients" />
      <a className="w-fit underline" href={path + "/projects"}>
        Back to projects
      </a>
      <Directory
        workspaceId={workspaceId}
        allClients={page ? [...clients.values()] : undefined}
        clients={page?.items ?? [...clients.values()]}
        rows={totals?.rows}
        currency={currency}
        cursor={query.data.cursor}
        next={page?.pagination.nextCursor}
      />
    </main>
  );
}
