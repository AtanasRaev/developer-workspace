import { randomBytes } from "node:crypto";
import timers from "node:timers/promises";
import type { AgentProvider } from "./agent-provider.ts";
import {
  CoreReadError,
  coreSlot,
  readCoreId,
  readCoreTerminals,
  type CoreInventory,
  type CoreKeys,
} from "./herdr-core-contract.ts";
import { CoreConnection, coreLimits, processStart } from "./herdr-core-ipc.ts";

/** docs/herdr-core.md gives these limits. */
export const defaults = {
  ...coreLimits,
  intervalMs: 1_000,
  maxRetryMs: 8_000,
  processStart,
};

async function wait(ms: number, signal: AbortSignal) {
  await timers.setTimeout(Math.max(ms, 0), undefined, { signal }).catch(() => {});
}

type Options = {
  /** A timed check or continuous collection. Without either, read one list. */
  watchMs?: number;
  now?: () => number;
  refreshIn?: () => number;
  beforeConnect?: () => void;
  durable?: () => Pick<CoreKeys, "key" | "owners" | "finished"> | undefined;
  projects?: () => CoreKeys["projects"];
  beforeList?: () => void;
  takeRollback?: () => boolean;
  onReading: (inventory: CoreInventory, signal: AbortSignal) => Promise<void>;
  /** Events were lost. No state is known until the next reading. */
  onGap: (signal: AbortSignal) => Promise<void>;
  limits?: Partial<typeof defaults>;
};

/** Each list request lets herdr-core remove finished terminals after their retention time. */
export class HerdrCoreProvider implements AgentProvider {
  readonly #endpoint: string;
  readonly #options: Options;
  readonly #limits: typeof defaults;
  readonly #controller = new AbortController();
  // A random key for this run. Slots and sessions of two runs cannot be compared.
  readonly #key = randomBytes(32);
  readonly #owners: CoreKeys["owners"] = new Map();
  #task?: Promise<void>;
  #canRetry: boolean;
  #current: boolean;

  constructor(endpoint: string, options: Options) {
    this.#endpoint = endpoint;
    this.#options = options;
    // Collection records even a gap before its first list. A check fails on first contact.
    this.#canRetry = this.#current = !!options.refreshIn;
    this.#limits = { ...defaults, ...options.limits };
  }

  async start() {
    this.#task ??= this.#run();
    // finished() reports the error.
    this.#task.catch(() => {});
  }

  async finished() {
    await this.#task;
  }

  stop() {
    this.#controller.abort();
  }

  async close() {
    this.stop();
    await this.#task?.catch(() => {});
  }

  async #run() {
    const { watchMs } = this.#options;
    const { signal } = this.#controller;
    const timer = watchMs === undefined ? undefined : setTimeout(() => this.stop(), watchMs);
    let retryMs = this.#limits.intervalMs;
    try {
      while (!signal.aborted) {
        const segment = new AbortController();
        try {
          this.#options.beforeConnect?.();
          await this.#segment(segment, () => (retryMs = this.#limits.intervalMs));
          return;
        } catch (error) {
          if (signal.aborted) return;
          if (!this.#canRetry || !(error instanceof CoreReadError && error.gap)) throw error;
        } finally {
          segment.abort();
        }
        await this.#gap();
        await wait(retryMs, signal);
        retryMs = Math.min(retryMs * 2, this.#limits.maxRetryMs);
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async #gap() {
    if (!this.#current) return;
    this.#current = false;
    await this.#options.onGap(this.#controller.signal);
  }

  /** Reads until a connection ends. It returns only if there is no watch. */
  async #segment(segment: AbortController, onRead: () => void) {
    const { watchMs, onReading, refreshIn } = this.#options;
    const watching = watchMs !== undefined || !!refreshIn;
    const stop = this.#controller.signal;
    const signal = AbortSignal.any([stop, segment.signal]);
    // Events have no queue: many events before the next reading are one flag.
    let changed = false;
    let missed = false;
    let wake = () => {};
    const open = () =>
      CoreConnection.open(this.#endpoint, signal, this.#limits, {
        exited: (address) => {
          const keys = this.#options.durable?.();
          if (keys && eventCoreId && !signal.aborted)
            keys.finished?.(coreSlot(keys.key, eventCoreId, address));
        },
        notification: (notification) => {
          if (notification === "none") return;
          changed = true;
          missed ||= notification === "missed";
          // During collection, cancel any pending list or upload at the gap.
          if (missed && refreshIn)
            segment.abort(new CoreReadError("herdr-core missed events.", true));
          wake();
        },
        // The other connection then ends with the same error.
        failed: (error) => {
          segment.abort(error);
          wake();
        },
      });

    // After events.subscribe, a connection carries only events. The list needs another one.
    let eventCoreId: string | undefined;
    if (watching) {
      const events = await open();
      eventCoreId = readCoreId(await events.call("hello"));
      await events.call("events.subscribe");
    }
    const requests = await open();
    const coreId = readCoreId(await requests.call("hello"));
    if (eventCoreId !== undefined && coreId !== eventCoreId) {
      throw new CoreReadError("herdr-core changed between two connections.", true);
    }
    for (;;) {
      changed = missed = false;
      const next = performance.now() + this.#limits.intervalMs;
      this.#options.beforeList?.();
      const inventory = readCoreTerminals(await requests.call("terminal.list"), {
        coreId,
        key: this.#key,
        owners: this.#owners,
        now: this.#options.now,
        rolledBack: this.#options.takeRollback?.(),
        processStart: this.#limits.processStart,
        projects: this.#options.projects?.(),
        ...this.#options.durable?.(),
      });
      signal.throwIfAborted();
      await onReading(inventory, refreshIn ? signal : stop);
      this.#canRetry = this.#current = true;
      onRead();
      if (!watching) return;
      if (!changed && !signal.aborted) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          if (refreshIn) timer = setTimeout(resolve, refreshIn());
        });
        clearTimeout(timer);
      }
      signal.throwIfAborted();
      await wait(next - performance.now(), signal);
      signal.throwIfAborted();
      if (missed) await this.#gap();
    }
  }
}
