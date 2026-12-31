import type { TimerSnapshot } from "@devws/contracts";

export function formatDuration(seconds: number): string {
  const units = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "min"],
    [seconds % 60, "s"],
  ] as const;
  return units
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) => `${amount} ${unit}`)
    .join(" ");
}

export const duration = (seconds: number) => formatDuration(seconds) || "0 s";

export function timerElapsedSeconds(
  {
    runningSince,
    recordedSeconds,
    serverNow,
  }: Pick<TimerSnapshot, "runningSince" | "recordedSeconds" | "serverNow">,
  elapsedMs: number,
): number {
  if (runningSince === null) return recordedSeconds;
  const runningMs = Math.max(0, Date.parse(serverNow) - Date.parse(runningSince) + elapsedMs);
  return recordedSeconds + Math.floor(runningMs / 1000);
}
