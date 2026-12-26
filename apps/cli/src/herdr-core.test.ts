import assert from "node:assert/strict";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import timers from "node:timers/promises";
import { inspect } from "node:util";
import {
  address,
  agent,
  CORE_ID,
  fakeHerdrCore,
  foreground,
  PLANTED,
  sinceText,
  status,
  temporaryRuntime,
  terminal,
} from "./fixtures/herdr-core-server.ts";
import { until } from "./fixtures/herdr-server.ts";
import {
  encodeCoreRequest,
  readCoreNotification,
  readCoreTerminals,
  type CoreInventory,
} from "./herdr-core-contract.ts";
import {
  checkCoreEndpoint,
  CoreConnection,
  CoreLines,
  isOwnSocket,
  processStart,
} from "./herdr-core-ipc.ts";
import { defaults, HerdrCoreProvider } from "./herdr-core-reader.ts";

const skip = process.platform === "win32" || process.geteuid?.() === 0;
const unusable = /unusable shape/;
const lost = /ended or failed/;

type Core = Awaited<ReturnType<typeof fakeHerdrCore>>;
type Limits = NonNullable<ConstructorParameters<typeof HerdrCoreProvider>[1]["limits"]>;

/** Runs the provider. `events` has each inventory and "gap" in order. */
function run(t: TestContext, core: Core, watchMs?: number, limits: Limits = {}) {
  const events: (CoreInventory | "gap")[] = [];
  const provider = new HerdrCoreProvider(core.endpoint, {
    watchMs,
    onReading: async (inventory) => void events.push(inventory),
    onGap: async () => void events.push("gap"),
    limits: { intervalMs: 20, processStart: () => "1", ...limits },
  });
  t.after(() => provider.close());
  void provider.start();
  const readings = () => events.filter((event) => event !== "gap");
  return { provider, events, readings, last: () => readings().at(-1)! };
}

async function snapshot(t: TestContext, core: Core, limits?: Limits) {
  const { provider, last } = run(t, core, undefined, limits);
  await provider.finished();
  return last();
}

/** Checks the message and makes sure that the error has no data from herdr-core. */
async function fails(t: TestContext, core: Core, message: RegExp, limits?: Limits) {
  const { provider, events } = run(t, core, undefined, limits);
  await assert.rejects(provider.finished(), (error: Error) => {
    assert.match(error.message, message);
    assert.ok(!inspect(error, { depth: 10, showHidden: true }).includes(PLANTED));
    return true;
  });
  assert.deepEqual(events, []);
}

test("the only request function permits three methods without parameters", () => {
  for (const method of ["hello", "terminal.list", "events.subscribe"]) {
    assert.deepEqual(JSON.parse(encodeCoreRequest(7, method)), {
      jsonrpc: "2.0",
      id: 7,
      method,
      params: {},
    });
    for (const params of [{ framed: true }, { calls_you: "x" }, { all: false }, ["x"]]) {
      assert.throws(() => encodeCoreRequest(7, method, params), /not permitted/);
    }
  }
  for (const method of ["terminal.send", "terminal.get", "doc.get", "server.stop", "toString"]) {
    assert.throws(() => encodeCoreRequest(7, method), /not permitted/);
  }
});

test("a snapshot sends two requests and keeps only the permitted fields", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.list.hidden_finished = 2;
  core.terminals = [
    agent("t1", "working", "claude-code", 101),
    agent("t1b", "blocked", "codex", 102),
    agent("rohan/t1b", "strange"),
    terminal("t1z"),
    terminal("t20", { reported: true, status_ms: 5 }),
    agent("t65jk", "idle", `${PLANTED}_app`),
    { ...agent("t9z"), state: "finished" },
  ];
  core.hello.added = `${PLANTED}_added`;
  core.list.added = `${PLANTED}_added`;
  const { readings, leftOut } = await snapshot(t, core);
  assert.deepEqual(core.lines, [
    '{"jsonrpc":"2.0","id":1,"method":"hello","params":{}}',
    '{"jsonrpc":"2.0","id":2,"method":"terminal.list","params":{}}',
  ]);
  assert.deepEqual(leftOut, { otherMachine: 1, finished: 3, neverReported: 1, noCurrentStatus: 1 });
  assert.deepEqual(
    readings.map(({ agentType, status, since }) => [agentType, status, since]).sort(),
    [
      ["claude", "working", sinceText],
      ["codex", "blocked", sinceText],
      ["unknown", "idle", sinceText],
    ],
  );
  for (const reading of readings) {
    assert.deepEqual(Object.keys(reading).sort(), [
      "agentType",
      "session",
      "since",
      "slot",
      "status",
    ]);
    assert.match(reading.slot, /^[\w-]{43}$/);
    assert.match(reading.session!, /^[\w-]{43}$/);
  }
  const output = JSON.stringify({ readings, leftOut });
  assert.ok(!output.includes(PLANTED));
});

const keys = {
  owners: new Map(),
  coreId: CORE_ID,
  key: new Uint8Array(32),
  processStart: () => "1",
};
const list = (...terminals: unknown[]) => ({ terminals, hidden_finished: 0 });
const one = (value: unknown, options = {}) =>
  readCoreTerminals(list(value), { ...keys, owners: new Map(), ...options }).readings[0]!;

test("states and apps come from fixed lists", () => {
  for (const [word, expected] of Object.entries({
    idle: "idle",
    working: "working",
    blocked: "blocked",
    done: "done",
    error: "unknown",
  })) {
    assert.equal(one(agent("t1b", word)).status, expected);
  }
  for (const word of ["", "clear", "Working", "constructor", `${PLANTED}_state`]) {
    assert.throws(() => one(agent("t1b", word)), {
      message: /unknown state\. The reading stopped/,
    });
  }
  for (const [app, expected] of Object.entries({
    claude: "claude",
    "claude-code": "claude",
    codex: "codex",
    opencode: "opencode",
    pi: "pi",
    "": "unknown",
    Claude: "unknown",
    constructor: "unknown",
  })) {
    assert.equal(one(agent("t1b", "idle", app)).agentType, expected);
  }
  assert.equal(
    one({ ...agent("t1b"), status: { state: "blocked", kind: "auth" } }).agentType,
    "unknown",
  );
});

test("the reading stops for each field with an unusable type", () => {
  const base = agent("t1b");
  const bad: unknown[] = [
    null,
    "t1b",
    { ...base, address: undefined },
    { ...base, address: 1 },
    { ...base, address: "name" },
    { ...base, state: undefined },
    { ...base, state: "paused" },
    { ...base, reported: "yes" },
    { ...base, reported: undefined },
    { ...base, reported: false },
    { ...base, status: "working" },
    { ...base, status: {} },
    { ...base, status: { state: 1 } },
    { ...base, status: { state: "idle", app: 1 } },
    { ...base, status: { state: "idle", app: null } },
    { ...base, status_ms: undefined },
    { ...base, status_ms: "1" },
    { ...base, status_ms: -1 },
    { ...base, status_ms: 1.5 },
    { ...base, status_ms: Number.MAX_SAFE_INTEGER },
    { ...base, foreground: "claude" },
    { ...base, foreground: {} },
    { ...base, foreground: foreground(0) },
    { ...base, foreground: { ...foreground(101), name: 1 } },
    { ...base, foreground: { ...foreground(101), argv: "x" } },
    { ...base, foreground: { ...foreground(101), argv: ["sh", 1] } },
    { ...base, foreground: { ...foreground(101), pid: "101" } },
  ];
  for (const value of bad) {
    assert.throws(() => one(value), { message: unusable }, JSON.stringify(value));
  }
  assert.throws(() => readCoreTerminals(list(base, base), keys), { message: unusable });
  for (const result of [
    {},
    { terminals: [] },
    { terminals: {}, hidden_finished: 0 },
    { terminals: [], hidden_finished: -1 },
  ]) {
    assert.throws(() => readCoreTerminals(result, keys), { message: unusable });
  }
});

const MAX_ADDRESS = "t6kf3jk5";
const addresses = ["t1", "t9", "t10", "t19", "t1b", "t1z", "t20", "t100", "t65jk", MAX_ADDRESS];

test("the addresses are those of herdr-core 0.1.23", { skip }, async (t) => {
  // The last pair checks the u32 limit of address() in terminals.rs.
  assert.deepEqual([1, 9, 10, 19, 20, 39, 40, 280, 148_377, 2 ** 32 - 1].map(address), addresses);
  for (const symbol of "0123456789bcdfghjkmnpqrstvwxyz") {
    assert.ok(one(agent(`t9${symbol}`)));
  }
  const core = await fakeHerdrCore(t);
  core.terminals = addresses.map((value) => agent(value));
  assert.equal((await snapshot(t, core)).readings.length, addresses.length);

  core.terminals = [];
  const { readings, last } = run(t, core, 60_000);
  await until(() => readings().length === 1);
  for (const [index, value] of addresses.entries()) {
    core.terminals.push(agent(value));
    core.event("created");
    await until(() => readings().length === index + 2);
    assert.equal(last().readings.length, index + 1);
  }

  for (const value of [
    "t0",
    "t01",
    "t1a",
    "t1l",
    "t1B",
    "t",
    "",
    "tb",
    "T1",
    "xt1",
    "t1!",
    "t1\n",
    "t6kf3jk6",
    "t10000000",
  ]) {
    assert.throws(() => one(agent(value)), { message: unusable }, value);
  }
  for (const value of [`t1${PLANTED}`, `${PLANTED}`]) {
    core.terminals = [agent(value)];
    await fails(t, core, unusable);
  }
});

test("a missing process gives no session, and missing optional fields have their default", () => {
  assert.equal(one({ ...agent("t1b"), foreground: null }).session, null);
  const empty = { ...foreground(101), name: "", argv: [] };
  assert.equal(one({ ...agent("t1b"), foreground: empty }).session, one(agent("t1b")).session);
  assert.equal(one({ ...agent("t1b"), foreground: { ...empty, name: "sh" } }).session, null);
  assert.equal(
    one({ ...agent("t1b"), foreground: { ...empty, name: "editor", argv: ["sh"] } }).session,
    one(agent("t1b")).session,
  );
  assert.equal(one(agent("t1b"), { processStart: () => undefined }).session, null);
  const { leftOut } = readCoreTerminals(list({ address: "t1b", state: "live" }), keys);
  assert.equal(leftOut.neverReported, 1);
});

test("slots and sessions change only with their proof", () => {
  const first = one(agent("t1b"));
  assert.deepEqual(one(agent("t1b", "idle")).session, first.session);
  // Another app in the same process, a new process, and a reused process ID.
  for (const next of [
    one(agent("t1b", "working", "codex")),
    one(agent("t1b", "working", `${PLANTED}_app`)),
    one(agent("t1b", "working", "claude-code", 102)),
    one(agent("t1b"), { processStart: () => "2" }),
  ]) {
    assert.equal(next.slot, first.slot);
    assert.notEqual(next.session, first.session);
  }
  for (const next of [
    one(agent("t2k")),
    one(agent("t1b"), { coreId: "another" }),
    one(agent("t1b"), { key: new Uint8Array(32).fill(1) }),
  ]) {
    assert.notEqual(next.slot, first.slot);
    assert.notEqual(next.session, first.session);
  }
});

test("the order of the readings does not follow the addresses", () => {
  const addresses = Array.from({ length: 20 }, (_, index) => agent(address(index + 1)));
  const slots = readCoreTerminals(list(...addresses), keys).readings.map(({ slot }) => slot);
  assert.deepEqual(slots, [...slots].sort());
});

test("the process start time comes from the running process", { skip }, (t) => {
  if (process.platform !== "linux") return t.skip();
  // Linux gives the time in ticks of 10 ms after the system start.
  const seconds = () => Number(processStart(process.pid)) / 100;
  assert.ok(Math.abs(seconds() - (uptime() - process.uptime())) < 5);
  // The name of a process can look like other fields.
  const { title } = process;
  t.after(() => (process.title = title));
  process.title = "a) 1 (b";
  assert.ok(Math.abs(seconds() - (uptime() - process.uptime())) < 5);
  assert.equal(processStart(2 ** 30), undefined);
});

test("a list can have 512 terminals, not 513", () => {
  const many = Array.from({ length: 513 }, (_, index) => agent(address(index + 1)));
  assert.equal(readCoreTerminals(list(...many.slice(1)), keys).readings.length, 512);
  assert.throws(() => readCoreTerminals(list(...many), keys), /more than 512 terminals/);
});

test("notifications give only a fixed word", () => {
  const read = (message: object) =>
    readCoreNotification(Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message })));
  const event = (type: unknown) => read({ method: "event", params: { type } });
  for (const type of ["title", "labels", "size", "doc"]) assert.equal(event(type), "none");
  for (const type of ["status", "foreground", "finished", "created", "a_new_type"]) {
    assert.equal(event(type), "change");
  }
  assert.equal(read({ method: "heartbeat", params: { seq: 1 } }), "none");
  assert.equal(read({ method: "missed", params: { seq: 1, terminals: [] } }), "missed");
  for (const message of [
    {},
    { method: `${PLANTED}_method`, params: { type: "status" } },
    { method: "event" },
    { method: "event", params: {} },
    { method: "heartbeat", id: 1 },
    { method: "heartbeat", jsonrpc: "1.0" },
  ]) {
    assert.throws(() => read(message), { message: unusable });
  }
});

test("the reading stops for an unusable answer", { skip }, async (t) => {
  const answers: [string, (id: number, result: object) => string, RegExp][] = [
    ["not JSON", () => `{"${PLANTED}`, unusable],
    ["an empty line", () => "", unusable],
    ["not JSON-RPC 2.0", (id, result) => JSON.stringify({ id, result }), unusable],
    [
      "another ID",
      (id, result) => JSON.stringify({ jsonrpc: "2.0", id: id + 1, result }),
      unusable,
    ],
    [
      "a text ID",
      (id, result) => JSON.stringify({ jsonrpc: "2.0", id: `${id}`, result }),
      unusable,
    ],
    ["no result", (id) => JSON.stringify({ jsonrpc: "2.0", id }), unusable],
    [
      "a result and an error",
      (id, result) => JSON.stringify({ jsonrpc: "2.0", id, result, error: {} }),
      unusable,
    ],
    [
      "an error",
      (id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: PLANTED, data: { kind: PLANTED, hint: PLANTED } },
        }),
      /refused a read request/,
    ],
    [
      "a generation error",
      (id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: PLANTED, data: { kind: "unsupported_generation" } },
        }),
      /unsupported protocol generation/,
    ],
  ];
  for (const method of ["hello", "terminal.list"]) {
    for (const [name, line, message] of answers) {
      await t.test(`${method}: ${name}`, async (t) => {
        const core = await fakeHerdrCore(t);
        core.answer = (request, socket) =>
          request.method === method &&
          socket.write(
            line(request.id, method === "hello" ? core.hello : { ...core.list, terminals: [] }) +
              "\n",
          );
        await fails(t, core, message);
      });
    }
  }
});

test("the reading stops for another generation or an unusable identity", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const { core: identity } = core.hello;
  core.hello.generation = 2;
  await fails(t, core, /unsupported protocol generation\. Only generation 1/);
  for (const [generation, value] of [
    [undefined, identity],
    ["1", identity],
    [1, undefined],
    [1, { id: "" }],
    [1, { id: 1 }],
  ]) {
    Object.assign(core.hello, { generation, core: value });
    await fails(t, core, unusable);
  }
  assert.equal(core.count("terminal.list"), 0);
});

test("the transport reads split lines and limits their size and time", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b")];
  const send = (write: (socket: Socket, line: string) => void) => {
    core.answer = (request, socket) => {
      if (request.method !== "terminal.list") return false;
      const result = { ...core.list, terminals: core.terminals };
      write(socket, JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
      return true;
    };
  };
  send((socket, line) => {
    socket.write(line.slice(0, 40));
    setTimeout(() => socket.write(line.slice(40) + "\n"), 20);
  });
  assert.equal((await snapshot(t, core)).readings.length, 1);
  // Half of a message, then the end of the connection.
  send((socket, line) => socket.end(line.slice(0, 40)));
  await fails(t, core, lost);
  // Half of a message, then nothing.
  send((socket, line) => socket.write(line.slice(0, 40)));
  await fails(t, core, /did not answer in time/, { answerMs: 50 });
  // No newline: the size limit ends the reading before the end of the line.
  send((socket) => socket.write("x".repeat(3_000)));
  await fails(t, core, /too large/, { lineBytes: 2_000 });
  // The second answer in the chunk has no request.
  send((socket, line) => socket.write(`${line}\n${line}\n`));
  await fails(t, core, unusable);
});

test("a fragmented line does not keep a view of each input buffer", () => {
  const size = 4_096;
  const lines = new CoreLines(size);
  // Reuse the same byte. If the reader keeps the parts, each part becomes the last byte.
  const part = Buffer.alloc(1);
  for (let index = 0; index < size; index++) {
    part[0] = index % 2;
    assert.ok(lines.read(part).next().done);
  }
  const [line] = lines.read(Buffer.from("\n"));
  assert.equal(line!.buffer.byteLength, size);
  assert.equal(line!.toString("hex"), "0001".repeat(size / 2));
});

test("a failure during a notification stops the rest of the chunk", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.answer = ({ id }, socket) => {
    const reply = JSON.stringify({ jsonrpc: "2.0", id, result: {} });
    const beat = JSON.stringify({ jsonrpc: "2.0", method: "heartbeat" });
    socket.write([reply, beat, beat, beat, ""].join("\n"));
    return true;
  };
  const stop = new AbortController();
  const events: string[] = [];
  const connection = await CoreConnection.open(core.endpoint, stop.signal, defaults, {
    notification: (value) => {
      events.push(value);
      stop.abort();
    },
    failed: () => void events.push("failed"),
  });
  await connection.call("events.subscribe");
  await until(() => stop.signal.aborted);
  assert.deepEqual(events, ["none", "failed"]);
});

test("a line can have exactly the maximum size", () => {
  for (const parts of [["abcde\n"], ["ab", "cde", "\n"], ["\nabcde\n"]]) {
    const lines = new CoreLines(5);
    const read = parts.flatMap((part) => [...lines.read(Buffer.from(part))].map(String));
    assert.equal(read.at(-1), "abcde");
  }
  for (const parts of [["abcdef\n"], ["abc", "def"]]) {
    const lines = new CoreLines(5);
    assert.throws(() => parts.map((part) => [...lines.read(Buffer.from(part))]), /too large/);
  }
});

test("the limits have the documented values", () => {
  const { processStart: start, ...limits } = defaults;
  assert.equal(start, processStart);
  assert.deepEqual(limits, {
    answerMs: 5_000,
    silenceMs: 45_000,
    lineBytes: 4 * 1024 * 1024,
    intervalMs: 1_000,
    maxRetryMs: 8_000,
  });
});

test("the wait between connections grows and starts again after a reading", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  let refuse = 0;
  core.answer = (request, socket) => {
    if (request.method !== "hello" || refuse === 0) return false;
    refuse--;
    socket.destroy();
    return true;
  };
  const waits: number[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  t.mock.method(
    timers,
    "setTimeout",
    async (ms: number, _value: unknown, options?: { signal: AbortSignal }) => {
      waits.push(ms);
      signals.push(options?.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  );
  const { provider, events, readings } = run(t, core, 60_000, {
    intervalMs: defaults.intervalMs,
  });
  await until(() => readings().length === 1);
  refuse = 4;
  core.dropConnections();
  await until(() => readings().length === 2);
  core.dropConnections();
  await until(() => readings().length === 3);
  assert.deepEqual(waits, [1_000, 2_000, 4_000, 8_000, 8_000, 1_000]);
  assert.equal(events.length, 5);
  assert.ok(signals.every((signal) => signal?.aborted === false));
  provider.stop();
  assert.ok(signals.every((signal) => signal?.aborted));
});

test("two runs have no slot or session key in common", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b"), agent("t1c"), agent("t1d")];
  const keysOf = ({ readings }: CoreInventory) =>
    readings.flatMap(({ slot, session }) => [slot, session]);
  const found = [...keysOf(await snapshot(t, core)), ...keysOf(await snapshot(t, core))];
  assert.equal(new Set(found).size, 12);
});

test("the endpoint check accepts mode 0755 only in a private folder", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const folder = dirname(core.endpoint);
  const unsafe = /Check the herdr-core socket path and ownership/;
  checkCoreEndpoint(core.endpoint);
  for (const mode of [0o750, 0o705, 0o701]) {
    await chmod(folder, mode);
    assert.throws(() => checkCoreEndpoint(core.endpoint), unsafe);
    await fails(t, core, unsafe);
  }
  assert.deepEqual(core.lines, []);
  await chmod(folder, 0o700);
  await symlink(core.endpoint, join(folder, "link.sock"));
  await writeFile(join(folder, "file.sock"), "");
  await symlink(folder, join(core.runtime, "linked"));
  for (const endpoint of [
    join(folder, "link.sock"),
    join(folder, "file.sock"),
    join(core.runtime, "linked", "default.sock"),
    join(folder, "x".repeat(110)),
    "default.sock",
    `${folder}/../herdr-core/default.sock`,
  ]) {
    assert.throws(() => checkCoreEndpoint(endpoint), unsafe);
  }
  for (const path of [join(folder, "none.sock"), join(core.runtime, "none", "default.sock")]) {
    assert.throws(() => checkCoreEndpoint(path), /There is no herdr-core socket/);
  }
  const uid = process.geteuid!();
  const socket = { isSocket: () => true, uid };
  assert.equal(isOwnSocket(socket, uid), true);
  assert.equal(isOwnSocket({ ...socket, uid: uid + 1 }, uid), false);
  assert.equal(isOwnSocket({ ...socket, uid: 0 }, uid), false);
  assert.equal(isOwnSocket({ ...socket, isSocket: () => false }, uid), false);
  // The folder and the socket belong to another user.
  const { geteuid } = process;
  t.after(() => (process.geteuid = geteuid));
  process.geteuid = () => uid + 1;
  assert.throws(() => checkCoreEndpoint(core.endpoint), unsafe);
  process.geteuid = geteuid;
  checkCoreEndpoint(core.endpoint);
});

test("title events do not start a reading and status events do", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b")];
  const { readings } = run(t, core, 60_000);
  await until(() => readings().length === 1);
  for (let index = 0; index < 200; index++) core.event("title", { title: `${PLANTED}_${index}` });
  for (let index = 0; index < 5; index++) {
    core.event("status");
    await until(() => readings().length === index + 2);
  }
  assert.equal(core.count("terminal.list"), 6);
});

test("many events in one interval give one more reading", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const times: number[] = [];
  core.answer = (request) => {
    if (request.method === "terminal.list") times.push(performance.now());
    return false;
  };
  const { readings } = run(t, core, 60_000, { intervalMs: 300 });
  await until(() => readings().length === 1);
  for (let index = 0; index < 200; index++) core.event("status");
  await until(() => readings().length === 2);
  assert.equal(times.length, 2);
  assert.ok(times[1]! - times[0]! > 200);
});

test("a watch subscribes on its own connection before the first list", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const { readings } = run(t, core, 60_000);
  await until(() => readings().length === 1);
  assert.deepEqual(
    core.lines.map((line) => JSON.parse(line) as unknown),
    ["hello", "events.subscribe", "hello", "terminal.list"].map((method, index) => ({
      jsonrpc: "2.0",
      id: (index % 2) + 1,
      method,
      params: {},
    })),
  );
});

test("shell startup options do not supply a script or command", () => {
  const proof = (name: string, ...args: string[]) =>
    one({ ...agent("t1"), foreground: { pid: 101, name, argv: [name, ...args] } }).session;
  for (const [shell, ...options] of [
    ["bash", "--rcfile", PLANTED],
    ["bash", "--init-file", PLANTED],
    ["fish", "-C", PLANTED],
    ["fish", "--init-command", PLANTED],
    ["fish", "--init-command=" + PLANTED],
    ["fish", "-Cecho"],
    ["fish", "-Chere\ncommand"],
    ["fish", "-hPilNnvC", PLANTED],
    ["fish", "-iC", PLANTED],
  ] as const) {
    assert.equal(proof(shell, ...options, "-i"), null);
    assert.ok(proof(shell, ...options, "script"));
    assert.ok(proof(shell, ...options, "-c", "-x"));
  }
  assert.equal(proof("bash", "--rcfile", "-c", "--init-file", PLANTED), null);
  assert.equal(proof("fish", "-C", "-c", "--init-command", PLANTED), null);
  for (const shell of ["bash", "zsh", "sh", "dash", "ksh", "nu", "tcsh"]) {
    assert.ok(proof(shell, "-C", "script"));
    assert.ok(proof(shell, "--init-command", "script"));
  }
  assert.equal(proof("fish", "--"), null);
  for (const script of ["-C", "--init-command", "-", "+C"]) {
    assert.ok(proof("fish", "--", script));
  }
  for (const option of ["-dC", "-o/tmp/C", "-pC", "-fC"]) {
    assert.ok(proof("fish", option, "script"));
  }
  assert.ok(proof("fish", "-cC"));
  assert.ok(proof("fish", "--rcfile", "script"));
  assert.ok(proof("zsh", "--init-file", "script"));
});

test("only a future state time permits an older report from a different process", () => {
  const owners = new Map();
  const time = Date.parse(sinceText);
  const proof = (pid: number, status_ms: number, now: number) =>
    one({ ...agent("t1", "working", "codex", pid), status_ms }, { owners, now: () => now }).session;
  const first = proof(101, time, time);
  assert.ok(first);
  assert.equal(proof(102, time - 1, time), null);
  assert.equal(proof(101, time - 10, time), first);
  assert.ok(proof(102, time - 9, time));
});

test("a replacement in a slot gives a new session", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const starts = new Map([[101, "1"]]);
  const { readings, last } = run(t, core, 60_000, { processStart: (pid) => starts.get(pid) });
  const sessions: (string | null)[] = [];
  const next = async (value: unknown) => {
    core.terminals = [value];
    const count = readings().length;
    if (count) core.event("foreground");
    await until(() => readings().length > count);
    sessions.push(last().readings[0]!.session);
  };
  core.terminals = [agent("t1b")];
  await until(() => readings().length === 1);
  sessions.push(last().readings[0]!.session);
  await next(agent("t1b", "idle"));
  assert.equal(sessions[1], sessions[0]);
  await next(agent("t1b", "working", "codex"));
  starts.set(102, "5");
  await next({ ...agent("t1b", "working", "codex", 102), status_ms: Date.parse(sinceText) + 1 });
  starts.set(102, "9");
  await next({ ...agent("t1b", "working", "codex", 102), status_ms: Date.parse(sinceText) + 2 });
  assert.equal(new Set(sessions).size, 4);
  await next(agent("t1b", "working", "codex", 102));
  assert.equal(sessions.at(-1), sessions[4]);
  assert.equal(new Set(readings().map(({ readings }) => readings[0]!.slot)).size, 1);
});

test("a restart of the core gives one gap, then a new reading", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b")];
  const { events, readings } = run(t, core, 60_000);
  await until(() => readings().length === 1);
  const reconnect = t.mock.method(CoreConnection, "open");
  await core.stop();
  await until(() => reconnect.mock.callCount() >= 2);
  assert.equal(events.length, 2);
  await core.listen();
  await until(() => events.length === 3);
  assert.equal(events[1], "gap");
  assert.deepEqual(events[2], events[0]);
});

test("each lost connection gives a gap", { skip }, async (t) => {
  for (const method of ["events.subscribe", "terminal.list"]) {
    const core = await fakeHerdrCore(t);
    let connection: Socket | undefined;
    core.answer = (request, socket) => {
      if (request.method === method) connection = socket;
      return false;
    };
    const { events, readings } = run(t, core, 60_000);
    await until(() => readings().length === 1);
    connection!.destroy();
    await until(() => readings().length === 2);
    assert.equal(events[1], "gap");
  }
});

test("several notifications in one chunk and one in two parts are read", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  let events: Socket | undefined;
  core.answer = (request, socket) => {
    if (request.method !== "events.subscribe") return false;
    events = socket;
    const answer = JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { seq: 1 } });
    // The first events can come in the same chunk as the answer.
    return socket.write(`${answer}\n${heartbeat}\n${status}\n`);
  };
  const heartbeat = JSON.stringify({ jsonrpc: "2.0", method: "heartbeat", params: { seq: 1 } });
  const status = JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "status" } });
  // The size limit is for one message, not for all of them.
  const watch = run(t, core, 60_000, { lineBytes: 1_000 });
  await until(() => watch.readings().length === 1);
  events!.write(`${heartbeat}\n`.repeat(20));
  events!.write(`${heartbeat}\n${status}\n${heartbeat}\n${status.slice(0, 9)}`);
  await until(() => watch.readings().length === 2);
  events!.write(`${status.slice(9)}\n`);
  await until(() => watch.readings().length === 3);
  assert.ok(!watch.events.includes("gap"));
});

test("missed events and a silent core give a gap", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b")];
  const watch = run(t, core, 60_000);
  await until(() => watch.readings().length === 1);
  core.notify({ method: "missed", params: { seq: 9, terminals: [agent("t1b", "done")] } });
  await until(() => watch.events.length === 3);
  assert.equal(watch.events[1], "gap");
  assert.deepEqual(watch.events[2], watch.events[0]);
  assert.equal(core.count("hello"), 2);
  watch.provider.stop();

  const silent = run(t, core, 60_000, { silenceMs: 60 });
  await until(() => silent.events.length >= 2);
  assert.equal(silent.events[1], "gap");
});

test("a list that is late during a watch gives a gap", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const { events, readings } = run(t, core, 60_000, { answerMs: 60 });
  await until(() => readings().length === 1);
  core.answer = (request) => request.method === "terminal.list";
  core.event("status");
  await until(() => events.length === 2);
  assert.equal(events[1], "gap");
  core.answer = undefined;
  await until(() => events.length === 3);
});

test("the end of the events during a list request gives a gap", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  let connection: Socket | undefined;
  core.answer = (request, socket) => {
    if (request.method === "events.subscribe") connection = socket;
    if (request.method !== "terminal.list" || core.count("terminal.list") !== 2) return false;
    connection!.destroy();
    return true;
  };
  const { events, readings } = run(t, core, 60_000);
  await until(() => readings().length === 1);
  core.event("status");
  await until(() => readings().length === 2);
  assert.equal(events[1], "gap");
});

test("two connections must reach the same core", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.answer = (request) => {
    if (request.method === "events.subscribe") core.hello.core = { id: "another" };
    return false;
  };
  const { provider, events } = run(t, core, 60_000);
  await assert.rejects(provider.finished(), /changed between two connections/);
  assert.deepEqual(events, []);
});

test("a watch stops for an unusable message and does not connect again", { skip }, async (t) => {
  const cases: [(core: Core) => void, RegExp][] = [
    [(core) => core.notify({ method: `${PLANTED}_method` }), unusable],
    [
      (core) => {
        core.terminals = [agent("t1b", `${PLANTED}_state`)];
        core.event("status");
      },
      /unknown state/,
    ],
    [
      (core) => {
        core.hello.generation = 2;
        core.dropConnections();
      },
      /unsupported protocol generation/,
    ],
  ];
  for (const [change, message] of cases) {
    const core = await fakeHerdrCore(t);
    core.terminals = [agent("t1b")];
    const { provider, readings } = run(t, core, 60_000);
    await until(() => readings().length === 1);
    change(core);
    await assert.rejects(provider.finished(), message);
    const requests = core.lines.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(core.lines.length, requests);
    assert.equal(readings().length, 1);
  }
});

test("a watch fails if the first connection fails", { skip }, async (t) => {
  const { endpoint, runtime } = await temporaryRuntime(t);
  const options = { watchMs: 60_000, onReading: async () => {}, onGap: async () => {} };
  const missing = new HerdrCoreProvider(endpoint, options);
  await missing.start();
  await assert.rejects(missing.finished(), /There is no herdr-core socket/);
  await rm(dirname(endpoint), { recursive: true });
  await mkdir(join(runtime, "herdr-core"), { mode: 0o755 });
  const open = new HerdrCoreProvider(endpoint, options);
  await open.start();
  await assert.rejects(open.finished(), /Check the herdr-core socket path/);
});

test("a watch ends at its limit and closes both connections", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  const { provider, readings } = run(t, core, 200);
  await provider.finished();
  assert.equal(readings().length, 1);
  await until(() => core.connections() === 0);
});

test("the fixtures plant a value in each dropped field", () => {
  const { foreground: process, status: word, ...rest } = agent("t1b");
  assert.deepEqual(process, foreground(101));
  assert.deepEqual(word, status("working", "claude-code"));
  assert.ok(JSON.stringify(rest).split(PLANTED).length > 14);
});
