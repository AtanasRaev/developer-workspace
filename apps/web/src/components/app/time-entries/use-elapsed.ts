import { useState, useEffect } from "react";
import type { TimerSnapshot } from "@devws/contracts";
import { timerElapsedSeconds } from "./duration";

export function useElapsed(snapshot: TimerSnapshot) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const { runningSince } = snapshot;

  useEffect(() => {
    if (runningSince === null) return;
    const loadedAt = performance.now();
    const interval = window.setInterval(() => setElapsedMs(performance.now() - loadedAt), 250);
    return () => window.clearInterval(interval);
  }, [runningSince]);

  return timerElapsedSeconds(snapshot, elapsedMs);
}
