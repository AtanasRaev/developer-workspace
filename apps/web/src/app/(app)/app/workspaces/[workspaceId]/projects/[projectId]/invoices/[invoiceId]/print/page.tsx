import type { Metadata } from "next";
import Link from "next/link";
import { PrintInvoiceButton } from "@/components/app/invoices/print-invoice-button";
import { requirePageSession } from "@/lib/page-session";
import { getInvoice } from "@/modules/invoices";
import { loadProjectPage } from "../../../../page-data";
import { InvoiceDocument } from "../invoice-document";

export const metadata: Metadata = { title: "Print invoice · Developer Workspace" };

export default async function PrintInvoicePage({
  params,
}: {
  params: Promise<{ workspaceId: string; projectId: string; invoiceId: string }>;
}) {
  const principal = await requirePageSession();
  const { invoiceId, ...scope } = await params;
  const invoice = await loadProjectPage(() => getInvoice(principal, scope, invoiceId));
  const href = `/app/workspaces/${scope.workspaceId}/projects/${scope.projectId}/invoices/${invoiceId}`;
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5">
      <div className="flex flex-wrap items-center gap-4 text-sm print:hidden">
        <Link href={href} className="underline">
          Back to invoice
        </Link>
        <PrintInvoiceButton />
      </div>
      <InvoiceDocument invoice={invoice} />
    </main>
  );
}
