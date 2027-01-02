import { PageHead } from "@/components/app/shell/page-head";
import { CheckOnHistory } from "@/components/app/work-history/work-page-access";
import type { ReactNode } from "react";
import { localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { loadInvoice } from "@/modules/invoices";
import { FinanceHeader } from "../../../../finance-header";
import { loadProjectPage } from "../../../page-data";

export type InvoiceParams = {
  params: Promise<{ workspaceId: string; projectId: string; invoiceId: string }>;
};

export async function loadInvoicePage(params: InvoiceParams["params"], print: boolean) {
  const principal = await requirePageSession({ readOnly: true });
  const { invoiceId, ...scope } = await params;
  const { invoice, clock } = await loadProjectPage(() =>
    loadInvoice(principal, scope, invoiceId, print),
  );
  const { local } = localCalendar(clock.now, clock.timezone);
  const zone = local.timeZoneId;
  const root = "/app/workspaces/" + scope.workspaceId;
  const list = root + "/projects/" + invoice.projectId + "/invoices";
  const path = list + "/" + invoice.id;
  const endpoint = path.replace(/^\/app/, "/api/v1");
  return {
    invoice,
    zone,
    today: local.toPlainDate().toString(),

    path,
    endpoint,
    userId: principal.userId,
    workspaceId: scope.workspaceId,
    filtered: root + "/invoices?projectId=" + invoice.projectId,
  };
}
type Data = Awaited<ReturnType<typeof loadInvoicePage>>;
export function InvoicePage({
  data,
  actions,
  children,
}: {
  data: Data;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="invoice-page grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere print:block print:space-y-4 print:bg-white print:text-black"
    >
      <CheckOnHistory
        access={{ workspaceId: data.workspaceId, userId: data.userId, role: "OWNER", owner: true }}
      />
      <div className="grid gap-4 print:hidden">
        <FinanceHeader
          workspaceId={data.workspaceId}
          userId={data.userId}
          current="invoices"
          heading={
            <PageHead
              title="Invoice"
              parent={{
                href: data.filtered,
                label: "Invoices",
                accessible: "All invoices of this project",
                icon: "wallet",
              }}
              actions={actions}
            />
          }
        />
      </div>
      {children}
    </main>
  );
}
