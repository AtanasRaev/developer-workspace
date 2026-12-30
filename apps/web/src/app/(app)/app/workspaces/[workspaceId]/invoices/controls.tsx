import type { ExportWorkspaceInvoicesInput, UninvoicedWork } from "@devws/contracts";
import { SUPPORTED_PROJECT_CURRENCIES } from "@devws/contracts/project-values";
import { reportLabel } from "@/components/app/herdr-labels";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ProjectMark } from "../finances/chart";

type Choices = {
  path: string;
  projectLabels: Map<string, string>;
  clientLabels: Map<string, string>;
};
const field = "grid min-w-0 gap-1 font-medium";

export function Controls({
  path,
  filters,
  projectLabels,
  clientLabels,
}: Choices & { filters: ExportWorkspaceInvoicesInput }) {
  const action = path + "/invoices";
  function select(name: "clientId" | "projectId", title: string, choices: Map<string, string>) {
    return (
      <label className={field}>
        {title}
        <Select name={name} defaultValue={filters[name] ?? ""}>
          <option value="">All</option>
          {[...choices].map(([id, label]) => (
            <option key={id} value={id} dir="auto">
              {label}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <form
      action={action}
      method="get"
      autoComplete="off"
      className="grid grid-cols-2 items-end gap-3 rounded-xl border bg-card p-4 md:grid-cols-4"
    >
      {select("clientId", "Client", clientLabels)}
      {select("projectId", "Project", projectLabels)}
      <label className={field}>
        Currency
        <Select name="currency" defaultValue={filters.currency ?? ""}>
          <option value="">All</option>
          {SUPPORTED_PROJECT_CURRENCIES.map((code) => (
            <option key={code}>{code}</option>
          ))}
        </Select>
      </label>
      <label className={field}>
        Status
        <Select name="status" defaultValue={filters.overdue ? "overdue" : (filters.state ?? "")}>
          <option value="">All</option>
          <option value="draft">Draft</option>
          <option value="unpaid">Unpaid</option>
          <option value="partially_paid">Partially paid</option>
          <option value="paid">Paid</option>
          <option value="overdue">Overdue</option>
        </Select>
      </label>
      <label className={field + " max-sm:col-span-2"}>
        Start date
        <Input type="date" name="from" defaultValue={filters.from} />
      </label>
      <label className={field + " max-sm:col-span-2"}>
        End date
        <Input type="date" name="to" defaultValue={filters.to} />
      </label>
      <label className={field + " max-sm:col-span-2"}>
        Order
        <Select name="sort" defaultValue={filters.sort ?? "newest"}>
          <option value="newest">Newest first</option>
          <option value="due">Due date</option>
        </Select>
      </label>
      <div className="flex flex-wrap gap-2 max-sm:col-span-2">
        <Button type="submit">Apply</Button>
        <a className={buttonVariants({ variant: "outline" })} href={action}>
          Clear filters
        </a>
      </div>
    </form>
  );
}

export function Prepare({
  path,
  work,
  projectLabels,
  clientLabels,
}: Choices & { work: UninvoicedWork | null }) {
  const ready = work?.projects.filter((p) => p.currencies.some((c) => c.ready.seconds > 0));
  return (
    <details id="prepare" className="rounded-xl border bg-card p-4">
      <summary className="cursor-pointer font-semibold">Prepare an invoice</summary>
      <p className="my-3 text-muted-foreground">
        Work ready to invoice covers all time. Invoice filters and search do not change this list.
      </p>
      {!ready ? (
        <p>
          More than 500 projects have work in the report. Open a project in{" "}
          <a className="underline" href={path + "/projects"}>
            Projects
          </a>{" "}
          to prepare an invoice.
        </p>
      ) : !ready.length ? (
        <p>
          No work is ready to invoice.{" "}
          <a className="underline" href={path + "/projects"}>
            Open Projects
          </a>{" "}
          to check billable time and rates.
        </p>
      ) : (
        ready.map((p) => {
          const project = path + "/projects/" + p.projectId;
          return (
            <div key={p.projectId} className="grid gap-2 border-t py-3 sm:grid-cols-3">
              <a
                className="w-fit font-medium underline"
                href={project + (p.client ? "/invoices/new" : "")}
              >
                <ProjectMark
                  id={p.projectId}
                  name={reportLabel(projectLabels, {
                    id: p.projectId,
                    name: p.projectName,
                    archived: p.archived,
                  })}
                  color={p.projectColor}
                  icon={p.projectIcon}
                />
                {!p.client && "Assign a client first"}
              </a>
              <div>{p.client ? <bdi>{reportLabel(clientLabels, p.client)}</bdi> : "No client"}</div>
              <div className="tabular-nums sm:text-right">
                {p.currencies.map(
                  (c) =>
                    c.ready.seconds > 0 && (
                      <p key={c.currency}>
                        {c.ready.amount} {c.currency}
                      </p>
                    ),
                )}
              </div>
            </div>
          );
        })
      )}
    </details>
  );
}
