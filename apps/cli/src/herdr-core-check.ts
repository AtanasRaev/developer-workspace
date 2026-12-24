import { join } from "node:path";
import { CliError } from "./error.ts";
import type { CoreInventory } from "./herdr-core-contract.ts";
import { HerdrCoreProvider } from "./herdr-core-reader.ts";
import { isHerdrEndpoint } from "./herdr-ipc.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";

const MAX_WATCH_SECONDS = 600;
const usage = `Use workspace herdr check --provider herdr-core [--endpoint <socket>] [--watch <seconds>] [--json]. The --watch value is a whole number from 1 to ${MAX_WATCH_SECONDS}.`;
const notice =
  "Nothing is sent to a server. This check shows the readings that a later version can send.";
const gapNotice =
  "Gap: events or the connection to herdr-core were lost. No state is known until the next reading.";

type Row = { slot: number; session: number | null; agent: string; state: string; since: string };
type LeftOut = CoreInventory["leftOut"];
type Entry =
  | { type: "notice"; message: string }
  | { type: "snapshot"; readings: Row[]; leftOut: LeftOut }
  | { type: "changes"; readings: Row[]; removed: number[]; leftOut?: LeftOut }
  | { type: "gap" };

function parse(args: readonly string[]) {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const key = args[index]!;
    if (!["--provider", "--endpoint", "--watch", "--json"].includes(key) || options.has(key)) {
      throw new CliError(usage);
    }
    const value = key === "--json" ? "true" : args[++index];
    if (!value) throw new CliError(usage);
    options.set(key, value);
  }
  const watch = options.get("--watch");
  if (
    options.get("--provider") !== "herdr-core" ||
    (watch !== undefined && (!/^[1-9][0-9]{0,2}$/.test(watch) || Number(watch) > MAX_WATCH_SECONDS))
  ) {
    throw new CliError(usage);
  }
  const runtime = process.env.XDG_RUNTIME_DIR;
  const endpoint =
    options.get("--endpoint") ?? (runtime && join(runtime, "herdr-core", "default.sock"));
  if (!endpoint) throw new CliError("Set XDG_RUNTIME_DIR or specify --endpoint.");
  if (!isHerdrEndpoint(endpoint)) {
    throw new CliError(
      "Specify the absolute herdr-core socket path. It can have a maximum of 103 bytes.",
    );
  }
  return {
    endpoint,
    json: options.has("--json"),
    watchMs: watch === undefined ? undefined : Number(watch) * 1_000,
  };
}

/** Keeps the short labels of this run. The keyed hashes do not go to the output. */
function createView() {
  const slots = new Map<string, number>();
  const sessions = new Map<string, number>();
  let previous: { rows: Map<number, Row>; leftOut: LeftOut } | undefined;

  function label(labels: Map<string, number>, key: string) {
    const known = labels.get(key) ?? labels.size + 1;
    labels.set(key, known);
    return known;
  }

  return {
    gap(): Entry {
      previous = undefined;
      return { type: "gap" };
    },
    reading({ readings, leftOut }: CoreInventory): Entry | undefined {
      const rows = new Map<number, Row>();
      for (const { slot, session, agentType, status, since } of readings) {
        const row = {
          slot: label(slots, slot),
          session: session === null ? null : label(sessions, session),
          agent: agentType,
          state: status,
          since,
        };
        rows.set(row.slot, row);
      }
      const before = previous;
      previous = { rows, leftOut };
      if (!before) return { type: "snapshot", readings: [...rows.values()], leftOut };
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const changed = [...rows.values()].filter((row) => !same(row, before.rows.get(row.slot)));
      const removed = [...before.rows.keys()].filter((slot) => !rows.has(slot));
      const sameCounts = same(leftOut, before.leftOut);
      if (!changed.length && !removed.length && sameCounts) return undefined;
      return {
        type: "changes",
        readings: changed,
        removed,
        ...(sameCounts ? {} : { leftOut }),
      };
    },
  };
}

function text(entry: Entry): string {
  if (entry.type === "notice") return entry.message;
  if (entry.type === "gap") return gapNotice;
  const lines = entry.readings.map(
    ({ slot, session, agent, state, since }) =>
      `slot ${slot}, ${session === null ? "session not proven" : `session ${session}`}: ${agent}, ${state}, since ${since}`,
  );
  if (entry.type === "changes") {
    lines.push(...entry.removed.map((slot) => `slot ${slot}: no agent status now`));
  } else if (!lines.length) lines.push("No terminal has an agent status.");
  if (entry.leftOut) {
    const { neverReported, noCurrentStatus, finished, otherMachine } = entry.leftOut;
    lines.push(
      `Terminals left out: ${neverReported} never reported a status, ${noCurrentStatus} without a current status, ${finished} finished, ${otherMachine} on other machines.`,
    );
  }
  return lines.join("\n");
}

export async function runHerdrCoreCheck(
  args: readonly string[],
  write: (message: string, stop?: AbortSignal) => Promise<void>,
  outputFailed: AbortSignal,
  notify: (message: string) => void,
) {
  requirePrivateDiagnostics();
  const { endpoint, watchMs, json } = parse(args);
  const view = createView();
  const print = async (entry: Entry | undefined, signal?: AbortSignal) => {
    if (entry) await write(json ? JSON.stringify(entry) : text(entry), signal);
  };
  const provider = new HerdrCoreProvider(endpoint, {
    watchMs,
    onReading: (inventory, signal) => print(view.reading(inventory), signal),
    onGap: (signal) => print(view.gap(), signal),
  });
  const stopped = new AbortController();
  const stop = () => {
    stopped.abort();
    provider.stop();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  outputFailed.addEventListener("abort", stop, { once: true });
  try {
    await print({ type: "notice", message: notice }, stopped.signal);
    if (!stopped.signal.aborted) await provider.start();
    await provider.finished();
    if (outputFailed.aborted) return;
    if (stopped.signal.aborted) notify("The check stopped.");
    else if (watchMs !== undefined) notify("The time limit ended the check.");
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    outputFailed.removeEventListener("abort", stop);
    await provider.close();
  }
}
