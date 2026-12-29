import Link from "next/link";
import { ProjectMark } from "@/components/ui/project-mark";
import { Icon } from "@/components/ui/icon";
import { formatDuration } from "../time-entries/duration";
import { periods, type Action, type Controls, type Project } from "./directory";
import { Actions } from "./menus";

function Tasks({ taskStatusCounts: { TODO, IN_PROGRESS, DONE } }: Project) {
  const total = TODO + IN_PROGRESS + DONE;
  const percent = total ? Math.round((100 * DONE) / total) : 0;
  return (
    <div className="grid gap-2 text-xs tabular-nums">
      <div className="flex flex-wrap justify-between gap-1">
        <span className="text-muted-foreground">Tasks completed</span>
        <strong>{total ? DONE + " / " + total + " · " + percent + "%" : "No tasks"}</strong>
      </div>
      <svg aria-hidden="true" height="6" className="w-full rounded-full bg-muted">
        <rect height="6" width={percent + "%"} className="fill-success" />
        {total > 0 && (
          <rect
            height="6"
            x={percent + "%"}
            width={(100 * IN_PROGRESS) / total + "%"}
            className="fill-info"
          />
        )}
      </svg>
      <dl className="flex flex-wrap justify-between gap-2">
        {(["To do", "In progress", "Done"] as const).map((text, index) => (
          <div key={text} className="flex items-center gap-1">
            <span
              aria-hidden="true"
              className={
                [
                  "size-2 rounded-full border border-muted-foreground",
                  "size-2 rounded-full bg-info",
                  "size-2 rounded-full bg-success",
                ][index]
              }
            />
            <dt className="text-muted-foreground">{text}</dt>
            <dd className="font-semibold">{[TODO, IN_PROGRESS, DONE][index]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Budget({ budget: item }: Project) {
  if (item === "loading") return <>Loading…</>;
  if (item === undefined) return <>Unavailable</>;
  if (!item) return <>No budget</>;
  return (
    <div className="tabular-nums">
      {item.used} / {item.budget.amount} {item.budget.currency} ·{" "}
      {item.usagePercent === null ? "Unavailable" : item.usagePercent + "%"}
      {item.unratedSeconds > 0 && (
        <p className="text-warning">Unpriced time: {formatDuration(item.unratedSeconds)}</p>
      )}
      {item.otherCurrencies.map((c) => (
        <p className="text-muted-foreground" key={c.currency}>
          Excluded from usage: {c.amount} {c.currency}
        </p>
      ))}
    </div>
  );
}

function Shared({ shared }: Project) {
  if (shared === "loading") return <>Loading…</>;
  if (!shared) return <>Unavailable</>;
  return shared.length ? (
    shared.map(({ name, state }, i) => (
      <p key={i}>
        <bdi>{name}</bdi> ·{" "}
        <span className={state === "Working" ? "text-success" : "text-warning"}>{state}</span>
      </p>
    ))
  ) : (
    <>No shared status</>
  );
}

type Props = {
  items: Project[];
  path: string;
  period: Controls["period"];
  team: boolean;
  open: (action: Action) => void;
};

function rows({ items, path, period, team, open }: Props) {
  return items.map((project) => {
    const { id, repository, tracked } = project;
    return {
      id,
      name: (
        <Link
          href={path + "/" + id}
          className="block rounded-md text-base font-semibold hover:underline [&_svg]:size-8"
        >
          <ProjectMark {...project} />
        </Link>
      ),
      repo: (
        <p className="text-xs text-muted-foreground">
          {repository ? (
            <>
              <bdi>{repository.name ?? "Repository"}</bdi> ·{" "}
              <span className={repository.status === "connected" ? "text-success" : "text-warning"}>
                {repository.status === "connected" ? "Connected" : "Needs attention"}
              </span>
            </>
          ) : (
            "No repository"
          )}
        </p>
      ),
      tasks: <Tasks {...project} />,
      time:
        period &&
        (tracked === "loading"
          ? "Loading…"
          : tracked
            ? formatDuration(tracked[period]) || "0 h"
            : "Unavailable"),
      budget: period && <Budget {...project} />,
      status: team && <Shared {...project} />,
      actions: (
        <Actions
          path={path}
          project={project}
          manage={period ? (kind) => open({ kind, project }) : undefined}
        />
      ),
    };
  });
}
type Row = ReturnType<typeof rows>[number];
function Tile({ row, period }: { row: Row; period: Controls["period"] }) {
  return (
    <li className="flex min-w-0 flex-col gap-5 rounded-xl border bg-card p-5 text-sm wrap-anywhere shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="grid min-w-0 gap-1">
          {row.name}
          {row.repo}
        </div>
        {row.actions}
      </div>
      {row.tasks}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3 border-t pt-4 text-xs font-medium">
        {period && (
          <>
            <div>
              <p className="mb-1 flex items-center gap-1 text-muted-foreground">
                <Icon name="time" />
                {periods[period]}
              </p>
              {row.time}
            </div>
            <div>
              <p className="mb-1 flex items-center gap-1 text-muted-foreground">
                <Icon name="report" />
                Lifetime budget
              </p>
              {row.budget}
            </div>
          </>
        )}
        {row.status && (
          <div className="grow">
            <p className="mb-1 text-muted-foreground">Shared status</p>
            {row.status}
          </div>
        )}
      </div>
    </li>
  );
}

export function Grid(props: Props) {
  return (
    <ul
      aria-label="Projects"
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18.5rem),1fr))] gap-4"
    >
      {rows(props).map((row) => (
        <Tile key={row.id} row={row} period={props.period} />
      ))}
    </ul>
  );
}
export function ProjectTable(props: Props) {
  const { period, team } = props;
  return (
    <table className="w-full table-fixed rounded-xl border bg-card text-left text-sm wrap-anywhere max-xl:block [&_td]:p-3 [&_th]:p-3">
      <caption className="sr-only">Projects</caption>
      <thead className="bg-muted text-xs text-muted-foreground max-xl:sr-only">
        <tr>
          <th className="w-[24%]">Project</th>
          <th>Tasks</th>
          {period && (
            <>
              <th className="w-28">Tracked · {periods[period]}</th>
              <th>Lifetime budget</th>
            </>
          )}
          {team && <th>Shared status</th>}
          <th className="w-20">Actions</th>
        </tr>
      </thead>
      <tbody className="divide-y max-xl:block">
        {rows(props).map((r) => (
          <tr
            key={r.id}
            className="max-xl:grid max-xl:grid-cols-[minmax(0,1fr)_auto] max-xl:[&_td]:col-span-full"
          >
            <td className="max-xl:col-end-2!">
              <div className="grid gap-1">
                {r.name}
                {r.repo}
              </div>
            </td>
            <td>{r.tasks}</td>
            {period && (
              <>
                <td>
                  <span className="xl:hidden">{periods[period]} · </span>
                  {r.time}
                </td>
                <td>
                  <span className="xl:hidden">Lifetime budget · </span>
                  {r.budget}
                </td>
              </>
            )}
            {team && (
              <td>
                <span className="block font-medium xl:hidden">Shared status</span>
                {r.status}
              </td>
            )}
            <td className="max-xl:col-start-2! max-xl:row-start-1">{r.actions}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
