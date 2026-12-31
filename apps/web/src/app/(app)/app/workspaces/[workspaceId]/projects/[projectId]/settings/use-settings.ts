import { useEffect, useRef, useState } from "react";

import { readSettings, type Saved } from "./change";

export function useSettings(
  initial: Saved,
  api: string,
  userId: string,
  cursor: string | undefined,
  refuse: (reason: "expired" | "lost" | "state") => void,
) {
  const [saved, setSaved] = useState(initial);
  const latest = useRef(initial);
  const operation = useRef<AbortController | null>(null);
  const background = useRef<AbortController | null>(null);
  const incomplete = useRef(false);
  const [failed, setFailed] = useState(false);
  function replace(next: Saved) {
    latest.current = next;
    setSaved(next);
  }
  async function read(signal: AbortSignal, full = false) {
    const next = await readSettings(api, userId, latest.current, signal, cursor, full);
    if (signal.aborted) return;
    if (typeof next === "string") {
      if (next !== "unknown") refuse(next);
      else if (full) setFailed(true);
      return;
    }
    if (next !== latest.current) {
      replace(next);
      incomplete.current = false;
      setFailed(false);
    }
    return next;
  }
  async function automatic(signal: AbortSignal) {
    if (!operation.current && !background.current) await read(signal, incomplete.current);
  }
  useEffect(
    () => () => {
      operation.current?.abort();
      background.current?.abort();
    },
    [],
  );
  function refresh(update?: (saved: Saved) => Saved) {
    background.current?.abort();
    if (update) replace(update(latest.current));
    const request = new AbortController();
    background.current = request;
    incomplete.current = true;
    void read(request.signal, true).finally(() => {
      if (background.current === request) background.current = null;
    });
  }
  function finish() {
    operation.current?.abort();
    operation.current = null;
  }
  function check() {
    background.current?.abort();
    operation.current = new AbortController();
    return read(operation.current.signal);
  }
  return { saved, operation, automatic, check, finish, refresh, failed };
}
