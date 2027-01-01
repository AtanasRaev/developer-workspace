import { PAGE_READY } from "../session-keep-alive";
import { useLayoutEffect, useRef, useState } from "react";
type Results<T> = { [K in keyof T]?: { value?: T[K]; error?: string } };
export function useLoader<T extends object>() {
  type Key = keyof T;
  const [results, set] = useState<Results<T>>({});
  const active = useRef<Partial<Record<Key, AbortController>>>({});
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    function cancel() {
      mounted.current = false;
      for (const key in active.current) active.current[key]?.abort();
      active.current = {};
    }
    function resume() {
      mounted.current = true;
    }
    window.addEventListener(PAGE_READY, resume);
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener(PAGE_READY, resume);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);
  // Reserve a block before the access check. A later retry supersedes even a slow check.
  function reserve(key: Key) {
    active.current[key]?.abort();
    const controller = new AbortController();
    active.current[key] = controller;
    return controller;
  }

  async function load<V>(
    key: Key,
    controller: AbortController,
    read: (signal: AbortSignal) => Promise<V>,
    success: (value: V) => void,
    failed: (error: unknown) => void,
    parent?: AbortSignal,
  ) {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(20000),
      ...(parent ? [parent] : []),
    ]);
    try {
      const value = await read(signal);
      signal.throwIfAborted();
      success(value);
    } catch (error) {
      if (!controller.signal.aborted && !parent?.aborted) failed(error);
    } finally {
      if (active.current[key] === controller) delete active.current[key];
      controller.abort();
    }
  }
  return { results, set, active, mounted, reserve, load };
}
