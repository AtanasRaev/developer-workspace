"use client";

import { useEffectEvent, useLayoutEffect, useState } from "react";

type Page = { items: { id: string }[]; nextCursor: string | null; total: number };
type Request<P> = { first: P; search: { text: string }; initialState?: "loading" | "error" };
type Result<P> = {
  request: Request<P>;
  page: P;
  state: "ready" | "changed" | "details" | "loading" | "more" | "error" | "invalid";
};
const seen = new WeakSet<Page>();

// Keep the request stable until the search changes. A restored page can reuse
// the same server response. Only a fresh mount may display the server rows.
export function useDirectory<P extends Page>(
  request: Request<P>,
  find: (signal: AbortSignal, previous?: P) => Promise<P>,
  details?: (page: P, signal: AbortSignal, publish: (page: P, waiting: boolean) => void) => void,
) {
  const { first, search } = request;
  const [restores, setRestores] = useState(0);
  const length = [...search.text.trim()].length;
  const invalid = length === 1 || length > 100;
  const [result, setResult] = useState<Result<P>>(() => ({
    request,
    page: first,
    state: invalid ? "invalid" : seen.has(first) ? "loading" : (request.initialState ?? "ready"),
  }));
  if (result.request !== request) {
    setResult({
      request,
      page: first,
      state: invalid ? "invalid" : "loading",
    });
  }
  const { state, page } = result;

  const read = useEffectEvent(async (lifetime: AbortSignal) => {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)]);
    try {
      let previous = state === "more" ? page : undefined;
      let found = await find(signal, previous);
      signal.throwIfAborted();
      const restart =
        previous &&
        !found.nextCursor &&
        new Set([...previous.items, ...found.items].map((item) => item.id)).size !== previous.total;
      if (restart) {
        previous = undefined;
        found = await find(signal);
        signal.throwIfAborted();
      }
      const ids = new Set(found.items.map((item) => item.id));
      const retained = previous?.items.filter((item) => !ids.has(item.id)) ?? [];
      function publish(next: P, waiting: boolean) {
        if (lifetime.aborted) return;
        setResult({
          request,
          page: { ...next, items: [...retained, ...next.items] },
          state: waiting ? "details" : restart ? "changed" : "ready",
        });
      }
      if (details) details(found, lifetime, publish);
      else publish(found, false);
    } catch {
      if (!lifetime.aborted) setResult({ request, page, state: "error" });
    }
  });
  const pending = state === "loading" || state === "more" || state === "details";
  useLayoutEffect(() => {
    seen.add(first);
    if (!pending) return;
    const controller = new AbortController();
    const delay = setTimeout(() => void read(controller.signal), search.text ? 250 : 0);
    return () => {
      clearTimeout(delay);
      controller.abort();
    };
  }, [first, request, pending, search.text, restores]);

  useLayoutEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) {
        setRestores((value) => value + 1);
        setResult((value) => (value.state === "invalid" ? value : { ...value, state: "loading" }));
      }
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return {
    page,
    state,
    more: () => setResult({ ...result, state: "more" }),
    retry: () => setResult({ ...result, state: "loading" }),
    clearNotice: () =>
      setResult((value) => (value.state === "changed" ? { ...value, state: "ready" } : value)),
  };
}
