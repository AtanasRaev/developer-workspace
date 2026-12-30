import { InvoiceListQuery } from "@devws/contracts";
import { notFound } from "next/navigation";
import { formatDuration } from "@/components/app/time-entries/duration";
import { ProjectMark } from "@/components/ui/project-mark";
import { localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { getUninvoicedWork } from "@/modules/finance/uninvoiced-work";
import { loadInvoicePicker } from "@/modules/invoices";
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
  const { workspaceId, projectId } = scope;
  const query = InvoiceListQuery.safeParse(await searchParams);
  if (!query.success) notFound();
  const { after } = query.data;
  const { picker, archived, clock } = await loadProjectPage(() =>
    loadInvoicePicker(principal, scope, after),
  );
  const { projectName, projectIcon, projectColor, client, entries, nextAfter } = picker;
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
      <FinanceHeader workspaceId={workspaceId} userId={principal.userId} current="invoices" />
      <div className="grid grid-cols-1 gap-4 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">Prepare invoice</h2>
          <a href={list} className="underline">
            Back to invoices
          </a>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 [&_dd]:font-medium [&_dt]:text-xs [&_dt]:text-muted-foreground">
          <div>
            <dt>Project{archived && " · Archived"}</dt>
            <dd>
              <ProjectMark
                id={projectId}
                name={projectName}
                color={projectColor}
                icon={projectIcon}
              />
              <span className="text-xs text-muted-foreground">{projectId}</span>
            </dd>
          </div>
          <div>
            <dt>Client</dt>
            <dd>
              {client ? (
                <>
                  <bdi className="block">{client.name}</bdi>
                  <span className="text-xs text-muted-foreground">{client.id}</span>
                </>
              ) : (
                "No client assigned"
              )}
            </dd>
          </div>
        </dl>
      </div>
      {!client && (
        <p>
          An invoice needs a client.{" "}
          <a className="underline" href={project}>
            {archived
              ? "Restore the project and assign a client first"
              : "Assign a client on the project page"}
          </a>
          .
        </p>
      )}
      {timeZoneFallback && <p>The account time zone is unknown. Times use UTC.</p>}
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
