import { Temporal } from "@js-temporal/polyfill";
import { useCallback, useContext, useLayoutEffect, useRef, useState, useMemo } from "react";
import type { SearchWorkHistoryInput, WorkHistory } from "@devws/contracts";
import { AccessDenied } from "../workspace-access";
import { directoryReader, invalidSearch } from "../directory-read";
import { matchesRole, type Controls } from "./query";
import { readHistory, type HistoryList } from "./read-history";

type Result = { list?: HistoryList; state: "ready" | "loading" | "more" | "error" | "invalid" };
const seen = new WeakSet<Controls>();

function confirmed(controls: Controls, data: WorkHistory | null) {
  return {
    selection: controls,
    range: data ? { ...controls, from: data.from, to: data.to } : controls,
  };
}

export function useHistory(
  workspaceId: string,
  owner: boolean,
  initial: Controls,
  first: WorkHistory | null,
  controls: Controls,
  text: string,
  initialZone: string,
) {
  const zone = useRef(initialZone);
  const today = useCallback(() => Temporal.Now.plainDateISO(zone.current).toString(), []);
  const deny = useContext(AccessDenied);
  // A new input immediately hides the old results, including during the debounce.
  const input = useMemo(() => (invalidSearch(text) ? null : { controls, text }), [controls, text]);
  // A response updates the dates without triggering another search.
  const [dates, setDates] = useState(() => confirmed(controls, first));
  const [seed] = useState(() => ({ input, restored: seen.has(initial) }));
  const [snapshot, publish] = useState<{ input: typeof input; result: Result }>(() => ({
    input,
    result: seed.restored
      ? { state: "loading" }
      : first
        ? { list: { data: first, pages: 1 }, state: "ready" }
        : { state: "error" },
  }));
  const result: Result = !input
    ? { state: "invalid" }
    : snapshot.input === input
      ? snapshot.result
      : { state: "loading" };
  const run = useRef<(previous?: HistoryList) => void>(() => {});
  useLayoutEffect(() => {
    seen.add(initial);
    if (!input) return;
    const { controls: filters, text: search } = input;
    const setResult = (result: Result) => publish({ input, result });
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(previous?: HistoryList) {
      clearTimeout(timer);
      controller?.abort();
      controller = new AbortController();
      const lifetime = controller.signal;
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]);
      setResult(previous ? { list: previous, state: "more" } : { state: "loading" });
      try {
        const read = directoryReader(signal, deny);
        async function page(request: SearchWorkHistoryInput) {
          const response = await read(
            "/api/v1/workspaces/" + workspaceId + "/work-history/search",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(request),
            },
          );
          const { data }: { data: WorkHistory } = await response.json();
          signal.throwIfAborted();
          if (!request.cursor && !data.totals) throw new Error("Missing totals");
          if (!matchesRole(data, owner)) {
            deny?.("Checking access…");
            throw new Error("Workspace role changed");
          }
          zone.current = data.timeZone;
          return data;
        }
        const list = await readHistory(page, filters, search, zone.current, previous);
        signal.throwIfAborted();
        setDates(confirmed(filters, list.data));
        setResult({ list, state: "ready" });
      } catch {
        if (!lifetime.aborted) setResult({ state: "error" });
      }
    }
    run.current = load;
    if (seed.restored || input !== seed.input)
      timer = setTimeout(() => void load(), search ? 250 : 0);
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void load();
    }
    window.addEventListener("pageshow", restore);
    return () => {
      clearTimeout(timer);
      controller?.abort();
      run.current = () => {};
      window.removeEventListener("pageshow", restore);
    };
  }, [input, workspaceId, owner, initial, seed, deny]);
  return {
    controls: dates.selection === controls ? dates.range : controls,
    state: result.state,
    data: result.list?.data,
    today,
    more: () => run.current(result.list),
    retry: () => run.current(),
  };
}
