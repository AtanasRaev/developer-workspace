import { listClients } from "@/modules/clients";
import { ClientTotalsQuery } from "@devws/contracts";
import { notFound } from "next/navigation";
import { requirePageSession } from "@/lib/page-session";
import { ApiError } from "@/lib/api/errors";
import { getClientTotals } from "@/modules/finance/client-totals";
import { loadProjectPage } from "../projects/page-data";

export async function clientData(workspaceId: string, currency?: string | string[]) {
  const principal = await requirePageSession({ readOnly: true });
  const query = ClientTotalsQuery.safeParse({ currency: currency || undefined });
  if (!query.success) notFound();
  const totals = await loadProjectPage(async () => {
    try {
      return await getClientTotals(principal, workspaceId, query.data);
    } catch (error) {
      if (error instanceof ApiError && error.code === "CLIENT_TOTALS_LIMIT") return null;
      throw error;
    }
  });
  const clients = new Map(
    totals?.rows.flatMap(({ client }) => (client ? [[client.id, client] as const] : [])),
  );
  // The totals limit also switches the directory to pages. Equal names can
  // occur on different pages, so keep the same set of choices as Settings.
  if (!totals) {
    for (const client of await loadProjectPage(() => listClients(principal, workspaceId)))
      clients.set(client.id, client);
  }
  return { principal, totals, clients, currency: query.data.currency };
}
