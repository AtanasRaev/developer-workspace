import { lstatSync, readFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname } from "node:path";
import {
  CoreReadError,
  encodeCoreRequest,
  readCoreNotification,
  readCoreReply,
  type CoreMethod,
  type CoreNotification,
} from "./herdr-core-contract.ts";
import { isObject } from "./herdr-discovery-contract.ts";
import { checkPrivateDirectory, isHerdrEndpoint } from "./herdr-ipc.ts";

export const coreLimits = {
  answerMs: 5_000,
  // herdr-core sends a heartbeat every 15 seconds.
  silenceMs: 45_000,
  lineBytes: 4 * 1024 * 1024,
};
export type CoreLimits = typeof coreLimits;

export function isOwnSocket(stat: { isSocket(): boolean; uid: number }, uid: number | undefined) {
  return stat.isSocket() && stat.uid === uid;
}

export class CoreSocketError extends CoreReadError {}

/**
 * herdr-core makes a socket with mode 0755. Unlike the Herdr 0.9.5 rule, this rule accepts each
 * socket mode: the private folder keeps other users out.
 */
export function checkCoreEndpoint(endpoint: string) {
  try {
    if (!isHerdrEndpoint(endpoint)) throw new Error();
    checkPrivateDirectory(dirname(endpoint));
    if (!isOwnSocket(lstatSync(endpoint), process.geteuid?.())) throw new Error();
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") {
      throw new CoreSocketError(
        "There is no herdr-core socket at this path. Start herdr-core or specify --endpoint.",
        true,
      );
    }
    throw new CoreSocketError(
      "Check the herdr-core socket path and ownership. Only your user account can have access to its folder (for example, chmod 700). The path cannot contain symbolic links.",
    );
  }
}

/** The start time of a process in clock ticks. A reused process ID has another start time. */
export function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The process name is in parentheses and can contain spaces. Field 22 is the start time.
    return stat
      .slice(stat.lastIndexOf(")") + 2)
      .split(" ")
      .at(19);
  } catch {
    return undefined;
  }
}

/** Joins the parts of a line in one buffer, so many small parts do not need more memory. */
export class CoreLines {
  readonly #maxBytes: number;
  #buffer = Buffer.alloc(0);
  #size = 0;

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes;
  }

  *read(chunk: Buffer): Generator<Buffer> {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const size = this.#size + (end - start);
      if (size > this.#maxBytes) {
        throw new CoreReadError("A herdr-core message is too large. The reading stopped.");
      }
      if (size > this.#buffer.length) {
        const larger = Buffer.alloc(Math.min(size * 2, this.#maxBytes));
        this.#buffer.copy(larger, 0, 0, this.#size);
        this.#buffer = larger;
      }
      chunk.copy(this.#buffer, this.#size, start, end);
      this.#size = size;
      if (newline < 0) return;
      const line = this.#buffer.subarray(0, size);
      // Do not keep the data of a complete line.
      this.#buffer = Buffer.alloc(0);
      this.#size = 0;
      start = newline + 1;
      yield line;
    }
  }
}

type Handlers = {
  exited?: (address: string) => void;
  notification: (notification: CoreNotification) => void;
  failed: (error: unknown) => void;
};

export class CoreConnection {
  readonly #socket: Socket;
  readonly #limits: CoreLimits;
  readonly #handlers: Handlers;
  #pending?: {
    id: number;
    method?: CoreMethod;
    resolve: (result: Record<string, unknown>) => void;
    reject: (error: unknown) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  #id = 0;
  #failure?: { error: unknown };

  private constructor(socket: Socket, limits: CoreLimits, handlers: Handlers) {
    this.#socket = socket;
    this.#limits = limits;
    this.#handlers = handlers;
    const lost = () =>
      this.#fail(new CoreReadError("The connection to herdr-core ended or failed.", true));
    socket.on("error", lost);
    socket.on("close", lost);
    socket.on("timeout", lost);
    const lines = new CoreLines(limits.lineBytes);
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const line of lines.read(chunk)) {
          this.#message(line);
          if (this.#failure) return;
        }
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  /** The connection ends when the signal aborts. */
  static async open(
    endpoint: string,
    signal: AbortSignal,
    limits: CoreLimits,
    handlers: Handlers,
  ): Promise<CoreConnection> {
    signal.throwIfAborted();
    checkCoreEndpoint(endpoint);
    const socket = createConnection({ path: endpoint });
    const connection = new CoreConnection(socket, limits, handlers);
    const abort = () => connection.#fail(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    socket.once("close", () => signal.removeEventListener("abort", abort));
    await connection.#answer(() => {
      socket.once("connect", () => connection.#settle({}));
    });
    return connection;
  }

  call(method: CoreMethod): Promise<Record<string, unknown>> {
    return this.#answer((id) => {
      // The only write to the socket.
      this.#socket.write(encodeCoreRequest(id, method));
    }, method);
  }

  #answer(send: (id: number) => void, method?: CoreMethod): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (this.#failure) {
        reject(this.#failure.error);
        return;
      }
      const timer = setTimeout(
        () => this.#fail(new CoreReadError("herdr-core did not answer in time.", true)),
        this.#limits.answerMs,
      );
      const id = this.#id++;
      this.#pending = { id, method, resolve, reject, timer };
      send(id);
    });
  }

  #settle(result: Record<string, unknown>) {
    const pending = this.#pending;
    this.#pending = undefined;
    clearTimeout(pending?.timer);
    pending?.resolve(result);
  }

  #fail(error: unknown) {
    if (this.#failure) return;
    this.#failure = { error };
    this.#socket.destroy();
    const pending = this.#pending;
    this.#pending = undefined;
    clearTimeout(pending?.timer);
    pending?.reject(error);
    this.#handlers.failed(error);
  }

  #message(line: Buffer) {
    const pending = this.#pending;
    if (!pending) {
      this.#handlers.notification(readCoreNotification(line, this.#handlers.exited));
      return;
    }
    const result = readCoreReply(line, pending.id);
    if (pending.method === "events.subscribe") this.#socket.setTimeout(this.#limits.silenceMs);
    this.#settle(result);
  }
}
