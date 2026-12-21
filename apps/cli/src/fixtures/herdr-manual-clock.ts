export function manualClock(initial = Date.parse("2026-03-01T10:00:00Z")) {
  let time = initial;
  let monotonic = 0;
  const waiting = new Map<() => void, number>();
  return {
    waits: () => [...waiting.values()],
    now: () => time,
    monotonicNow: () => monotonic,
    jump: (ms: number) => {
      time += ms;
    },
    advance: (ms: number) => {
      time += ms;
      monotonic += ms;
      for (const [done, delay] of waiting) {
        if (ms >= delay) done();
        else waiting.set(done, delay - ms);
      }
    },
    wait: (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const done = () => {
          signal.removeEventListener("abort", done);
          waiting.delete(done);
          resolve();
        };
        if (signal.aborted) done();
        else {
          waiting.set(done, ms);
          signal.addEventListener("abort", done, { once: true });
        }
      }),
  };
}
