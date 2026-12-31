import { trackedParts, type ReportProject } from "@/components/app/finance-data";
import { historyLabels } from "@/components/app/herdr-labels";
import { ProjectMark } from "../finances/chart";
import { duration } from "../finances/figures";
import { TimeBar } from "./time-bar";

const columns = [
  "Total tracked time",
  "Billable with a rate",
  "Billable without a rate",
  "Billable amount",
  "Finalized invoices",
  "Paid",
  "Open",
  "Budget used",
];

function ProjectRows({
  project,
  label,
  href,
}: {
  project: ReportProject;
  label: string;
  href: string;
}) {
  const parts = trackedParts(project);
  const rows = project.currencies.length ? project.currencies : [null];
  return (
    <tbody role="rowgroup" className="max-xl:grid max-xl:gap-3">
      {rows.map((row, index) => {
        const first = index === 0;
        const budget = row?.budget;
        const money = (amount?: string) =>
          amount && row ? amount + " " + row.currency : "No amount";
        const values = [
          first && duration(project.trackedSeconds),
          row ? duration(row.pricedBillableSeconds) : "No priced time",
          first && (
            <>
              {duration(project.unratedBillableSeconds)}
              {project.unratedBillableSeconds > 0 && (
                <a className="block underline" href={href + "/settings#current-hourly-rate"}>
                  Project rates
                </a>
              )}
            </>
          ),
          money(row?.billableAmount),
          money(row?.finalizedInvoiceTotal),
          money(row?.netPaid),
          money(row?.outstanding),
          budget ? budget.usagePercent + "% of " + money(budget.amount) : "Unavailable",
        ];
        return (
          <tr
            role="row"
            key={row?.currency ?? "none"}
            className="border-t bg-card max-xl:grid max-xl:gap-2 max-xl:rounded-xl max-xl:border max-xl:p-4"
          >
            <th
              role="rowheader"
              scope="row"
              className="text-left align-top font-normal xl:px-3 xl:py-4"
            >
              <h3 className="font-semibold">
                <a className="underline underline-offset-4" href={href}>
                  <ProjectMark
                    id={project.projectId}
                    name={label}
                    color={project.projectColor}
                    icon={project.projectIcon}
                  />
                </a>
              </h3>
              <p className="mt-1 text-xs font-medium">
                {row?.currency ?? "No currency"}
                {project.archived && " · Archived"}
              </p>
              {project.duplicateName && (
                <p className="mt-1 text-xs text-muted-foreground">Project ID {project.projectId}</p>
              )}
              {first && parts && (
                <div className="mt-3 grid grid-cols-1 gap-1">
                  <TimeBar {...parts} />
                  <span className="text-xs">Not billable · {duration(parts.nonbillable)}</span>
                </div>
              )}
            </th>
            {values.map((value, i) => (
              <td
                key={columns[i]}
                role="cell"
                className="text-right align-top max-xl:grid max-xl:grid-cols-2 max-xl:gap-2 max-xl:border-t max-xl:pt-2 xl:px-2 xl:py-4"
              >
                <span aria-hidden="true" className="text-left text-muted-foreground xl:sr-only">
                  {columns[i]}
                </span>
                <span>{value || "See first row"}</span>
              </td>
            ))}
          </tr>
        );
      })}
    </tbody>
  );
}

export function Projects({ path, projects }: { path: string; projects: ReportProject[] }) {
  const labels = historyLabels(projects.map((p) => ({ id: p.projectId, name: p.projectLabel })));
  const sorted = [...projects].sort(
    (a, b) => b.trackedSeconds - a.trackedSeconds || a.projectName.localeCompare(b.projectName),
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-muted-foreground">Tracked time, from left to right</span>
        {[
          ["Billable with a rate", "bg-primary"],
          ["Billable without a rate", "bg-amber-600 dark:bg-amber-400"],
          ["Not billable", "bg-muted-foreground"],
        ].map(([label, color]) => (
          <span key={label} className="inline-flex items-center gap-1">
            <span aria-hidden="true" className={"size-3 rounded-sm " + color} />
            {label}
          </span>
        ))}
      </div>
      <table
        role="table"
        aria-labelledby="projects"
        className="w-full table-fixed tabular-nums max-xl:grid max-xl:grid-cols-1 max-xl:gap-3 xl:text-[0.8125rem]"
      >
        <thead role="rowgroup" className="bg-muted text-xs max-xl:sr-only">
          <tr role="row">
            <th role="columnheader" scope="col" className="w-1/5 px-3 py-3 text-left">
              Project and currency
            </th>
            {columns.map((column) => (
              <th role="columnheader" scope="col" key={column} className="px-2 py-3 text-right">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {sorted.map((project) => (
          <ProjectRows
            key={project.projectId}
            project={project}
            label={labels.get(project.projectId)!}
            href={path + "/projects/" + project.projectId}
          />
        ))}
      </table>
      <p className="text-muted-foreground">
        Billable amounts exclude time without a rate.{" "}
        <strong>Period usage against the current budget</strong> is available only for a positive
        budget in the same currency.
      </p>
    </>
  );
}
