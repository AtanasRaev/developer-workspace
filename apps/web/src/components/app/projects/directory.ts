import type {
  ProjectBudgets,
  ProjectFigures,
  ProjectListItem,
  SearchProjectsInput,
  SharedWorkStatuses,
} from "@devws/contracts";

export const filters = {
  all: "All projects",
  repository: "With repository",
  "no-repository": "Without repository",
  "open-tasks": "With open tasks",
  budget: "With budget",
} as const;
export const sorts = {
  updated: "Recently updated",
  newest: "Newest",
  oldest: "Oldest",
  name: "Name A–Z",
  "-name": "Name Z–A",
  repository: "Repository A–Z",
  "-repository": "Repository Z–A",
  completion: "Completion ↑",
  "-completion": "Completion ↓",
} as const;
export const periods = {
  today: "Today",
  week: "This week",
  month: "This month",
  allTime: "All time",
} as const;
export const limit = 12;
export type Controls = {
  archived: boolean;
  list: boolean;
  sort: keyof typeof sorts;
  filter?: SearchProjectsInput["filter"];
  period?: keyof typeof periods;
};
export function directoryControls(
  { archived, view, sort, period, filter }: Record<string, string | string[] | undefined>,
  owner: boolean,
): Controls {
  return {
    archived: archived === "true",
    filter:
      filter === "repository" ||
      filter === "no-repository" ||
      filter === "open-tasks" ||
      (owner && filter === "budget")
        ? filter
        : undefined,
    list: view === "list",
    sort:
      typeof sort === "string" && Object.hasOwn(sorts, sort)
        ? (sort as keyof typeof sorts)
        : "updated",
    ...(owner && {
      period:
        typeof period === "string" && Object.hasOwn(periods, period)
          ? (period as keyof typeof periods)
          : "month",
    }),
  };
}
export function query(
  { archived, sort, filter }: Controls,
  text?: string,
  cursor?: string,
): SearchProjectsInput {
  return {
    archived: archived ? "only" : "exclude",
    sort,
    filter,
    limit,
    text: text?.trim() || undefined,
    cursor,
  };
}
export function address(path: string, { archived, list, sort, period, filter }: Controls) {
  const params = new URLSearchParams();
  if (archived) params.set("archived", "true");
  if (list) params.set("view", "list");
  if (sort !== "updated") params.set("sort", sort);
  if (filter) params.set("filter", filter);
  if (period && period !== "month") params.set("period", period);
  return params.size ? path + "?" + params : path;
}
type Budget = Pick<
  ProjectBudgets["projects"][number],
  "budget" | "used" | "usagePercent" | "otherCurrencies" | "unratedSeconds"
>;
export type Details = {
  tracked?: ProjectFigures["projects"][number]["trackedSeconds"] | "loading";
  budget?: Budget | null | "loading";
  shared?: Pick<SharedWorkStatuses[number], "name" | "state">[] | "loading";
};
export type Project = ProjectListItem & Details;
export type Action =
  | { kind: "create"; project?: undefined }
  | { kind: "edit" | "archive" | "restore"; project: Project };

export type Reports = {
  figures?: ProjectFigures | null;
  budgets?: ProjectBudgets | null;
  statuses?: SharedWorkStatuses | null;
};

export function projectDetails(ids: string[], reports: Reports) {
  const { figures, budgets, statuses } = reports;
  const result: Record<string, Details> = {};
  for (const key of ids) {
    const row: Details = {};
    if (figures === undefined) row.tracked = "loading";
    else if (figures) {
      row.tracked = figures.projects.find((p) => p.projectId === key)?.trackedSeconds;
    }
    if (budgets === undefined) row.budget = "loading";
    else if (budgets) {
      const item = budgets.projects.find((p) => p.projectId === key);
      row.budget = item
        ? {
            budget: item.budget,
            used: item.used,
            usagePercent: item.usagePercent,
            unratedSeconds: item.unratedSeconds,
            otherCurrencies: item.otherCurrencies,
          }
        : null;
    }
    if (statuses === undefined) row.shared = "loading";
    else if (statuses)
      row.shared = statuses
        .filter((s) => s.project?.id === key)
        .map(({ name, state }) => ({ name, state }));
    result[key] = row;
  }
  return result;
}
