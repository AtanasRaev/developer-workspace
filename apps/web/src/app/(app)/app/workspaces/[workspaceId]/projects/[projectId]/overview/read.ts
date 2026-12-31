import { Temporal } from "@js-temporal/polyfill";
import type {
  ClientItem,
  ProjectDetailItem,
  DailyWork,
  FinanceHistory,
  GitHubRepositoryState,
  ProjectBudgets,
  ProjectRateItem,
  TaskSearch,
  SharedWorkStatuses,
  WorkHistory,
} from "@devws/contracts";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { EXPECTED_USER_ID_HEADER } from "@/lib/api/expected-user";
import { directoryReader } from "@/components/app/directory-read";
import { checkList, query, type List } from "@/components/app/github/model";
import { request } from "@/components/app/github/request";
import { liveRows } from "@/components/app/herdr-live-rows";
import { statuses, total } from "@/components/app/task-directory/query";
import { hasElapsed, readSnapshot } from "@/components/app/time-entries/use-timer";
import { matchesRole, preset } from "@/components/app/work-history/query";
import { readHistory } from "@/components/app/work-history/read-history";
import type { WorkAccess } from "@/components/app/work-history/work-access";
import type { Project } from "./mark";

export type Scope = { project: Project; access: WorkAccess; team: boolean };
type Deny = ((message: string) => void) | null;

export function month(zone: string | null) {
  const now = Temporal.Now.instant();
  let date;
  try {
    date = now.toZonedDateTimeISO(zone ?? "UTC");
  } catch {
    date = now.toZonedDateTimeISO("UTC");
  }
  return { ...preset("month", date.toPlainDate().toString()), zone: date.timeZoneId };
}

// Only a disagreement between successful reads warrants a second pair.
async function consistent<T>(read: (retrying: boolean) => Promise<T | null>) {
  const result = (await read(false)) ?? (await read(true));
  if (result === null) throw new Error();
  return result;
}

export function readers(
  { project, access: { workspaceId, owner, userId } }: Scope,
  signal: AbortSignal,
  deny: Deny,
  period: ReturnType<typeof month>,
  onRepository: (state: GitHubRepositoryState) => void,
) {
  const read = directoryReader(signal, deny);
  const projectId = project.id;
  const api = "/api/v1/workspaces/" + workspaceId;
  const path = api + "/projects/" + projectId;
  const { from, to, zone } = period;
  const filter = "?projectId=" + projectId;
  const range = filter + "&from=" + from + "&to=" + to;
  async function data<T>(url: string, body?: object): Promise<T> {
    const response = await read(
      url,
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : undefined,
    );
    const { data } = await response.json();
    if (data == null) throw new Error();
    return data;
  }
  async function tasks(retrying: boolean) {
    const search = (status: string) =>
      data<TaskSearch>("/api/v1/tasks/search", {
        workspaceId,
        projectId,
        status: [status],
        sort: "updated",
        limit: 5,
        archived: project.archivedAt ? "only" : "exclude",
      });
    const progress = await search("IN_PROGRESS");
    const counts = progress.countsByStatus;
    if (!counts) throw new Error();
    const items = progress.items.slice();
    if (retrying || (items.length < 5 && counts.TODO)) {
      const todos = await search("TODO");
      if (statuses.some((status) => counts[status] !== todos.countsByStatus?.[status])) return null;
      items.push(...todos.items.filter((t) => !progress.items.some((p) => p.id === t.id)));
    }
    return { items: items.slice(0, 5), done: counts.DONE, all: total(counts) };
  }
  async function time() {
    const { data: history } = await readHistory(
      (input) => data<WorkHistory>(api + "/work-history/search", input),
      { from, to, projectId },
      "",
      zone,
    );
    if (!matchesRole(history, owner)) {
      if (!signal.aborted) deny?.("Checking access…");
      throw new Error();
    }
    if (!history.totals || history.timeZone !== zone) throw new Error();
    const seconds = history.totals.inRangeSeconds;
    const result = {
      seconds,
      items: history.items.slice(0, 2),
      fallback: history.timeZoneFallback,
      zone,
      from,
    };
    if (!owner) return result;
    const daily = await data<DailyWork>(api + "/daily-work" + range);
    if (daily.timeZone !== zone) return null;
    if (!daily.totals.length) throw new Error();
    // Only the daily totals split mixed sessions at each saved billing decision.
    function sum(key: "billableSeconds" | "nonBillableSeconds" | "undecidedSeconds") {
      return daily.totals.reduce((total, day) => {
        const value = day[key];
        if (value === undefined) throw new Error();
        return total + value;
      }, 0);
    }
    const parts = [
      sum("billableSeconds"),
      sum("nonBillableSeconds"),
      sum("undecidedSeconds"),
    ] as const;
    if (parts[0] + parts[1] + parts[2] !== seconds) return null;
    return { ...result, parts };
  }
  return {
    async project() {
      const next = await data<ProjectDetailItem>(path);
      if (next.id !== project.id || owner !== Object.hasOwn(next, "budget")) {
        if (!signal.aborted) deny?.("Checking access…");
        throw new Error();
      }
      const { id, name, color, icon, archivedAt } = next;
      const client =
        owner && next.clientId
          ? (await data<ClientItem[]>(api + "/clients")).find((item) => item.id === next.clientId)
          : undefined;
      return {
        id,
        name,
        color,
        icon,
        archivedAt,
        clientLabel: client?.name ?? (next.clientId ? "Client unavailable" : "No client"),
      };
    },
    async timer() {
      const response = await read(api + "/timer", {
        headers: { [EXPECTED_USER_ID_HEADER]: userId },
      });
      const snapshot = readSnapshot(await response.json(), false);
      if (!hasElapsed(snapshot)) throw new Error();
      return snapshot;
    },
    tasks: () => consistent(tasks),
    time: () => consistent(time),
    async finances() {
      const [history, rates, budgets] = await Promise.all([
        data<FinanceHistory>(api + "/finance-history" + range + "&interval=month"),
        data<ProjectRateItem[]>(path + "/rates?limit=1"),
        data<ProjectBudgets>(api + "/project-budgets" + filter),
      ]);
      if (history.timeZone !== zone || history.periods.length !== 1) throw new Error();
      return {
        history,
        rate: rates[0],
        budget: budgets.projects.find((b) => b.projectId === projectId),
      };
    },
    async agents() {
      const current = await data<HerdrMonitoring>(api + "/herdr-monitoring?profiles=true");
      const { rows } = liveRows(current, new Map());
      return {
        items: rows
          .filter((r) => r.targets.some((t) => t.target.projectId === projectId))
          .slice(0, 5),
        limited: current.associationsTruncated || current.devices.some((d) => d.readingsTruncated),
      };
    },
    async working() {
      const rows = await data<SharedWorkStatuses>(api + "/work-status/shared");
      return rows
        .filter((row) => row.project?.id === projectId)
        .map(({ userId: id, name, state }) => ({ id, name, state }));
    },
    async github() {
      const repo = path + "/github-repository";
      const { data: state } = await request<GitHubRepositoryState>(repo, { signal });
      signal.throwIfAborted();
      onRepository(state);
      if (state.status !== "verified")
        return {
          state,
          notice:
            state.status === "disconnected"
              ? "This project has no connected GitHub repository."
              : state.status === "access_lost"
                ? "Access to this repository was lost."
                : "The GitHub installation is unavailable.",
        };
      async function list(view: "pull-requests" | "issues" | "commits") {
        const url = repo + "/" + view + "?" + query({ view }, state.revision);
        return checkList((await request<List>(url, { signal })).data, view);
      }
      const [commits, pulls, issues] = await Promise.all([
        list("commits"),
        list("pull-requests"),
        list("issues"),
      ]);
      return { state, commits, pulls, issues };
    },
  };
}
export type Blocks = {
  [K in keyof ReturnType<typeof readers>]: Awaited<ReturnType<ReturnType<typeof readers>[K]>>;
};
export type Key = keyof Blocks;
