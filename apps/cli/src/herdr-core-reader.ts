import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentProvider } from "./agent-provider.ts";
import {
  CoreReadError,
  readCoreId,
  readCoreTerminals,
  type CoreInventory,
} from "./herdr-core-contract.ts";
import { CoreConnection, coreLimits, processStart } from "./herdr-core-ipc.ts";

/** docs/herdr-core.md gives these limits. */
export const defaults = {
  ...coreLimits,
  intervalMs: 1_000,
  maxRetryMs: 8_000,
  processStart,
  wait: async (ms: number, signal: AbortSignal) => {
    await sleep(Math.max(ms, 0), undefined, { signal }).catch(() => {});
  },
};

type Options = {
  /** Without this value, the provider reads one list and ends. */
  watchMs?: number;
  onReading: (inventory: CoreInventory, signal: AbortSignal) => Promise<void>;
  /** Events were lost. No state is known until the next reading. */
  onGap: (signal: AbortSignal) => Promise<void>;
  limits?: Partial<typeof defaults>;
};

/**
 * Reads agent states from herdr-core 0.1.x. It saves nothing. It changes no terminal, but each list
 * request lets herdr-core do its own clean-up: it removes finished terminals after their retention
 * time.
 */
export class HerdrCoreProvider implements AgentProvider {
  readonly #endpoint: string;
  readonly #options: Options;
  readonly #limits: typeof defaults;
  readonly #controller = new AbortController();
  // A random key for this run. Slots and sessions of two runs cannot be compared.
  readonly #key = randomBytes(32);
  #task?: Promise<void>;
  #hasRead = false;
  #current = false;

  constructor(endpoint: string, options: Options) {
    this.#endpoint = endpoint;
    this.#options = options;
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
          await this.#segment(segment, () => (retryMs = this.#limits.intervalMs));
          return;
        } catch (error) {
          if (signal.aborted) return;
          if (!this.#hasRead || !(error instanceof CoreReadError && error.gap)) throw error;
        } finally {
          segment.abort();
        }
        await this.#gap();
        await this.#limits.wait(retryMs, signal);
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
    const { watchMs, onReading } = this.#options;
    const stop = this.#controller.signal;
    const signal = AbortSignal.any([stop, segment.signal]);
    // Events have no queue: many events before the next reading are one flag.
    let changed = false;
    let missed = false;
    let wake = () => {};
    const open = () =>
      CoreConnection.open(this.#endpoint, signal, this.#limits, {
        notification: (notification) => {
          if (notification === "none") return;
          changed = true;
          missed ||= notification === "missed";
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
    if (watchMs !== undefined) {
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
      const inventory = readCoreTerminals(await requests.call("terminal.list"), {
        coreId,
        key: this.#key,
        processStart: this.#limits.processStart,
      });
      signal.throwIfAborted();
      await onReading(inventory, stop);
      this.#hasRead = this.#current = true;
      onRead();
      if (watchMs === undefined) return;
      while (!changed && !signal.aborted) await new Promise<void>((resolve) => (wake = resolve));
      signal.throwIfAborted();
      await this.#limits.wait(next - performance.now(), signal);
      signal.throwIfAborted();
      if (missed) await this.#gap();
    }
  }
}
