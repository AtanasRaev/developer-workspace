import { ListClientsQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { labelClients } from "@/components/app/clients/client-labels";
import { ClientNameForm } from "@/components/app/clients/client-name-form";
import { requirePageSession } from "@/lib/page-session";
import { listClientPage } from "@/modules/clients";
import { loadProjectPage } from "../projects/page-data";

export const metadata: Metadata = { title: "Clients · Developer Workspace" };

export default async function ClientsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const [{ workspaceId }, { cursor }] = await Promise.all([params, searchParams]);
  const query = ListClientsQuery.safeParse({ cursor });
  if (!query.success) notFound();
  const { items: clients, pagination } = await loadProjectPage(() =>
    listClientPage(principal, workspaceId, query.data),
  );
  const workspacePath = `/app/workspaces/${workspaceId}`;
  const pagePath = `${workspacePath}/clients`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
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
          {cursor
            ? "No clients on this page."
            : "No clients. Create a client to assign it to a project."}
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
      {cursor || pagination.nextCursor ? (
        <nav aria-label="Client pages" className="flex flex-wrap gap-3 text-sm">
          {cursor ? (
            <Link href={pagePath} className="underline underline-offset-4">
              First client page
            </Link>
          ) : null}
          {pagination.nextCursor ? (
            <Link
              href={`${pagePath}?cursor=${pagination.nextCursor}`}
              className="underline underline-offset-4"
            >
              Next client page
            </Link>
          ) : null}
        </nav>
      ) : null}
    </main>
  );
}
