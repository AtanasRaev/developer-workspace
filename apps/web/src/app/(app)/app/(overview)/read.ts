import type {
  DailyWork,
  GitHubActivity,
  FinanceHistory,
  ProjectSearch,
  ProjectDetailItem,
  ProjectRateItem,
  TimerSnapshot,
} from "@devws/contracts";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { dayBounds } from "@/lib/local-calendar";
import { Temporal } from "@js-temporal/polyfill";
import { month, dataReader } from "@/components/app/overview/read";
import { hasElapsed, readSnapshot } from "@/components/app/time-entries/use-timer";
import { preset } from "@/components/app/work-history/query";

import { activityReads, type DayTotals, type SavedDay } from "./activity-reads";
import type { HerdrHistory } from "@devws/contracts/herdr-history";

export type Period = ReturnType<typeof month>;
export type Data = {
  github: GitHubActivity;
  today: DayTotals | SavedDay;
  saved: SavedDay;
  observations: HerdrHistory | null;
  previous: DailyWork;
  timer: TimerSnapshot;
  projects: ProjectSearch;
  agents: HerdrMonitoring;
  work: DailyWork;
  money: FinanceHistory;
  details: ProjectDetailItem[];
  rate: { id: string; rate?: ProjectRateItem };
};

export function figures(work: DailyWork, period: Period) {
  const week = preset("week", period.today).from;
  const days = work.totals.filter((d) => d.date >= period.from);
  const seconds = days.reduce((sum, d) => sum + d.seconds, 0);
  const billable = days.reduce((sum, d) => sum + d.billableSeconds!, 0);
  return {
    days: days.filter((d) => d.seconds > 0).length,
    today: work.totals.find((d) => d.date === period.today)?.seconds,
    week: work.totals.reduce((sum, d) => (d.date >= week ? sum + d.seconds : sum), 0),
    seconds,
    billable,
    undecided: days.reduce((sum, d) => sum + d.undecidedSeconds!, 0),
  };
}

export function available(projects?: ProjectSearch, details: ProjectDetailItem[] = []) {
  const items = projects?.items ?? [];
  const found = new Set(items.map((p) => p.id));
  return [...items, ...details.filter((p) => !found.has(p.id))].filter((p) => !p.archivedAt);
}

export function recent(work: DailyWork, period: Period) {
  return work.projects
    .flatMap(({ id, name, days, archived }) => {
      const last = days.reduce((date, d) => (d.seconds > 0 && d.date > date ? d.date : date), "");
      const seconds = days.reduce((sum, d) => (d.date >= period.from ? sum + d.seconds : sum), 0);
      return last ? [{ id, name, last, seconds, archived }] : [];
    })
    .sort(
      (a, b) =>
        b.last.localeCompare(a.last) ||
        b.seconds - a.seconds ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
}

export function readers(api: string, period: Period, data: ReturnType<typeof dataReader>) {
  const { today, from, to } = period;
  const start = Temporal.PlainDate.from(today).subtract({ days: 61 }).toString();
  const activity = activityReads(api, period, data);
  return {
    ...activity,
    async github(day: string) {
      const { start, end } = dayBounds(day, period.zone);
      if (+end <= +start || +end - +start > 25 * 3600000) throw new Error();
      const query = new URLSearchParams({ from: start.toISOString(), to: end.toISOString() });
      return data<GitHubActivity>(api + "/github-activity?" + query);
    },
    async timer() {
      const value = readSnapshot({ data: await data(api + "/timer") }, false, true);
      if (!hasElapsed(value)) throw new Error();
      return value;
    },
    projects: (cursor?: string) =>
      data<ProjectSearch>(api + "/projects/search", {
        archived: "exclude",
        sort: "updated",
        limit: 50,
        cursor,
      }),
    agents: () => data<HerdrMonitoring>(api + "/herdr-monitoring?profiles=true"),
    work: () => activity.daily(start, today, 62),
    async money() {
      const history = await data<FinanceHistory>(
        api + "/finance-history?from=" + from + "&to=" + to + "&interval=month",
      );
      if (history.from !== from || history.to !== to || history.periods.length !== 1)
        throw new Error();
      return history;
    },
    details: (ids: string[]) =>
      Promise.all(ids.map((id) => data<ProjectDetailItem>(api + "/projects/" + id))),
    async rate(id: string) {
      const rates = await data<ProjectRateItem[]>(api + "/projects/" + id + "/rates?limit=1");
      return { id, rate: rates[0] };
    },
  };
}
