import type { ReactNode } from "react";
import { CardHeader } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { ProgressBar } from "@/components/ui/summary";
import { money, shortDuration } from "@/lib/display-values";
import { defaultProjectMark, projectColorName, projectColors } from "@/lib/project-mark";
import { formatDuration } from "../time-entries/duration";
import { periods, type Action, type Controls, type Project } from "./directory";
import { Actions } from "./menus";

function Hint({
  text,
  children,
  align = "left",
}: {
  text: string;
  children: ReactNode;
  align?: "left" | "right" | "center";
}) {
  return (
    <span
      tabIndex={0}
      className={"project-hint " + align}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.dataset.hide = "true";
      }}
      onFocus={(e) => delete e.currentTarget.dataset.hide}
      onMouseEnter={(e) => delete e.currentTarget.dataset.hide}
    >
      <span className="hint-text">{text}</span>
      <span aria-hidden="true" className="min-w-0">
        {children}
      </span>
    </span>
  );
}

function Tasks({ project, list }: { project: Project; list: boolean }) {
  const { TODO, IN_PROGRESS, DONE } = project.taskStatusCounts;
  const total = TODO + IN_PROGRESS + DONE;
  const detail = ["To do", "In progress", "Done"];
  const values = [TODO, IN_PROGRESS, DONE];
  const bar = <ProgressBar done={DONE} total={total} />;
  const percent = Math.round((DONE * 100) / total);
  const fraction = total ? (
    <>
      <b>
        {DONE} / {total}
      </b>{" "}
      · {percent}%
    </>
  ) : (
    "No tasks"
  );
  if (list)
    return (
      <div className="completion flex items-center gap-2">
        {total > 0 && bar}
        <Hint
          text={
            (total ? DONE + " / " + total + " · " + percent + "%" : "No tasks") +
            " · " +
            detail.map((label, i) => label + " " + values[i]).join(" · ")
          }
          align="center"
        >
          {fraction}
        </Hint>
      </div>
    );
  return (
    <div className="completion mt-[20px] mb-[14px] px-[19px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <Icon name="tasks" className="size-3.5" />
        Tasks completed<span className="ml-auto">{fraction}</span>
      </div>
      {bar}
      <dl className="mt-3 flex flex-wrap justify-between gap-1.5">
        {detail.map((label, i) => (
          <div key={label} className="flex items-center gap-1.5">
            <dt className="flex items-center gap-1.5">
              <span
                aria-hidden
                className={
                  "grid size-3 place-items-center rounded-full border border-current " +
                  ["", "text-info", "text-success"][i]
                }
              >
                {i === 1 ? (
                  <span className="size-1 rounded-full bg-current" />
                ) : i === 2 ? (
                  <Icon name="check" className="size-2.5" />
                ) : null}
              </span>
              {label}
            </dt>
            <dd className="font-semibold text-foreground">{values[i]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Tracked({
  project: { tracked },
  period,
}: {
  project: Project;
  period: NonNullable<Controls["period"]>;
}) {
  if (tracked === "loading") return <>Loading…</>;
  if (!tracked) return <>Unavailable</>;
  const seconds = tracked[period];
  return <Hint text={formatDuration(seconds) || "0 h"}>{shortDuration(seconds)}</Hint>;
}

function Budget({ project: { budget: item }, list }: { project: Project; list: boolean }) {
  let value: ReactNode;
  let percent = "";
  if (item === "loading") value = "Loading…";
  else if (item === undefined) value = "Unavailable";
  else if (!item) value = "No budget";
  else {
    const { budget, used, usagePercent, unratedSeconds, otherCurrencies } = item;
    const amount = money(budget.amount, budget.currency);
    const details = [
      used +
        " / " +
        money(budget.amount, budget.currency, "exact") +
        " · " +
        (usagePercent === null ? "Usage unavailable" : usagePercent + "%"),
    ];
    const notes: string[] = [];
    if (unratedSeconds) {
      details.push("Unpriced time: " + formatDuration(unratedSeconds));
      notes.push("Unpriced");
    }
    for (const c of otherCurrencies)
      details.push("Excluded from usage: " + money(c.amount, c.currency, "exact"));
    if (otherCurrencies.length)
      notes.push(otherCurrencies.map((c) => c.currency).join(", ") + " ≠ " + budget.currency);
    if (usagePercent === null) notes.push("Usage unavailable");
    else if (!notes.length)
      percent =
        " · " +
        Number(usagePercent).toLocaleString("en-US", {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }) +
        "%";
    value = (
      <Hint text={details.join(" · ")} align="center">
        {notes.length
          ? amount + " · " + notes.join(" · ")
          : money(used, budget.currency) + " / " + amount}
        {list && percent && <span className="text-muted-foreground">{percent}</span>}
      </Hint>
    );
  }
  return (
    <>
      {!list && (
        <div className="project-basis">
          <Icon name="wallet" className="size-3.5" />
          Lifetime budget{percent}
        </div>
      )}
      {value}
    </>
  );
}

function Shared({ shared }: Project) {
  if (shared === "loading") return <>Loading…</>;
  if (!shared) return <>Unavailable</>;
  if (!shared.length)
    return <span className="text-xs font-normal text-muted-foreground">No shared status</span>;
  const title = shared.map((s) => s.name + " · " + s.state).join(", ");
  return (
    <Hint text={title} align="right">
      <span className="flex -space-x-1">
        {shared.slice(0, 3).map(({ name, state }, i) => {
          const parts = name.trim().split(/\s+/);
          const initials = [parts[0], parts.length > 1 ? parts.at(-1) : ""]
            .map((s) => [...s!][0])
            .join("")
            .toUpperCase();
          return (
            <span key={i} className="project-avatar">
              {initials}
              <span
                className={
                  "absolute right-0 bottom-0 size-2 rounded-full border border-card " +
                  (state === "Working" ? "bg-success" : "bg-warning")
                }
              />
            </span>
          );
        })}
        {shared.length > 3 && <span className="project-avatar">+{shared.length - 3}</span>}
      </span>
    </Hint>
  );
}

function Repository({
  repository: repo,
  full,
}: {
  repository: Project["repository"];
  full: boolean;
}) {
  if (!repo) return <span className="text-muted-foreground">No repository</span>;
  const name = repo.name ?? "Repository";
  const attention = repo.status !== "connected";
  return (
    <Hint text={name + (attention ? " · Needs attention" : " · Connected")}>
      <span className="flex items-center gap-1 text-muted-foreground">
        <Icon name="githubMark" className="size-3.5" />
        <bdi className="truncate">{full ? name : name.split("/").at(-1)}</bdi>
        {attention && <Icon name="warning" className="size-3.5 text-warning" />}
      </span>
    </Hint>
  );
}

type Props = {
  items: Project[];
  path: string;
  period: Controls["period"];
  team: boolean;
  open: (action: Action) => void;
};
function rows({ items, path, period, team, open }: Props, list: boolean) {
  const names = new Map<string, number>();
  const short = (p: Project) => p.repository?.name?.split("/").at(-1)?.toLowerCase() ?? "";
  for (const project of items) names.set(short(project), (names.get(short(project)) ?? 0) + 1);
  return items.map((project) => {
    const { id, color, icon, name } = project;
    const fallback = defaultProjectMark(id);
    const tint = projectColors[color ? projectColorName(color) : fallback.color];
    const mark = (
      <Icon name={icon ?? fallback.icon} className={tint + (list ? " size-4" : " size-6")} />
    );
    return {
      id,
      tint,
      name: (
        <a
          className="relative flex min-w-0 items-center gap-2 font-semibold text-foreground hover:underline"
          href={path + "/" + id}
        >
          {list ? (
            mark
          ) : (
            <span
              className={
                "project-emblem absolute top-0 -left-[51px] grid size-[39px] place-items-center rounded-[9px] " +
                tint
              }
            >
              {mark}
            </span>
          )}
          <bdi className="truncate" title={name}>
            {name}
          </bdi>
        </a>
      ),
      repo: <Repository repository={project.repository} full={names.get(short(project))! > 1} />,
      tasks: <Tasks project={project} list={list} />,
      time: period && <Tracked project={project} period={period} />,
      budget: period && <Budget project={project} list={list} />,
      shared: team && (list || !period || project.shared?.length !== 0) && <Shared {...project} />,
      actions: (
        <div className="project-actions">
          <Actions
            path={path}
            project={project}
            manage={period ? (kind) => open({ kind, project }) : undefined}
          />
        </div>
      ),
    };
  });
}

export function Grid(props: Props) {
  return (
    <ul aria-label="Projects" className="project-grid grid gap-4 text-[12.5px] tabular-nums">
      {rows(props, false).map((r) => (
        <li
          key={r.id}
          className="flex min-w-0 flex-col rounded-[10px] border bg-card wrap-anywhere"
        >
          <CardHeader className="grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0 pt-[18px] pr-[19px] pl-[70px]">
            <div className="text-base leading-5 tracking-tight">{r.name}</div>
            <div className="row-span-2 -mt-1 -mr-2 self-start">{r.actions}</div>
            <div className="flex min-w-0">{r.repo}</div>
          </CardHeader>
          <div className={r.tint}>{r.tasks}</div>
          {(props.period || props.team) && (
            <div className="mt-auto flex min-h-16 flex-wrap items-center justify-between gap-2 border-t px-[19px] py-3 text-[13px] leading-[18px] font-semibold">
              {props.period && (
                <>
                  <div>
                    <div className="project-basis">
                      <Icon name="time" className="size-3.5" />
                      {periods[props.period]}
                    </div>
                    {r.time}
                  </div>
                  <div className="min-w-0">{r.budget}</div>
                </>
              )}
              {props.team && <div className="flex items-center">{r.shared}</div>}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

type Order = {
  sort: Controls["sort"];
  link: (change: Partial<Controls>, selected: boolean, label: ReactNode) => ReactNode;
};
export function ProjectTable(props: Props & Order) {
  const { period, team, sort, link } = props;
  function heading(key: "name" | "repository" | "completion", title: string) {
    const reverse = ("-" + key) as Controls["sort"];
    const direction = sort === key ? "ascending" : sort === reverse ? "descending" : undefined;
    const next = direction === "ascending" || (!direction && key === "completion") ? reverse : key;
    return (
      <th scope="col" aria-sort={direction}>
        {link(
          { sort: next },
          false,
          <>
            {title}
            <span className="sr-only">, sort {next === key ? "ascending" : "descending"}</span>
            {direction ? (
              <span aria-hidden>{direction === "ascending" ? "↑" : "↓"}</span>
            ) : (
              <Icon name="sort" className="size-3.5" />
            )}
          </>,
        )}
      </th>
    );
  }
  const tracked = "Tracked · " + (period ? periods[period] : "");
  return (
    <table className="project-table w-full table-fixed border-separate border-spacing-0 rounded-[10px] border bg-card text-left text-[12.5px] wrap-anywhere tabular-nums">
      <caption className="sr-only">Projects</caption>
      <thead>
        <tr>
          {heading("name", "Project")}
          {heading("repository", "Repository")}
          {heading("completion", "Task completion")}
          {period && (
            <>
              <th scope="col">{tracked}</th>
              <th scope="col">Lifetime budget</th>
            </>
          )}
          {team && <th scope="col">Working members</th>}
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {rows(props, true).map((r) => (
          <tr key={r.id}>
            <td>{r.name}</td>
            <td>
              <span className="project-label">Repository</span>
              {r.repo}
            </td>
            <td>
              <span className="project-label">Task completion</span>
              <div className={r.tint}>{r.tasks}</div>
            </td>
            {period && (
              <>
                <td>
                  <span className="project-label">{tracked}</span>
                  {r.time}
                </td>
                <td>
                  <span className="project-label">Lifetime budget</span>
                  {r.budget}
                </td>
              </>
            )}
            {team && (
              <td>
                <span className="project-label">Working members</span>
                {r.shared}
              </td>
            )}
            <td>{r.actions}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Footer({
  count,
  total,
  team,
  owner,
}: {
  count: number;
  total: number;
  team: boolean;
  owner: boolean;
}) {
  return (
    <footer className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <span>
        {count} of {total} projects
      </span>
      {owner && (
        <span className="flex items-center gap-2 border-l pl-3">
          <Icon name="time" className="size-3.5" />
          Completed sessions only
        </span>
      )}
      {team && (
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="size-1.5 rounded-full bg-success" />
          Working
          <span className="ml-1 size-1.5 rounded-full bg-warning" />
          Paused
          <span className="border-l pl-2">
            <Hint
              align="right"
              text="Shared statuses only. Only people who share their status and project appear here. Others may also be working."
            >
              Shared statuses only
            </Hint>
          </span>
        </div>
      )}
    </footer>
  );
}
