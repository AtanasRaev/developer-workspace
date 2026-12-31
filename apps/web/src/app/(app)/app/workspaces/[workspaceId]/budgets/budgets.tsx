"use client";
import type { ProjectBudgets, ProjectCurrency, ProjectItem } from "@devws/contracts";
import { useContext, useState } from "react";
import { SavedNotice } from "@/components/app/finance-feedback";
import { directoryReader } from "@/components/app/directory-read";
import { nameKey } from "@/components/app/name-key";
import { formatDuration } from "@/components/app/time-entries/duration";
import { AccessDenied } from "@/components/app/workspace-access";
import { Button } from "@/components/ui/button";
import { ProjectMark } from "@/components/ui/project-mark";
import { Figures, Filters } from "../finance-list";
import { BudgetDialog } from "./dialog";

type Totals = ProjectBudgets["projects"][number];
export type Row = Pick<ProjectItem, "id" | "name" | "color" | "icon" | "revision"> & {
  label: string;
  client: string;
  archived: boolean;
  budget?: Totals["budget"];
  totals?: Totals;
  blocked?: "unknown" | "conflict";
};

function Share({ percent }: { percent?: string | null }) {
  if (percent == null) return "Unknown";
  return (
    <>
      {percent}%
      <svg
        aria-hidden="true"
        viewBox="0 0 100 6"
        preserveAspectRatio="none"
        className="mt-2 h-1.5 w-full rounded-full bg-muted"
      >
        <rect height="6" width={Math.min(100, Number(percent))} className="fill-primary" />
      </svg>
    </>
  );
}

function byUsage(a: Row, b: Row) {
  // Compare the decimal strings without losing digits on very large percentages.
  const left = a.totals?.usagePercent ?? "",
    right = b.totals?.usagePercent ?? "";
  return (
    right.length - left.length ||
    (left === right ? a.name.localeCompare(b.name) : left < right ? 1 : -1)
  );
}

export function BudgetLimit({ path }: { path: string }) {
  return (
    <p>
      More than 500 projects have budgets. Open{" "}
      <a className="underline" href={path + "/projects"}>
        Projects
      </a>{" "}
      and select a project to check or change its budget.
    </p>
  );
}

export function Budgets({
  path,
  initial,
  currency,
  preferred,
}: {
  path: string;
  initial: Row[];
  currency?: ProjectCurrency;
  preferred?: ProjectCurrency;
}) {
  const [rows, setRows] = useState(initial);
  const [search, setSearch] = useState("");
  const [editing, edit] = useState<{ row: Row; remove: boolean }>();
  const [notice, setNotice] = useState<Row>();
  const deny = useContext(AccessDenied);
  const api = path.replace("/app/", "/api/v1/");
  const fundedCount = rows.filter((p) => p.budget).length;
  async function saved(row: Row) {
    edit(undefined);
    setRows((current) => current.map((p) => (p.id === row.id ? row : p)));
    setNotice(row);
    if (!row.budget || (fundedCount === 500 && !editing?.row.budget)) return;
    try {
      const response = await directoryReader(
        AbortSignal.timeout(15000),
        deny,
      )(api + "/project-budgets?projectId=" + row.id);
      const data: ProjectBudgets = (await response.json()).data;
      const totals = data.projects.find((p) => p.projectId === row.id);
      if (
        !totals ||
        totals.budget.currency !== row.budget.currency ||
        totals.budget.amount !== row.budget.amount
      )
        return;
      // A slower read must not undo a later save.
      setRows((current) => current.map((p) => (p === row ? { ...row, totals } : p)));
    } catch {
      // Keep the confirmed amount and the link to refresh the figures.
    }
  }
  const confirmation = notice && (
    <SavedNotice result={notice}>
      {notice.label} ·{" "}
      {notice.budget
        ? "Budget saved. " + notice.budget.amount + " " + notice.budget.currency
        : "Budget removed."}
    </SavedNotice>
  );
  if (fundedCount > 500)
    return (
      <>
        {confirmation}
        <BudgetLimit path={path} />
      </>
    );
  const matches = rows.filter((p) => nameKey(p.label + " " + p.client).includes(nameKey(search)));
  const funded = matches
    .filter((p) => p.budget && (!currency || p.budget.currency === currency))
    .sort(byUsage);
  const active = matches.filter((p) => !p.archived && !p.budget);
  const reload = path + "/budgets" + (currency ? "?currency=" + currency : "");
  function actions(row: Row) {
    if (row.blocked)
      return (
        <div className="grid gap-2">
          {row.blocked === "unknown" ? "Not confirmed" : "Changed elsewhere"}
          <a className="underline" href={reload}>
            Reload budgets
          </a>
        </div>
      );
    if (row.archived) return "Read only";
    if (!row.budget) return action(row);
    return (
      <div className="grid gap-2">
        {action(row)}
        {action(row, true)}
      </div>
    );
  }
  function action(row: Row, remove = false) {
    const text = remove ? "Remove budget" : row.budget ? "Change budget" : "Set budget";
    return (
      <Button
        className="px-1 text-[0.8125rem]"
        variant="outline"
        aria-label={text + " for " + row.label}
        onClick={() => edit({ row, remove })}
      >
        {text}
      </Button>
    );
  }
  function project(row: Row) {
    const href = path + "/projects/" + row.id;
    return (
      <div className="grid gap-2">
        <a href={href} className="underline underline-offset-4">
          <ProjectMark {...row} name={row.label} />
        </a>
        <p className="font-normal">{row.client}</p>
        <a
          href={href + "/settings#current-hourly-rate"}
          aria-label={"Project rates for " + row.label}
          className="w-fit font-normal underline"
        >
          Project rates
        </a>
      </div>
    );
  }
  return (
    <>
      <Filters
        label="Search projects or clients"
        path={path + "/budgets"}
        currency={currency}
        search={search}
        setSearch={setSearch}
      />
      <div>
        <h2 className="text-base font-semibold">Project budgets · All time</h2>
        <p className="text-muted-foreground">
          Used includes billable work in the budget currency. Other currencies and time without a
          rate are separate.
        </p>
      </div>
      {confirmation}
      {funded.length ? (
        <Figures
          label="Project budgets"
          columns={[
            "Project and client",
            "Budget",
            "Used",
            "Remaining",
            "Share used",
            "Other work",
            "Actions",
          ]}
          rows={funded.map((row) => {
            if (row.blocked === "unknown")
              return {
                key: row.id,
                heading: project(row),
                values: ["Unknown", "Unknown", "Unknown", "Unknown", "Unknown", actions(row)],
              };
            const { budget, totals } = row;
            const money = (amount?: string) =>
              amount ? amount + " " + budget!.currency : "Unknown";
            return {
              key: row.id,
              heading: project(row),
              values: [
                money(budget!.amount),
                money(totals?.used),
                totals?.remaining.startsWith("-") ? (
                  <strong>Over budget by {money(totals.remaining.slice(1))}</strong>
                ) : (
                  money(totals?.remaining)
                ),
                <Share key="share" percent={totals?.usagePercent} />,
                totals ? (
                  <div key="other" className="grid gap-1">
                    {totals.otherCurrencies.map((c) => (
                      <p key={c.currency}>
                        {c.amount} {c.currency}
                      </p>
                    ))}
                    <p>{formatDuration(totals.unratedSeconds) || "0 s"} without a rate</p>
                  </div>
                ) : (
                  <a key="reload" href={reload} className="underline">
                    Unknown. Refresh figures
                  </a>
                ),
                actions(row),
              ],
            };
          })}
        />
      ) : (
        <p>No matching budgets.</p>
      )}
      <h2 className="text-base font-semibold">Projects without a budget</h2>
      {active.length ? (
        <ul className="divide-y rounded-xl border bg-card">
          {active.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              {project(row)}
              {actions(row)}
            </li>
          ))}
        </ul>
      ) : (
        <p>No matching active projects without a budget.</p>
      )}
      {editing && (
        <BudgetDialog
          {...editing}
          api={api}
          preferred={preferred}
          sending={() => setNotice(undefined)}
          close={(blocked) => {
            if (blocked)
              setRows((current) =>
                current.map((row) => (row.id === editing.row.id ? { ...row, blocked } : row)),
              );
            edit(undefined);
          }}
          saved={saved}
        />
      )}
    </>
  );
}
