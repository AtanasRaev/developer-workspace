import { isId } from "../directory-read";
import type { SearchTasksInput, TaskSearch } from "@devws/contracts";
import type { TaskStatus } from "@devws/contracts/task-values";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from "../tasks/task-labels";

export const tabs = {
  my: "My tasks",
  personal: "Personal",
  team: "Team",
  all: "All tasks",
  archived: "Archived",
};
export const sorts = {
  updated: "Recently updated",
  created: "Newest",
  priority: "Priority",
  status: "Status",
};
export const filters = {
  type: "Type",
  priority: "Priority",
  status: "Status",
  project: "Project",
  assignee: "Assignee",
};
const filterKeys = Object.keys(filters) as (keyof typeof filters)[];
export const statuses = Object.keys(TASK_STATUS_LABELS) as TaskStatus[];
export type Option = { id: string; name: string };
export type ProjectOption = Option & { workspaceId?: string; archived?: boolean };
export type Scope = {
  userId: string;
  personal: string;
  unchecked?: string;
  teams: Option[];
  projects?: ProjectOption[] | null;
  members?: Option[] | null;
};
export type Controls = {
  tab: keyof typeof tabs;
  team?: string;
  unavailableAssignee?: boolean;
  view: "list" | "board";
  sort: keyof typeof sorts;
} & Partial<Record<keyof typeof filters, string>>;
export type Params = Record<string, string | string[] | undefined>;
export type Task = TaskSearch["items"][number];
export type Page = TaskSearch & { total: number };

function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([id, name]) => ({ id: id.toLowerCase(), name }));
}
function hasProjectFilter(tab: Controls["tab"]) {
  return tab === "team" || tab === "personal" || tab === "archived";
}
export function choices({ tab, view }: Controls, scope: Scope) {
  return {
    type: options(TASK_TYPE_LABELS),
    priority: options(TASK_PRIORITY_LABELS),
    status: view === "list" ? options(TASK_STATUS_LABELS) : undefined,
    project: hasProjectFilter(tab) ? scope.projects : undefined,
    assignee:
      tab === "team"
        ? [{ id: "me", name: "Me" }, { id: "none", name: "Unassigned" }, ...(scope.members ?? [])]
        : undefined,
  };
}
export function parse(params: Params, scope: Scope): Controls {
  const view = params.view === "board" ? "board" : "list";
  const sort = Object.keys(sorts).find(
    (key) => key === params.sort && !(view === "board" && key === "status"),
  );
  let tab = (Object.keys(tabs) as Controls["tab"][]).find((key) => key === params.tab) ?? "my";
  const team =
    tab === "team" || tab === "archived"
      ? scope.teams.find(
          (t) => t.id === params.team || (tab === "team" && params.team === undefined),
        )?.id
      : undefined;
  if (tab === "team" && !team) tab = "my";
  const controls: Controls = { tab, team, view, sort: (sort as Controls["sort"]) ?? "updated" };
  const allowed = choices(controls, scope);
  for (const field of filterKeys) {
    const value = allowed[field]?.find((o) => o.id === params[field]);
    if (value) controls[field] = value.id;
  }
  if (tab === "team" && params.assignee === scope.userId) controls.assignee = "me";
  if (tab === "team" && scope.members && isId(params.assignee) && !controls.assignee)
    controls.unavailableAssignee = true;
  return controls;
}
export function address(controls: Controls) {
  const params = new URLSearchParams();
  for (const key of ["tab", "team", "view", "sort", ...filterKeys] as const) {
    const value = controls[key];
    if (value && value !== "my" && value !== "updated" && value !== "list") params.set(key, value);
  }
  return "/app/tasks" + (params.size ? "?" + params : "");
}
// IDs can be present in a link even when the lookup failed. Never search with them.
export { isId };
export function uncheckedFilters(params: Params, scope: Scope) {
  const ids = new URLSearchParams();
  if (scope.projects === null && isId(params.project)) ids.set("project", params.project);
  if (scope.members === null && isId(params.assignee)) ids.set("assignee", params.assignee);
  return ids.toString();
}
export function nextAddress(
  current: Controls,
  next: Controls,
  scope: Scope,
  params: URLSearchParams,
) {
  if (current.tab !== next.tab || current.team !== next.team) return address(next);
  const target = { ...next };
  const ids = new URLSearchParams(uncheckedFilters(Object.fromEntries(params), scope));
  if (!current.project && hasProjectFilter(next.tab))
    target.project ??= ids.get("project") ?? undefined;
  if (!current.assignee && next.tab === "team")
    target.assignee ??= ids.get("assignee") ?? undefined;
  return address(target);
}
export function query(
  c: Controls,
  personal: string,
  status?: TaskStatus,
  text?: string,
  cursor?: string,
): SearchTasksInput {
  // Keep the field order of SearchTasksInput. The cursor identifies the serialized filters.
  const selected = status ?? (c.status?.toUpperCase() as TaskStatus | undefined);
  return {
    workspaceId: c.tab === "personal" ? personal : c.team,
    projectId: c.project,
    assignee: c.tab === "my" ? "me" : c.assignee,
    status: selected ? [selected] : undefined,
    type: c.type ? [c.type.toUpperCase() as Task["type"]] : undefined,
    priority: c.priority ? [c.priority.toUpperCase() as Task["priority"]] : undefined,
    archived: c.tab === "archived" ? "only" : "exclude",
    text: text?.trim() || undefined,
    sort: c.sort,
    limit: 20,
    cursor,
  };
}
export function total(counts: NonNullable<TaskSearch["countsByStatus"]>) {
  return counts.TODO + counts.IN_PROGRESS + counts.DONE;
}
export function taskPage(data: TaskSearch, input: SearchTasksInput, previous?: Page): Page {
  const counts = data.countsByStatus ?? previous?.countsByStatus;
  if (!counts) throw new Error("Missing task counts");
  const status = input.status?.[0];
  return { ...data, countsByStatus: counts, total: status ? counts[status] : total(counts) };
}
