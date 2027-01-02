import { PageHead } from "@/components/app/shell/page-head";
import { InvoiceListQuery } from "@devws/contracts";
import { notFound } from "next/navigation";
import { historyLabels } from "@/components/app/herdr-labels";
import { formatDuration } from "@/components/app/time-entries/duration";
import { ProjectMark } from "@/components/ui/project-mark";
import { localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { getUninvoicedWork } from "@/modules/finance/uninvoiced-work";
import { getInvoicePicker } from "@/modules/invoices";
import { financeChoices } from "../../../../finance-choices";
import { FinanceHeader } from "../../../../finance-header";
import { loadProjectPage } from "../../../page-data";
import { InvoicePickerForm } from "./picker";

export const metadata = { title: "Prepare invoice · DevAxis" };

export default async function InvoicePickerPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const scope = await params;
  const { workspaceId } = scope;
  const projectId = scope.projectId.toLowerCase();
  const query = InvoiceListQuery.safeParse(await searchParams);
  if (!query.success) notFound();
  const { after } = query.data;
  const [picker, { projects, clients, clock }] = await Promise.all([
    loadProjectPage(() => getInvoicePicker(principal, scope, after)),
    financeChoices(principal, workspaceId),
  ]);
  const { projectName, projectIcon, projectColor, client, entries, nextAfter } = picker;
  const current = projects.find((p) => p.id === projectId);
  if (!current) notFound();
  const archived = !!current.archivedAt;
  // Use the names from the picker if a rename occurred between the two reads.
  const projectLabels = historyLabels([
    ...projects.map((p) => ({ ...p, archived: !!p.archivedAt })),
    { id: projectId, name: projectName, archived },
  ]);
  const clientLabels = client && historyLabels([...clients, client], "client");
  // Pages use stable IDs. Only the visible rows follow work time.
  entries.sort((a, b) => b.startsAt.localeCompare(a.startsAt) || b.id.localeCompare(a.id));
  const { local, timeZoneFallback } = localCalendar(clock.now, clock.timezone);
  const root = "/app/workspaces/" + workspaceId;
  const project = root + "/projects/" + projectId;
  const list = root + "/invoices?projectId=" + projectId;
  const path = project + "/invoices/new";
  const work =
    client && !entries.length && !after
      ? (await loadProjectPage(() => getUninvoicedWork(principal, workspaceId, { projectId })))
          .projects[0]
      : undefined;
  const drafts = work?.currencies.some((c) => c.draft.invoices > 0);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere"
    >
      <FinanceHeader
        workspaceId={workspaceId}
        userId={principal.userId}
        current="invoices"
        heading={
          <PageHead title="New" parent={{ href: list, label: "Invoices", icon: "wallet" }} />
        }
      />
      <div className="grid grid-cols-1 gap-4 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Prepare invoice</h1>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 [&_dd]:font-medium [&_dt]:text-xs [&_dt]:text-muted-foreground">
          <div>
            <dt>Project</dt>
            <dd>
              <ProjectMark
                id={projectId}
                name={projectLabels.get(projectId)!}
                color={projectColor}
                icon={projectIcon}
              />
            </dd>
          </div>
          <div>
            <dt>Client</dt>
            <dd>{client ? <bdi>{clientLabels?.get(client.id)}</bdi> : "No client assigned"}</dd>
          </div>
        </dl>
      </div>
      {!client && (
        <p>
          An invoice needs a client.{" "}
          <a className="underline" href={project + "/settings#client"}>
            {archived
              ? "Restore the project and assign a client first"
              : "Assign a client in project Settings"}
          </a>
          .
        </p>
      )}
      {timeZoneFallback && <p>The account time zone is unknown. Times use UTC.</p>}
      {(after || nextAfter) && (
        <p>Pages follow the order in which the work was recorded, newest first.</p>
      )}
      <InvoicePickerForm
        key={after ?? "first"}
        {...{ project, list, picker, after }}
        zone={local.timeZoneId}
      />
      {client && !entries.length && (
        <section className="grid gap-2 rounded-xl border bg-card p-4">
          <h3 className="font-semibold">No eligible billable time on this page.</h3>
          {!!work?.blocked.noRate.entries && (
            <p>Time without a complete rate · {formatDuration(work.blocked.noRate.seconds)}</p>
          )}
          {!!work?.blocked.mixedCurrency.entries && (
            <p>
              Time with several currencies in one entry ·{" "}
              {formatDuration(work.blocked.mixedCurrency.seconds)}
            </p>
          )}
          {drafts && (
            <p>
              Drafts already hold work on this project.{" "}
              <a className="underline" href={list + "&status=draft"}>
                Check drafts
              </a>
              .
            </p>
          )}
          <p>
            Only saved billable entries with a full rate in one currency and no invoice can go on a
            draft.
          </p>
          <a className="w-fit underline" href={project + "/time-entries"}>
            Check project time
          </a>
        </section>
      )}
      {(after || nextAfter) && (
        <nav aria-label="Entry pages" className="flex flex-wrap gap-4">
          {after && (
            <a className="underline" href={path}>
              First entries
            </a>
          )}
          {nextAfter && (
            <a className="underline" href={path + "?after=" + nextAfter}>
              More entries
            </a>
          )}
        </nav>
      )}
    </main>
  );
}
