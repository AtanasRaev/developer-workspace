import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// All values are invented. The shapes follow the public herdr-core 0.1.23 API.
export const PLANTED = "PLANTED_SECRET";
export const CORE_ID = "PLANTED_SECRET_core_id";
const since = Date.parse("2026-01-02T03:04:05.678Z");
export const sinceText = "2026-01-02T03:04:05.678Z";

type Fields = Record<string, unknown>;

const symbols = "0123456789bcdfghjkmnpqrstvwxyz";

/** The address of terminal number `count`, from 1. The core never uses a number again. */
export function address(count: number): string {
  let rest = count - 1;
  let size = 9;
  let length = 0;
  for (; rest >= size; size *= 30, length++) rest -= size;
  let tail = "";
  for (; length > 0; length--, rest = Math.floor(rest / 30)) tail = symbols[rest % 30] + tail;
  return `t${rest + 1}${tail}`;
}

export function foreground(pid: number) {
  return { pid, name: `${PLANTED}_name`, argv: [`${PLANTED}_arg`], cwd: `/${PLANTED}/cwd` };
}

export function status(state: string, app?: string, fields: Fields = {}) {
  return { state, app, title: `${PLANTED}_status_title`, msg: `${PLANTED}_msg`, ...fields };
}

export function terminal(address: string, fields: Fields = {}): Fields {
  return {
    address,
    argv: [`${PLANTED}_argv`],
    cwd: `/${PLANTED}/start`,
    labels: {
      where: `${PLANTED}_space / ${PLANTED}_tab`,
      [`${PLANTED}_label`]: `${PLANTED}_value`,
    },
    name: `${PLANTED}_terminal_name`,
    title: `${PLANTED}_title`,
    identity: `${PLANTED}_identity`,
    template: `${PLANTED}_template`,
    parent: `${PLANTED}_parent`,
    submit: `${PLANTED}_submit`,
    stop: `${PLANTED}_stop`,
    reason: `${PLANTED}_reason`,
    first_message: { sent: false, reason: `${PLANTED}_first_message` },
    records: { [`${PLANTED}_record`]: status("working", `${PLANTED}_record_app`) },
    state: "live",
    screen: "exact",
    created_ms: since,
    cols: 80,
    rows: 24,
    turn: 3,
    pid: 4_000_001,
    reported: false,
    status: null,
    status_ms: null,
    ...fields,
  };
}

export function agent(address: string, state = "working", app = "claude-code", pid = 101) {
  return terminal(address, {
    reported: true,
    status: status(state, app),
    status_ms: since,
    foreground: foreground(pid),
  });
}

type Request = { jsonrpc: string; id: number; method: string; params: Fields };
type Context = { after: (cleanup: () => void | Promise<void>) => void };

export async function temporaryRuntime(t: Context) {
  const runtime = await mkdtemp(join(tmpdir(), "devws-core-"));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  const endpoint = join(runtime, "herdr-core", "default.sock");
  await mkdir(dirname(endpoint), { mode: 0o700 });
  return { runtime, endpoint };
}

/** A herdr-core server without any real terminal. It records each request line. */
export async function fakeHerdrCore(t: Context) {
  const { runtime, endpoint } = await temporaryRuntime(t);
  const sockets = new Set<Socket>();
  const subscribers = new Set<Socket>();
  const core = {
    runtime,
    endpoint,
    lines: [] as string[],
    terminals: [] as unknown[],
    hello: {
      generation: 1,
      version: "0.1.23",
      core: { id: CORE_ID, name: `${PLANTED}_host` },
      framed: false,
      methods: ["hello", "terminal.list", "terminal.send", `${PLANTED}_method`],
      features: [`${PLANTED}_feature`],
      logout_linger_user: `${PLANTED}_user`,
    } as Fields,
    list: {
      hidden_finished: 0,
      machines: [{ name: `${PLANTED}_machine`, target: `${PLANTED}_target`, state: "connected" }],
    } as Fields,
    /** Return true to replace the normal answer. */
    answer: undefined as ((request: Request, socket: Socket) => boolean) | undefined,
    count: (method: string) =>
      core.lines.filter((line) => (JSON.parse(line) as Request).method === method).length,
    connections: () => sockets.size,
    notify(message: Fields) {
      const line = JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n";
      for (const socket of subscribers) socket.write(line);
    },
    event(type: string, data: Fields = {}) {
      core.notify({ method: "event", params: { seq: 1, type, terminal: "t1b", data } });
    },
    dropConnections() {
      for (const socket of sockets) socket.destroy();
    },
    async stop() {
      core.dropConnections();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(endpoint, resolve);
      });
      await chmod(endpoint, 0o755);
    },
  };
  const results: Record<string, () => Fields> = {
    hello: () => core.hello,
    "terminal.list": () => ({ ...core.list, terminals: core.terminals }),
    "events.subscribe": () => ({ seq: 1, terminals: core.terminals }),
  };
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => {
      sockets.delete(socket);
      subscribers.delete(socket);
    });
    let input = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      input += chunk;
      for (let end = input.indexOf("\n"); end >= 0; end = input.indexOf("\n")) {
        const line = input.slice(0, end);
        input = input.slice(end + 1);
        core.lines.push(line);
        const request = JSON.parse(line) as Request;
        if (core.answer?.(request, socket)) continue;
        const { id, method } = request;
        socket.write(JSON.stringify({ jsonrpc: "2.0", id, result: results[method]!() }) + "\n");
        if (method === "events.subscribe") subscribers.add(socket);
      }
    });
  });
  t.after(core.stop);
  await core.listen();
  return core;
}
