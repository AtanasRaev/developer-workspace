import { InvoiceListQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listInvoices } from "@/modules/invoices";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Invoices · DevAxis" };

export default async function InvoicesPage({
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
  const { items, pagination } = await loadProjectPage(() =>
    listInvoices(principal, scope, query.data.after),
  );
  const projectPath = `/app/workspaces/${scope.workspaceId}/projects/${scope.projectId}`;
  const listPath = `${projectPath}/invoices`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5">
      <Link href={projectPath} className="w-fit text-sm underline">
        Back to project
      </Link>
      <h1 className="text-2xl font-semibold">Invoices</h1>
      {!items.length && !query.data.after && (
        <p className="text-sm text-muted-foreground">
          No invoices. Prepare an invoice to select billable time entries.
        </p>
      )}
      <Link href={`${listPath}/new`} className={buttonVariants({ className: "w-fit" })}>
        Prepare invoice
      </Link>
      {items.length ? (
        <ul className="divide-y rounded-lg border">
          {items.map((invoice) => (
            <li key={invoice.id}>
              <Link href={`${listPath}/${invoice.id}`} className="grid gap-1 p-3 hover:bg-muted">
                <span className="font-medium">
                  {invoice.number ? `Invoice #${invoice.number}` : "Draft invoice"}
                </span>
                <span className="text-sm">
                  <span className="wrap-anywhere">{invoice.clientName}</span> ·{" "}
                  <span className="whitespace-nowrap">
                    {invoice.total} {invoice.currency}
                  </span>
                </span>
                <time dateTime={invoice.createdAt} className="text-sm text-muted-foreground">
                  {invoice.createdAt}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <nav aria-label="Invoice pages" className="flex flex-wrap gap-4 text-sm">
        {query.data.after ? (
          <Link className="underline" href={listPath}>
            First invoices
          </Link>
        ) : null}
        {pagination.nextCursor ? (
          <Link className="underline" href={`${listPath}?after=${pagination.nextCursor}`}>
            More invoices
          </Link>
        ) : null}
      </nav>
    </main>
  );
}
