import type { Metadata } from "next";
import Link from "next/link";
import { DraftInvoiceActions } from "@/components/app/invoices/invoice-actions";
import { InvoicePayments } from "@/components/app/invoices/invoice-payments";
import { requirePageSession } from "@/lib/page-session";
import { getInvoiceDetail } from "@/modules/invoices";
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
  const invoice = await loadProjectPage(() => getInvoiceDetail(principal, scope, invoiceId));
  const resource = `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/invoices`;
  const listPath = `/app${resource}`;
  const pagePath = `${listPath}/${invoiceId}`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5">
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
      ) : invoice.payments ? (
        <InvoicePayments
          summary={invoice.payments}
          currency={invoice.currency}
          today={new Date().toISOString().slice(0, 10)}
          endpoint={`/api/v1${resource}/${invoiceId}/payments`}
          pagePath={pagePath}
        />
      ) : null}
    </main>
  );
}
