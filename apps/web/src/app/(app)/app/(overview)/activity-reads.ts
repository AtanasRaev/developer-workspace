import type { CompletedTimerSessionDetail, DailyWork, WorkHistory } from "@devws/contracts";
import type { HerdrHistory } from "@devws/contracts/herdr-history";
import { Temporal } from "@js-temporal/polyfill";
import type { dataReader } from "@/components/app/overview/read";
import { monthDates, type Row, type Span } from "./activity-data";

export type DayTotals = { seconds: number; count: number };
export type SavedDay = DayTotals & { rows: { item: Row; spans?: Span[] }[] };
type Read = ReturnType<typeof dataReader>;

export function activityReads(
  api: string,
  { today, zone }: { today: string; zone: string },
  data: Read,
) {
  async function intervals(item: Row) {
    if (item.intervalCount === 1) return [{ startsAt: item.startedAt, endsAt: item.endedAt }];
    const detail = await data<CompletedTimerSessionDetail>(
      api + "/projects/" + item.project.id + "/completed-timer-sessions/" + item.id,
    );
    if (
      detail.id === item.id &&
      detail.project.id === item.project.id &&
      detail.intervals.length === item.intervalCount &&
      detail.workedSeconds === item.workedSeconds &&
      Date.parse(detail.intervals[0]!.startsAt) === Date.parse(item.startedAt) &&
      Date.parse(detail.intervals.at(-1)!.endsAt) === Date.parse(item.endedAt)
    )
      return detail.intervals;
    return null;
  }
  async function search(date: string, cursor?: string) {
    const page = await data<WorkHistory>(api + "/work-history/search", {
      from: date,
      to: date,
      cursor,
    });
    if (page.from !== date || page.to !== date || page.timeZone !== zone) throw new Error();
    return page;
  }
  return {
    async totals(): Promise<DayTotals> {
      const { totals } = await search(today);
      if (!totals) throw new Error();
      return { seconds: totals.inRangeSeconds, count: totals.rows };
    },
    async saved(date: string, retry = true): Promise<SavedDay> {
      const items: Row[] = [];
      let totals: WorkHistory["totals"];
      let cursor: string | undefined;
      do {
        const page = await search(date, cursor);
        totals ??= page.totals;
        if (!totals || (page.nextCursor && !page.items.length)) throw new Error();
        items.push(...page.items);
        if (items.length > totals.rows) throw new Error();
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      if (
        items.length !== totals.rows ||
        new Set(items.map((item) => item.id)).size !== items.length ||
        items.reduce((sum, item) => sum + item.inRangeSeconds, 0) !== totals.inRangeSeconds
      )
        throw new Error();
      const rows: SavedDay["rows"] = [];
      // Bound the number of simultaneous session reads. Single intervals need no detail.
      for (let i = 0; i < items.length; i += 5) {
        const batch = await Promise.all(
          items.slice(i, i + 5).map(async (item) => ({
            item,
            spans: await intervals(item).catch(() => undefined),
          })),
        );
        // A correction can arrive between history and detail. Retry only conflicting replies.
        if (retry && batch.some((row) => row.spans === null)) return this.saved(date, false);
        for (const { item, spans } of batch) rows.push({ item, spans: spans ?? undefined });
      }
      return { seconds: totals.inRangeSeconds, count: totals.rows, rows };
    },
    async observations(date: string) {
      if (date < Temporal.PlainDate.from(today).subtract({ months: 13 }).toString()) return null;
      const history = await data<HerdrHistory>(
        api + "/herdr-history?period=day&date=" + date + "&detail=true",
      );
      if (history.timeZone !== zone || history.from !== date || history.to !== date)
        throw new Error();
      return history;
    },
    async daily(from: string, to: string, count: number) {
      const work = await data<DailyWork>(api + "/daily-work?from=" + from + "&to=" + to);
      if (
        work.from !== from ||
        work.to !== to ||
        work.totals.length !== count ||
        work.totals.some(
          (d) =>
            d.billableSeconds === undefined ||
            d.nonBillableSeconds === undefined ||
            d.undecidedSeconds === undefined,
        )
      )
        throw new Error();
      return work;
    },
    async previous(value: string) {
      const dates = monthDates(value);
      const work = await this.daily(dates[0]!, dates.at(-1)!, dates.length);
      if (work.timeZone !== zone) throw new Error();
      return work;
    },
  };
}
