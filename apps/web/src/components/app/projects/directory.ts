import type {
  ProjectBudgets,
  ProjectFigures,
  ProjectListItem,
  SearchProjectsInput,
  SharedWorkStatuses,
} from "@devws/contracts";

export const sorts = {
  updated: "Recently updated",
  newest: "Newest",
  oldest: "Oldest",
  name: "Name A–Z",
  "-name": "Name Z–A",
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
  period?: keyof typeof periods;
};
export function directoryControls(
  { archived, view, sort, period }: Record<string, string | string[] | undefined>,
  owner: boolean,
): Controls {
  return {
    archived: archived === "true",
    list: view === "list",
    sort:
      typeof sort === "string" && Object.hasOwn(sorts, sort)
        ? (sort as keyof typeof sorts)
        : "updated",
    ...(owner && {
      period:
        typeof period === "string" && Object.hasOwn(periods, period)
          ? (period as keyof typeof periods)
          : "week",
    }),
  };
}
export function query(
  { archived, sort }: Controls,
  text?: string,
  cursor?: string,
): SearchProjectsInput {
  return {
    archived: archived ? "only" : "exclude",
    sort,
    limit,
    text: text?.trim() || undefined,
    cursor,
  };
}
export function address(path: string, { archived, list, sort, period }: Controls) {
  const params = new URLSearchParams();
  if (archived) params.set("archived", "true");
  if (list) params.set("view", "list");
  if (sort !== "updated") params.set("sort", sort);
  if (period && period !== "week") params.set("period", period);
  return params.size ? path + "?" + params : path;
}
type Budget = Pick<
  ProjectBudgets["projects"][number],
  "budget" | "used" | "usagePercent" | "otherCurrencies" | "unratedSeconds"
>;
export type Details = {
  tracked?: ProjectFigures["projects"][number]["trackedSeconds"];
  budget?: Budget | null;
  shared?: Pick<SharedWorkStatuses[number], "name" | "state">[];
};
export type Project = ProjectListItem & Details;
export type Action =
  | { kind: "create"; project?: undefined }
  | { kind: "edit" | "archive" | "restore"; project: Project };
