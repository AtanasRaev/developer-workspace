import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";

// Advance the connector's wall clock, scheduled waits and HTTPS deadlines from the test process.
// Network I/O and local cancellation still use the real event loop.
let now = Number(process.env.HERDR_TEST_TIME);
const waits = new Map<() => void, number>();
const report = () => process.send?.({ waits: [...waits.values()].map((end) => end - now) });

Date.now = () => now;
const start = now;
Object.defineProperty(performance, "now", { value: () => now - start });
Object.defineProperty(timers, "setTimeout", {
  value(ms: number, value: unknown, { signal }: { signal?: AbortSignal } = {}) {
    return new Promise((resolve, reject) => {
      const finish = () => {
        signal?.removeEventListener("abort", cancel);
        waits.delete(done);
        report();
      };
      const cancel = () => {
        finish();
        reject(signal?.reason);
      };
      const done = () => {
        finish();
        resolve(value);
      };
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      waits.set(done, now + ms);
      signal?.addEventListener("abort", cancel, { once: true });
      report();
    });
  },
});
syncBuiltinESMExports();
AbortSignal.timeout = (ms: number) => {
  const deadline = new AbortController();
  void timers.setTimeout(ms).then(() => {
    deadline.abort(new DOMException("The operation timed out.", "TimeoutError"));
  });
  return deadline.signal;
};

process.on("message", (ms: number) => {
  now += ms;
  for (const [done, end] of waits) {
    if (end <= now) done();
  }
  report();
});
process.channel?.unref();
