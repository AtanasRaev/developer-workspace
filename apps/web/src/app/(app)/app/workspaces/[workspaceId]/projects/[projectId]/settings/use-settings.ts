import { returnCheck, withReturnCheck } from "@/lib/api/client";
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
  const deferred = useRef(false);
  const account = useRef<Promise<Response> | undefined>(undefined);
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
  async function automatic(signal: AbortSignal, returning: boolean) {
    if (operation.current) {
      if (returning) {
        deferred.current = true;
        account.current = returnCheck();
      }
      return;
    }
    if (!returning && background.current) return;
    background.current?.abort();
    await read(signal, incomplete.current);
  }
  useEffect(
    () => () => {
      operation.current?.abort();
      background.current?.abort();
    },
    [],
  );
  function refresh(update?: (saved: Saved) => Saved) {
    if (update) replace(update(latest.current));
    incomplete.current = true;
    if (operation.current) deferred.current = true;
    else startRead();
  }
  function startRead() {
    deferred.current = false;
    background.current?.abort();
    const request = new AbortController();
    background.current = request;
    void read(request.signal, incomplete.current).finally(() => {
      if (background.current === request) background.current = null;
    });
  }
  function finish() {
    operation.current?.abort();
    operation.current = null;
    if (deferred.current) {
      withReturnCheck(account.current, startRead);
      account.current = undefined;
    }
  }
  function check() {
    background.current?.abort();
    operation.current = new AbortController();
    return read(operation.current.signal);
  }
  return { saved, operation, automatic, check, finish, refresh, failed };
}
