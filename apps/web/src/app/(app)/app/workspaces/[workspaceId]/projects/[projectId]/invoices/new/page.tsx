import { INVOICE_ENTRY_LIMIT, InvoiceListQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { InvoicePickerForm } from "@/components/app/invoices/invoice-actions";
import { requirePageSession } from "@/lib/page-session";
import { getInvoicePicker } from "@/modules/invoices";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Prepare invoice · Developer Workspace" };

export default async function InvoicePickerPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const scope = await params;
  const query = InvoiceListQuery.safeParse(await searchParams);
  if (!query.success) notFound();
  const { projectName, client, entries, nextAfter } = await loadProjectPage(() =>
    getInvoicePicker(principal, scope, query.data.after),
  );
  const resource = `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/invoices`;
  const listPath = `/app${resource}`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5">
      <Link href={listPath} className="w-fit text-sm underline">
        Back to invoices
      </Link>
      <h1 className="text-2xl font-semibold">Prepare invoice</h1>
      <dl className="grid gap-3">
        <div>
          <dt className="font-medium">Project</dt>
          <dd className="wrap-anywhere">
            {projectName} <span className="text-xs text-muted-foreground">({scope.projectId})</span>
          </dd>
        </div>
        {client ? (
          <div>
            <dt className="font-medium">Client</dt>
            <dd className="wrap-anywhere">
              {client.name} <span className="text-xs text-muted-foreground">({client.id})</span>
            </dd>
          </div>
        ) : null}
      </dl>
      {!client ? <p>Assign a client on the project page to prepare an invoice.</p> : null}
      {client && !entries.length ? <p>No eligible billable time on this page.</p> : null}
      {client && entries.length ? (
        <>
          <p className="text-sm text-muted-foreground">
            Select up to {INVOICE_ENTRY_LIMIT} entries from this page. Times are in UTC.
          </p>
          <InvoicePickerForm
            key={query.data.after ?? "first"}
            listPath={listPath}
            endpoint={`/api/v1${resource}`}
            clientId={client.id}
            entries={entries}
          />
        </>
      ) : null}
      <nav aria-label="Entry pages" className="flex flex-wrap gap-4 text-sm">
        {query.data.after ? (
          <Link className="underline" href={`${listPath}/new`}>
            First entries
          </Link>
        ) : null}
        {nextAfter ? (
          <Link className="underline" href={`${listPath}/new?after=${nextAfter}`}>
            More entries
          </Link>
        ) : null}
      </nav>
    </main>
  );
}
