import { ExportWorkspaceInvoicesInput } from "@devws/contracts";
import { buttonVariants } from "@/components/ui/button";
import { historyLabels } from "@/components/app/herdr-labels";
import { validRange, type Params } from "@/components/app/work-history/query";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { getUninvoicedWork } from "@/modules/finance/uninvoiced-work";
import { searchWorkspaceInvoices } from "@/modules/invoices/search";
import { financeChoices } from "../finance-choices";
import { FinanceHeader } from "../finance-header";
import { loadProjectPage } from "../projects/page-data";
import { Controls, Prepare } from "./controls";
import { InvoiceList } from "./list";

export const metadata = { title: "Invoices · DevAxis" };

function invoiceFilters(input: Params) {
  const { status, ...filters } = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== ""),
  );
  if ("text" in filters || "state" in filters || "overdue" in filters) return null;
  const result = ExportWorkspaceInvoicesInput.safeParse({
    ...filters,
    ...(status === "overdue" ? { overdue: true } : { state: status }),
  });
  if (!result.success) return null;
  const { from, to } = result.data;
  if (from && to && !validRange(from, to)) return null;
  return result.data;
}

export default async function InvoicesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const path = `/app/workspaces/${workspaceId}`;
  const { projects, clients } = await financeChoices(principal, workspaceId);
  const projectLabels = historyLabels(projects.map((p) => ({ ...p, archived: !!p.archivedAt })));
  const clientLabels = historyLabels(clients, "client");
  const filters = invoiceFilters(await searchParams);
  const header = (actions?: React.ReactNode) => (
    <FinanceHeader
      actions={actions}
      workspaceId={workspaceId}
      userId={principal.userId}
      current="invoices"
    />
  );
  const layout = "grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere";
  if (
    !filters ||
    (filters.projectId && !projectLabels.has(filters.projectId)) ||
    (filters.clientId && !clientLabels.has(filters.clientId))
  ) {
    return (
      <main id="main-content" tabIndex={-1} className={layout}>
        {header()}
        <p>
          Check the filters and dates. Enter both dates or leave both blank. Select up to 366 days.
          The end date must be on or after the start date.
        </p>
        <a className="w-fit underline" href={path + "/invoices"}>
          All invoices
        </a>
      </main>
    );
  }
  const [initial, work] = await loadProjectPage(() =>
    Promise.all([
      searchWorkspaceInvoices(principal, workspaceId, filters),
      getUninvoicedWork(principal, workspaceId, {}).catch((error: unknown) => {
        if (error instanceof ApiError && error.code === "DEVELOPMENT_COST_REPORT_LIMIT")
          return null;
        throw error;
      }),
    ]),
  );
  return (
    <main id="main-content" tabIndex={-1} className={layout}>
      {header(
        filters.projectId && (
          <a
            className={buttonVariants({ className: "ms-auto" })}
            href={path + "/projects/" + filters.projectId + "/invoices/new"}
          >
            Prepare invoice
          </a>
        ),
      )}
      {filters.projectId && (
        <div className="grid gap-3">
          {filters.state === "draft" && (
            <p
              id="check-drafts"
              role="status"
              tabIndex={-1}
              className="hidden rounded-xl border bg-card p-4 target:block"
            >
              The result is unknown. Check these drafts before you prepare another invoice.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold">Invoices</h2>
            <bdi>{projectLabels.get(filters.projectId)}</bdi>
            <a className="underline" href={path + "/projects/" + filters.projectId}>
              Back to project
            </a>
          </div>
        </div>
      )}
      <Prepare {...{ path, work, projectLabels, clientLabels }} />
      <Controls {...{ path, filters, projectLabels, clientLabels }} />
      <InvoiceList {...{ workspaceId, filters, initial }} />
    </main>
  );
}
