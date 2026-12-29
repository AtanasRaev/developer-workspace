import { Temporal } from "@js-temporal/polyfill";
import type { SearchWorkHistoryInput, WorkHistory } from "@devws/contracts";
import { DirectoryError } from "../directory-read";
import { append, HistoryChanged, preset, query, sameTotals, type Controls } from "./query";

export type HistoryList = { data: WorkHistory; pages: number };

export async function readHistory(
  read: (input: SearchWorkHistoryInput) => Promise<WorkHistory>,
  controls: Controls,
  text: string,
  timeZone: string,
  previous?: HistoryList,
): Promise<HistoryList> {
  const now = Temporal.Now.instant();
  function filters(zone: string) {
    const { period } = controls;
    if (!period || period === "calendar") return controls;
    const day = now.toZonedDateTimeISO(zone).toPlainDate().toString();
    return { ...controls, ...preset(period, day) };
  }
  async function firstPage(base?: WorkHistory) {
    const requested = base ? { ...controls, from: base.from, to: base.to } : filters(timeZone);
    let data = await read(query(requested, text));
    if (data.timeZone !== (base?.timeZone ?? timeZone)) {
      const corrected = filters(data.timeZone);
      if (corrected.from !== requested.from || corrected.to !== requested.to)
        data = await read(query(corrected, text));
    }
    return { data, pages: 1 };
  }
  async function more({ data, pages }: HistoryList) {
    const range = { ...controls, from: data.from, to: data.to };
    try {
      const next = await read(query(range, text, data.nextCursor!));
      return { data: append(data, next), pages: pages + 1 };
    } catch (error) {
      if (
        error instanceof HistoryChanged ||
        (error instanceof DirectoryError && error.status === 400)
      )
        return null;
      throw error;
    }
  }

  if (!previous) return firstPage();
  const next = await more(previous);
  const first = await firstPage(previous.data);
  if (next && sameTotals(previous.data, first.data)) return next;

  // Rebuild once. Check the totals again after the last cursor read.
  let list = first;
  if (!list.data.nextCursor) return first;
  while (list.data.nextCursor && list.pages <= previous.pages) {
    const page = await more(list);
    if (!page) return firstPage(first.data);
    list = page;
  }
  const latest = await firstPage(first.data);
  return sameTotals(first.data, latest.data) ? list : latest;
}
