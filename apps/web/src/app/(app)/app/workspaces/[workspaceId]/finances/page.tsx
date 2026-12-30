import { financePeriod, firstDue } from "@/components/app/finance-data";
import { historyLabels } from "@/components/app/herdr-labels";
import type { Params } from "@/components/app/work-history/query";
import { ApiError } from "@/lib/api/errors";
import { localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { getDevelopmentCostReport } from "@/modules/finance/development-cost-report";
import { getFinanceHistory } from "@/modules/finance/finance-history";
import { ownerRead } from "@/modules/finance/owner-read";
import { getUninvoicedWork } from "@/modules/finance/uninvoiced-work";
import { invoiceClock } from "@/modules/invoices/clock";
import { searchWorkspaceInvoices } from "@/modules/invoices/search";
import { FinanceHeader } from "../finance-header";
import { loadProjectPage } from "../projects/page-data";
import { Controls } from "./controls";
import { Earnings, Invoices, Metrics, ProjectWork } from "./figures";

export const metadata = { title: "Finances · DevAxis" };

async function limited<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ApiError && error.code === "DEVELOPMENT_COST_REPORT_LIMIT") return null;
    throw error;
  }
}

export default async function FinancesPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const path = `/app/workspaces/${workspaceId}`;
  const header = (
    <FinanceHeader workspaceId={workspaceId} userId={principal.userId} current="finances" />
  );
  const layout = "grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere";
  const { clock, projects, clients } = await loadProjectPage(() =>
    ownerRead(principal, workspaceId, async (db, id, userId) => {
      const where = { workspaceId: id };
      const orderBy = [{ name: "asc" }, { id: "asc" }] as const;
      return {
        clock: await invoiceClock(db, userId, "read"),
        projects: await db.project.findMany({
          where,
          orderBy: [...orderBy],
          select: { id: true, name: true, archivedAt: true, clientId: true },
        }),
        clients: await db.client.findMany({
          where,
          orderBy: [...orderBy],
          select: { id: true, name: true },
        }),
      };
    }),
  );
  const { local } = localCalendar(clock.now, clock.timezone);
  const period = financePeriod(await searchParams, local.toPlainDate());
  const projectLabels = historyLabels(projects.map((p) => ({ ...p, archived: !!p.archivedAt })));
  const clientLabels = historyLabels(clients);
  const invalid = (
    <main id="main-content" tabIndex={-1} className={layout}>
      {header}
      <p>
        Check the filters and dates. Select up to 366 days. The end date must be on or after the
        start date.
      </p>
      <a className="w-fit underline" href={path + "/finances"}>
        Back to this month
      </a>
    </main>
  );
  if (!period) return invalid;
  const { filters, dates, interval } = period;
  const { projectId, clientId, currency } = filters;
  if ((projectId && !projectLabels.has(projectId)) || (clientId && !clientLabels.has(clientId)))
    return invalid;
  const range = { start: dates.from, end: dates.to };
  const due = { ...filters, limit: 5, sort: "due" as const };
  const [history, work, cost, latest, unpaid, partial] = await loadProjectPage(() =>
    Promise.all([
      getFinanceHistory(principal, workspaceId, { ...filters, ...dates, interval }),
      limited(getUninvoicedWork(principal, workspaceId, { projectId, clientId, ...range })),
      limited(getDevelopmentCostReport(principal, workspaceId, { ...range, dates: "local" })),
      searchWorkspaceInvoices(principal, workspaceId, { ...filters, ...dates, limit: 5 }),
      searchWorkspaceInvoices(principal, workspaceId, { ...due, state: "unpaid" }),
      searchWorkspaceInvoices(principal, workspaceId, { ...due, state: "partially_paid" }),
    ]),
  );
  const ids = new Set(
    projects
      .filter((p) => (!projectId || p.id === projectId) && (!clientId || p.clientId === clientId))
      .map((p) => p.id),
  );
  const rows = cost?.projects.filter((p) => ids.has(p.projectId));
  const balances = latest.allTimeTotals ?? [];
  const codes = new Set(
    [
      ...history.series.map((s) => s.currency),
      ...balances.map((b) => b.currency),
      ...(work?.projects.flatMap((p) => p.currencies.map((c) => c.currency)) ?? []),
    ].filter((code) => !currency || code === currency),
  );
  const currencies = [...codes].sort();
  const empty =
    !codes.size &&
    work &&
    rows &&
    !rows.some((p) => p.unratedBillableSeconds) &&
    !work.projects.some((p) => p.blocked.noRate.seconds || p.blocked.mixedCurrency.seconds);
  return (
    <main id="main-content" tabIndex={-1} className={layout}>
      {header}
      <Controls
        {...{ period, projectLabels, clientLabels, history }}
        now={clock.now}
        path={path + "/finances"}
      />
      {empty ? (
        <p className="rounded-xl border p-6">
          No financial activity matches this view. Save billable time with a rate to see estimated
          earnings. Finalize invoices and record payments to see the amounts here.
        </p>
      ) : (
        <>
          <Metrics {...{ history, balances, currencies }} />
          {currencies.map((code) => {
            const series = history.series.find((s) => s.currency === code);
            return series && <Earnings key={code} {...{ series, history }} />;
          })}
          <ProjectWork {...{ rows, work, currency, path, projectLabels, codes }} />
          <Invoices items={latest.items} path={path} recent />
          <Invoices items={firstDue([...unpaid.items, ...partial.items])} path={path} />
        </>
      )}
    </main>
  );
}
