import type { Metadata } from "next";
import Link from "next/link";
import { labelClients } from "@/components/app/clients/client-labels";
import { ClientNameForm } from "@/components/app/clients/client-name-form";
import { requirePageSession } from "@/lib/page-session";
import { listClients } from "@/modules/clients";
import { loadProjectPage } from "../projects/page-data";

export const metadata: Metadata = { title: "Clients · Developer Workspace" };

export default async function ClientsPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const clients = await loadProjectPage(() => listClients(principal, workspaceId));
  const workspacePath = `/app/workspaces/${workspaceId}`;
  const pagePath = `${workspacePath}/clients`;
  return (
    <main className="grid gap-6">
      <Link
        href={`${workspacePath}/projects`}
        className="w-fit text-sm underline underline-offset-4"
      >
        Back to projects
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Clients</h1>
      <noscript>
        <p className="text-sm">Turn on JavaScript to save changes.</p>
      </noscript>
      {!clients.length && (
        <p className="text-sm text-muted-foreground">
          No clients. Create a client to assign it to a project.
        </p>
      )}
      <ClientNameForm pagePath={pagePath} workspaceId={workspaceId} />
      {clients.length ? (
        <ul
          aria-label="Client directory"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {labelClients(clients).map(({ label, ...client }) => (
            <li className="p-4" key={`${client.id}/${client.name}`}>
              {label !== client.name ? <p className="mb-3 wrap-anywhere">{label}</p> : null}
              <ClientNameForm pagePath={pagePath} workspaceId={workspaceId} client={client} />
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}
