import { type MockInstance, vi } from "vitest";

/** One parsed log line. */
export type LogLine = Record<string, unknown> & { level: string; msg?: string };

export interface CapturedLogs {
  /** All text written to stdout, as one string. */
  text(): string;
  /** The JSON log lines written to stdout. */
  lines(): LogLine[];
  restore(): void;
}

function toText(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString("utf8");
  return String(chunk);
}

/**
 * Captures the logger output. The logger writes through `process.stdout.write`, so a spy on it
 * sees each line. The output is not written to the terminal.
 */
export function captureLogs(): CapturedLogs {
  const spy: MockInstance = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const text = () => spy.mock.calls.map((args) => toText(args[0])).join("");
  return {
    text,
    lines: () =>
      text()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as LogLine),
    restore: () => spy.mockRestore(),
  };
}

/** Returns a copy of a log line without the `time` field. */
export function withoutTime<T extends Record<string, unknown>>(line: T): Omit<T, "time"> {
  const copy: Record<string, unknown> = { ...line };
  delete copy.time;
  return copy as Omit<T, "time">;
}
