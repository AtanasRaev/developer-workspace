import { useContext, useLayoutEffect, useRef, useState, useMemo } from "react";
import type { WorkHistory } from "@devws/contracts";
import { AccessDenied } from "../workspace-access";
import { directoryReader, invalidSearch } from "../directory-read";
import { query, append, matchesRole, type Controls } from "./query";

type Result = { data?: WorkHistory; state: "ready" | "loading" | "more" | "error" | "invalid" };
const seen = new WeakSet<Controls>();

export function useHistory(
  workspaceId: string,
  owner: boolean,
  initial: Controls,
  first: WorkHistory | null,
  controls: Controls,
  text: string,
) {
  const deny = useContext(AccessDenied);
  // A new input immediately hides the old results, including during the debounce.
  const input = useMemo(() => (invalidSearch(text) ? null : { controls, text }), [controls, text]);
  const [seed] = useState(() => ({ input, restored: seen.has(initial) }));
  const [snapshot, publish] = useState<{ input: typeof input; result: Result }>(() => ({
    input,
    result: seed.restored
      ? { state: "loading" }
      : first
        ? { data: first, state: "ready" }
        : { state: "error" },
  }));
  const result: Result = !input
    ? { state: "invalid" }
    : snapshot.input === input
      ? snapshot.result
      : { state: "loading" };
  const run = useRef<(previous?: WorkHistory) => void>(() => {});
  useLayoutEffect(() => {
    seen.add(initial);
    if (!input) return;
    const { controls: filters, text: search } = input;
    const setResult = (result: Result) => publish({ input, result });
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(previous?: WorkHistory) {
      clearTimeout(timer);
      controller?.abort();
      controller = new AbortController();
      const lifetime = controller.signal;
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]);
      setResult(previous ? { data: previous, state: "more" } : { state: "loading" });
      try {
        const read = directoryReader(signal, deny);
        const response = await read("/api/v1/workspaces/" + workspaceId + "/work-history/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(query(filters, search, previous?.nextCursor ?? undefined)),
        });
        const { data }: { data: WorkHistory } = await response.json();
        signal.throwIfAborted();
        if (!previous && !data.totals) throw new Error("Missing totals");
        if (!matchesRole(data, owner)) {
          deny?.("Checking access…");
          return;
        }
        setResult({ data: previous ? append(previous, data) : data, state: "ready" });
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
  return { ...result, more: () => run.current(result.data), retry: () => run.current() };
}
