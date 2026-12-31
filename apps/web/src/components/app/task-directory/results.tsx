import type { TaskStatus } from "@devws/contracts/task-values";
import { Icon } from "@/components/ui/icon";
import { ProjectMark } from "@/components/ui/project-mark";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from "../tasks/task-labels";
import type { Actions } from "./actions";
import { taskPath } from "./change";
import type { Controls, Task } from "./query";

export function Status({ value }: { value: TaskStatus }) {
  const colors = {
    TODO: "border-2 border-muted-foreground",
    IN_PROGRESS: "bg-info",
    DONE: "bg-success",
  };
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden="true" className={"size-2.5 shrink-0 rounded-full " + colors[value]} />
      {TASK_STATUS_LABELS[value]}
    </span>
  );
}

function fields(task: Task, tab: Controls["tab"], board = false) {
  const { workspace, project, assignee, priority, type, pullRequests, updatedAt } = task;
  const href = "/app" + taskPath(workspace.id, project.id) + "/" + task.id;
  return {
    Title: (
      <a
        className={
          "font-semibold text-foreground hover:underline " +
          (board ? "text-sm after:absolute after:inset-0" : "")
        }
        id={"task-" + task.id}
        aria-description={workspace.type === "TEAM" ? (assignee?.name ?? "Unassigned") : undefined}
        draggable={board ? false : undefined}
        href={href}
      >
        {task.title}
      </a>
    ),
    Project: <ProjectMark {...project} />,
    Workspace:
      tab === "personal" || tab === "team" ? null : (
        <span className="flex items-center gap-1">
          <Icon name={workspace.type === "TEAM" ? "team" : "person"} className="size-4" />
          {workspace.type === "TEAM" ? workspace.name : "Personal"}
        </span>
      ),
    Type: (
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        <Icon
          name={type === "BUG" ? "bug" : "layers"}
          className={type === "BUG" ? "size-4 text-destructive" : "size-4 text-accent-foreground"}
        />
        {TASK_TYPE_LABELS[type]}
      </span>
    ),
    Priority: (
      <span
        className={
          priority === "HIGH"
            ? "font-semibold whitespace-nowrap text-destructive"
            : "whitespace-nowrap"
        }
      >
        {TASK_PRIORITY_LABELS[priority]}
      </span>
    ),
    Status: board ? null : <Status value={task.status} />,
    Assignee:
      tab === "personal"
        ? null
        : workspace.type === "TEAM"
          ? (assignee?.name ?? "Unassigned")
          : "—",
    "Pull requests": (
      <span className="flex flex-wrap items-center gap-x-1.5">
        <span>
          <span className="sr-only">Pull requests </span>
          {pullRequests.count}
        </span>
        {pullRequests.items.map((item) => (
          <a
            key={item.url}
            className="relative inline-flex min-h-6 min-w-6 items-center justify-center text-accent-foreground underline"
            href={item.url}
            rel="noreferrer"
            target="_blank"
          >
            #{item.number}
          </a>
        ))}
      </span>
    ),
    Updated: (
      <time className="whitespace-nowrap" dateTime={updatedAt} title={updatedAt}>
        {updatedAt.slice(0, 10)}
      </time>
    ),
  };
}

export function TaskTable({
  items,
  tab,
  actions,
}: {
  items: Task[];
  tab: Controls["tab"];
  actions?: Actions;
}) {
  const rows = items.map((task) => {
    const cells = fields(task, tab);
    return Object.entries(
      actions
        ? {
            ...cells,
            Actions: <div className="flex justify-end">{actions.menu(task)}</div>,
          }
        : { ...cells, Project: null, Workspace: null, Updated: null },
    ).filter(([, value]) => value !== null);
  });
  return (
    <table
      className={
        "w-full border-separate border-spacing-0 text-left text-xs wrap-anywhere text-muted-foreground max-xl:block" +
        (actions ? " rounded-xl border bg-card" : " [&_th:first-child]:w-2/5")
      }
    >
      <caption className="sr-only">Tasks</caption>
      <thead className="max-xl:sr-only">
        <tr>
          {rows[0]!.map(([label]) => (
            <th
              key={label}
              scope="col"
              className="border-b px-2 py-3 font-medium whitespace-nowrap first:w-1/5 first:pl-4"
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-xl:block">
        {rows.map((row, i) => (
          <tr
            key={items[i]!.id}
            className="hover:bg-muted max-xl:grid max-xl:gap-2 max-xl:p-4 max-xl:sm:grid-cols-2 [&+tr]:border-t"
          >
            {row.map(([label, value]) => (
              <td
                key={label}
                className="max-xl:flex max-xl:items-start max-xl:justify-between max-xl:gap-3 max-xl:first:col-span-full max-xl:first:text-base xl:px-2 xl:py-4 xl:first:pl-4 xl:first:text-sm xl:[tr+tr_&]:border-t"
              >
                {label !== "Title" && (
                  <span aria-hidden="true" className="shrink-0 font-medium xl:hidden">
                    {label}
                  </span>
                )}
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Cards({
  items,
  tab,
  actions,
}: {
  items: Task[];
  tab: Controls["tab"];
  actions: Actions;
}) {
  return (
    <ul className="grid gap-3">
      {items.map((task) => {
        const f = fields(task, tab, true);
        return (
          <li
            key={task.id}
            {...actions.card(task)}
            className="relative grid grid-cols-1 gap-3 rounded-xl border bg-card p-4 text-xs wrap-anywhere text-muted-foreground shadow-sm focus-within:ring-2 focus-within:ring-ring hover:border-primary"
          >
            <div className="flex items-start justify-between gap-2">
              {f.Title}
              {actions.menu(task)}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {f.Project}
              {f.Workspace}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {f.Type}
              <span className="rounded-md bg-muted px-2 py-1">{f.Priority}</span>
              {f.Assignee}
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-t pt-2">
              <span className="flex gap-1">PRs {f["Pull requests"]}</span>
              {f.Updated}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
