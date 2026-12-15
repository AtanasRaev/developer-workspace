import type { Metadata } from "next";
import Link from "next/link";
import { DraftInvoiceActions } from "@/components/app/invoices/invoice-actions";
import { requirePageSession } from "@/lib/page-session";
import { getInvoice } from "@/modules/invoices";
import { loadProjectPage } from "../../../page-data";
import { InvoiceDocument } from "./invoice-document";

export const metadata: Metadata = { title: "Invoice · Developer Workspace" };

export default async function InvoicePage({
  params,
}: {
  params: Promise<{ workspaceId: string; projectId: string; invoiceId: string }>;
}) {
  const principal = await requirePageSession();
  const { invoiceId, ...scope } = await params;
  const invoice = await loadProjectPage(() => getInvoice(principal, scope, invoiceId));
  const resource = `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/invoices`;
  const listPath = `/app${resource}`;
  const pagePath = `${listPath}/${invoiceId}`;
  return (
    <main className="grid gap-5">
      <div className="flex flex-wrap gap-4 text-sm print:hidden">
        <Link href={listPath} className="underline">
          Back to invoices
        </Link>
        <Link href={`${pagePath}/print`} className="underline">
          Print view
        </Link>
      </div>
      <InvoiceDocument invoice={invoice} />
      {invoice.number === null ? (
        <DraftInvoiceActions
          endpoint={`/api/v1${resource}/${invoiceId}`}
          listPath={listPath}
          pagePath={pagePath}
        />
      ) : null}
    </main>
  );
}
