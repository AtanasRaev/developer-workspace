import assert from "node:assert/strict";
import childProcess, { type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { createHerdrCredentialStore } from "./credential-store.ts";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };
import { startCoreCli } from "./fixtures/herdr-core-run.ts";
import {
  address,
  agent,
  fakeHerdrCore,
  PLANTED,
  sinceText,
  terminal,
} from "./fixtures/herdr-core-server.ts";
import { syntheticHttps } from "./fixtures/herdr-https.ts";
import { manualClock } from "./fixtures/herdr-manual-clock.ts";
import { fakeHerdr, reply } from "./fixtures/herdr-server.ts";
import { runHerdrCommand } from "./herdr-command.ts";
import { HerdrConnector } from "./herdr-connector.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";

const options = {
  skip: process.platform !== "linux" || process.geteuid?.() === 0,
  timeout: 30_000,
};
const id = randomUUID();
const credential = `herdr1.${id}.${"A".repeat(43)}`;
const row = (state = "working", pid = 101, app = "codex") => agent("t7k", state, app, pid);
const later = (pid: number, app = "codex") => ({
  ...row("working", pid, app),
  status_ms: Date.parse(sinceText) + 1,
});
const unproven = () => ({ ...row(), foreground: null });
async function waitFor(done: () => boolean) {
  const end = performance.now() + 6000;
  while (!done()) {
    assert.ok(performance.now() < end, "Condition timeout");
    await sleep(5);
  }
}
async function setup(t: TestContext, intervalMs = 10) {
  const core = await fakeHerdrCore(t);
  core.terminals = [row()];
  const state = join(core.runtime, "state");
  const clock = manualClock();
  const messages: string[] = [];
  const bodies: string[] = [];
  const requests: HerdrSubmissionInput[] = [];
  const intake = {
    status: 204,
    held: [] as ServerResponse[],
    minimum: "",
  };
  const server = await syntheticHttps(t, core.runtime, (req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
    req.on("end", () => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/api/v1/herdr/intake");
      assert.equal(req.headers.authorization, `Bearer ${credential}`);
      assert.doesNotMatch(JSON.stringify(req.headers) + body, /PLANTED_SECRET|t7k|2026-01-02/);
      bodies.push(body);
      requests.push(HerdrSubmissionInput.parse(JSON.parse(body)));
      if (intake.minimum) res.setHeader("herdr-minimum-baseline-at", intake.minimum);
      if (intake.status === -1) intake.held.push(res);
      else if (!intake.status) res.destroy();
      else res.writeHead(intake.status).end(intake.status === 204 ? undefined : PLANTED);
    });
  });
  const authority = getCACertificates();
  setDefaultCACertificates([...authority, await readFile(server.cert, "utf8")]);
  t.after(() => setDefaultCACertificates(authority));
  const limits = { intervalMs, answerMs: 500, processStart: (): string | undefined => "100" };
  const selection = { endpoint: core.endpoint, scope: "session" } as const;
  const open = async (count = 1024) => {
    const connector = new HerdrConnector(state, {
      provider: "herdr-core",
      clock,
      coreLimits: limits,
      limits: { count },
      destination: { server: server.origin, deviceId: id, credential },
      notice: (message) => messages.push(message),
      onDeliveryBlocked: () => messages.push("blocked"),
    });
    t.after(() => connector.close());
    connector.approve(selection);
    await connector.start();
    return connector;
  };
  const baselines = () => requests.filter((request) => request.kind === "baseline");
  const change = (...rows: unknown[]) => {
    clock.advance(10);
    core.terminals = rows;
    core.event("status", { message: PLANTED });
  };
  const expectCount = async (count: number) => {
    await waitFor(() => requests.length >= count);
    assert.equal(requests.length, count);
    return requests[count - 1]!;
  };
  return {
    core,
    state,
    open,
    clock,
    limits,
    selection,
    intake,
    requests,
    bodies,
    baselines,
    change,
    expectCount,
    messages,
    server,
  };
}

async function files(state: string) {
  return Promise.all(
    (await readdir(state)).sort().map((name) => readFile(join(state, name), "utf8")),
  );
}

test(
  "late proof, permission, error, interrupt, shell, suspension and replacement",
  options,
  async (t) => {
    const { core, open, expectCount, change, baselines, bodies, messages, state, clock } =
      await setup(t, 80);
    const local = {
      ...row(),
      status: { state: "working", app: "codex", kind: PLANTED, progress: PLANTED, turn: PLANTED },
    };
    core.terminals = [unproven()];
    core.answer = ({ method }) => {
      if (method === "terminal.list" && core.count(method) === 3)
        core.terminals = [local, terminal("t2"), agent("remote/t3")];
      return false;
    };
    const connector = await open();
    await expectCount(4);
    const [empty, first] = baselines();
    assert.deepEqual(empty!.observations, []);
    const { agentSessionId, observationId } = first!.observations[0]!;
    const sentAt = new Date(clock.now() + 1).toISOString();
    assert.equal(
      bodies[2],
      JSON.stringify({
        version: 1,
        submissionId: first!.submissionId,
        streamId: first!.streamId,
        sentAt,
        sequence: 0,
        kind: "baseline",
        gapBeforeBaseline: true,
        observations: [
          {
            provider: "herdr-core",
            agentSessionId,
            observationId,
            agentType: "codex",
            status: "working",
            observedAt: sentAt,
            order: 1,
          },
        ],
      }),
    );
    let count = 4;
    for (const status of ["blocked", "error", "idle", "working", "done", "working"]) {
      change(row(status));
      const batch = await expectCount(++count);
      assert.equal(batch.kind, "observations");
      assert.equal(batch.streamId, first!.streamId);
      assert.equal(batch.observations[0]!.agentSessionId, agentSessionId);
      assert.equal(batch.observations[0]!.status, status === "error" ? "unknown" : status);
    }
    async function replace(...rows: unknown[]) {
      change(...rows);
      await expectCount((count += 2));
      const base = baselines().at(-1)!;
      assert.equal(base.gapBeforeBaseline, true);
      return base.observations[0]?.agentSessionId;
    }
    const shell = terminal("t7k", { reported: true });
    assert.equal(await replace(shell), undefined); // Ctrl+Z
    assert.equal(await replace(row()), agentSessionId); // fg or same script leader
    assert.equal(await replace(shell), undefined);
    const restarted = await replace(later(102));
    const appChanged = await replace(row("working", 102, "pi"));
    // A new foreground process in the same shell never inherits the previous ID.
    const next = await replace(later(103, "pi"));
    assert.equal(new Set([agentSessionId, restarted, appChanged, next]).size, 4);
    assert.equal(await replace(terminal("t7k", { state: "finished" })), undefined);
    await connector.close();
    assert.doesNotMatch(
      JSON.stringify([messages, await files(state), bodies]),
      /PLANTED_SECRET|t7k|remote|2026-01-02/,
    );
    assert.ok(!bodies.join("").includes(sinceText));
    for (const line of core.lines) {
      const request = JSON.parse(line);
      assert.ok(["hello", "terminal.list", "events.subscribe"].includes(request.method));
      assert.deepEqual(request.params, {});
    }
  },
);

test(
  "no proof has a bounded retry and a reused PID needs the same start time",
  options,
  async (t) => {
    const { core, open, limits, change, expectCount, baselines } = await setup(t, 30);
    let start: string | undefined;
    limits.processStart = () => start;
    await open();
    await waitFor(() => core.count("terminal.list") >= 3);
    await sleep(150);
    assert.equal(core.count("terminal.list"), 3);
    assert.deepEqual(baselines()[0]!.observations, []);
    start = "100";
    change(row());
    await expectCount(4);
    start = "101";
    change(later(101));
    await expectCount(6);
    assert.notEqual(
      baselines()[1]!.observations[0]!.agentSessionId,
      baselines()[2]!.observations[0]!.agentSessionId,
    );
    start = undefined;
    change(row());
    await expectCount(8);
    assert.deepEqual(baselines()[3]!.observations, []);
  },
);

test(
  "missed events, restart, full stop, slow answers and clock changes give fresh baselines",
  options,
  async (t) => {
    const { core, open, clock, change, requests, expectCount, baselines, messages } = await setup(
      t,
      40,
    );
    const connector = await open();
    await expectCount(2);
    core.notify({ method: "missed" });
    await expectCount(4);
    core.dropConnections();
    await expectCount(6);
    await core.stop();
    await waitFor(() => connector.health === "stale");
    await sleep(100);
    await core.listen();
    await expectCount(8);
    core.answer = ({ method }) => method === "terminal.list";
    change(row());
    await waitFor(() => connector.health === "stale");
    core.answer = undefined;
    await expectCount(10);
    assert.equal(messages.filter((m) => m.includes("gap")).length, 4);
    assert.equal(messages.filter((m) => m.startsWith("Reading")).length, 5);
    const lists = core.count("terminal.list");
    clock.jump(2000);
    change(row("blocked"));
    await expectCount(12);
    assert.equal(core.count("terminal.list"), lists + 1);
    assert.equal(baselines().length, 6);
    assert.equal(new Set(baselines().map((b) => b.streamId)).size, 6);
    assert.equal(new Set(baselines().map((b) => b.observations[0]!.agentSessionId)).size, 1);
    assert.deepEqual(
      baselines().map((b) => b.gapBeforeBaseline),
      [false, true, true, true, true, true],
    );
    assert.equal(baselines().at(-1)!.observations[0]!.status, "blocked");
    clock.advance(30_000);
    change(row("blocked"));
    assert.equal((await expectCount(13)).kind, "heartbeat");
    assert.equal(requests.at(-1)!.sequence, 2);
    assert.equal(messages.filter((m) => m.startsWith("Reading")).length, 5);
  },
);

test(
  "a burst coalesces, unchanged lists do not upload, and the endpoint stays exclusive",
  options,
  async (t) => {
    const { core, state, open, selection, expectCount, change, requests } = await setup(t, 1000);
    const starts: number[] = [];
    core.answer = ({ method }) => {
      if (method === "terminal.list") starts.push(performance.now());
      return false;
    };
    await open();
    await expectCount(2);
    const other = new HerdrConnector(state + "-other", { provider: "herdr-core" });
    t.after(() => other.close());
    assert.throws(() => other.approve({ ...selection, scope: ["excluded"] }), /this machine only/);
    other.approve(selection);
    await assert.rejects(other.start(), /HERDR_CONNECTOR_ACTIVE/);
    const legacy = await fakeHerdr(t);
    const simultaneous = new HerdrConnector(state + "-legacy");
    t.after(() => simultaneous.close());
    simultaneous.approve({ endpoint: legacy.endpoint, scope: "session" });
    await simultaneous.start();
    await waitFor(() => legacy.calls.length === 1);
    change(row("blocked"));
    for (let n = 0; n < 1000; n++) core.event("status");
    assert.equal((await expectCount(3)).kind, "observations");
    change(row("blocked"));
    await waitFor(() => starts.length >= 3);
    await sleep(100);
    assert.equal(starts.length, 3);
    assert.ok(starts[2]! - starts[1]! >= 970);
    assert.equal(requests.length, 3);
  },
);

test(
  "a held upload cannot outlive missed events, and a list across a clock jump is discarded",
  options,
  async (t) => {
    const { core, open, intake, change, expectCount, baselines, clock } = await setup(t);
    intake.status = -1;
    await open();
    await waitFor(() => intake.held.length === 1);
    intake.status = 204;
    core.notify({ method: "missed" });
    await expectCount(3);
    await waitFor(() => intake.held[0]!.destroyed);
    assert.equal(baselines()[1]!.gapBeforeBaseline, true);
    const queue = t.mock.method(HerdrLocalState.prototype, "queue");
    core.answer = ({ method }) => {
      if (method === "terminal.list") {
        clock.jump(3000);
        core.terminals = [row("done")];
        core.answer = undefined;
      }
      return false;
    };
    change(row("idle"));
    await expectCount(5);
    assert.equal(core.count("terminal.list"), 4);
    // Only the fresh list can reach the queue.
    assert.equal(queue.mock.callCount(), 1);
    assert.equal(baselines()[2]!.observations[0]!.status, "done");
  },
);

test("a saved queue reopens with a new session and no old readings", options, async (t) => {
  const { open, expectCount, intake, baselines, state, clock } = await setup(t);
  intake.status = -1;
  const first = await open();
  await expectCount(1);
  await first.close();
  assert.doesNotMatch((await files(state)).join(""), /PLANTED_SECRET|t7k|2026-01-02/);
  assert.match(await readFile(join(state, "queue.json"), "utf8"), /herdr-core/);
  clock.advance(1000);
  intake.status = 204;
  const second = await open();
  await expectCount(3);
  assert.notEqual(
    baselines()[0]!.observations[0]!.agentSessionId,
    baselines()[1]!.observations[0]!.agentSessionId,
  );
  assert.equal(baselines()[1]!.gapBeforeBaseline, true);
  await waitFor(() => second.pending().length === 0);
});

for (const status of [0, 401, 409, 429, 503]) {
  test(`intake failure ${status} follows the shared retry and queue rules`, options, async (t) => {
    const { open, intake, bodies, clock, expectCount, messages, change, requests, baselines } =
      await setup(t);
    intake.status = status;
    const connector = await open(2);
    await expectCount(1);
    const retry = status === 0 || status === 429 || status === 503;
    if (retry) {
      for (const delay of [250, 500]) {
        await waitFor(() => clock.waits().includes(delay));
        clock.advance(delay);
      }
      await expectCount(3);
      assert.equal(new Set(bodies).size, 1);
    }
    if (status === 401) await waitFor(() => messages.includes("blocked"));
    intake.status = 204;
    change(row("idle"));
    await waitFor(() => connector.pending().length === 2);
    change(row("done"));
    await waitFor(() => connector.pending().some((r) => "kind" in r));
    assert.equal(requests.length, retry ? 3 : 1);
    clock.advance(8100);
    change(row("blocked"));
    if (status === 401) {
      await waitFor(() => connector.pending().some((r) => "status" in r && r.status === "blocked"));
      assert.equal(requests.length, 1);
    } else {
      await expectCount(retry ? 5 : 3);
      assert.equal(baselines().at(-1)!.gapBeforeBaseline, true);
      assert.equal(baselines().at(-1)!.observations[0]!.status, "blocked");
    }
  });
}

test("a server bound prompts a new list even without an event", options, async (t) => {
  const { open, intake, clock, expectCount, baselines } = await setup(t, 200);
  intake.status = 409;
  intake.minimum = new Date(clock.now() + 500).toISOString();
  await open();
  await expectCount(1);
  intake.status = 204;
  await expectCount(3);
  assert.equal(baselines()[1]!.sentAt, intake.minimum);
});

test("the login prompt and the keyring select exactly one provider", options, async (t) => {
  const server = "https://example.com";
  const old = { server, deviceId: id };
  const core = { ...old, provider: "herdr-core" } as const;
  const args = ["--server", server, "--device", id];
  const selected = ["--provider", "herdr-core"];
  const env = process.env.DBUS_SESSION_BUS_ADDRESS;
  process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/synthetic";
  const entries = new Map<string, string>();
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, "spawn", (file: string, args: string[], options: SpawnOptions) => {
    assert.equal(file, "/usr/bin/secret-tool");
    const key = args.at(-1)!;
    assert.doesNotMatch(JSON.stringify(args), /PLANTED_SECRET|herdr1\./);
    if (args[0] === "clear") entries.delete(key);
    if (args[0] === "store") entries.set(key, credential);
    const script =
      args[0] === "store"
        ? 'let data=""; for await (const part of process.stdin) data+=part; if(data!==process.argv[1]) process.exit(1)'
        : args[0] === "lookup" && !entries.has(key)
          ? "process.exit(1)"
          : "process.stdout.write(process.argv[1])";
    return spawn(
      process.execPath,
      ["--input-type=module", "-e", script, entries.get(key) ?? ""],
      options,
    );
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (env === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
    else process.env.DBUS_SESSION_BUS_ADDRESS = env;
  });
  const io = { input: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() };
  await assert.rejects(
    runHerdrCommand(["login", ...selected, ...args], assert.fail, io),
    /interactive terminal/,
  );
  const prompt = io.stderr.read().toString();
  assert.match(prompt, /Provider herdr-core on this machine/);
  assert.match(prompt, /It never sends them.*[\s\S]*Enter the device credential to agree/);
  const store = createHerdrCredentialStore();
  await store.save(old, credential);
  assert.ok(
    entries.has(
      createHash("sha256")
        .update(JSON.stringify(["herdr", server, id]))
        .digest("hex"),
    ),
  );
  await assert.rejects(store.read(core), /No saved credential/);
  const run = ["run", ...args, "--state", "/synthetic", "--endpoint", "/synthetic/socket"];
  await assert.rejects(
    runHerdrCommand([...run, ...selected], assert.fail),
    /login --provider herdr-core/,
  );
  await store.save(core, credential);
  assert.equal(entries.size, 2);
  assert.equal(await store.read(core), credential);
  // A run without --hooks must leave standard input alone, even on an early failure.
  const fake = await fakeHerdrCore(t);
  fake.hello.generation = 2;
  await assert.rejects(
    runHerdrCommand(
      [
        "run",
        ...selected,
        ...args,
        "--endpoint",
        fake.endpoint,
        "--state",
        join(fake.runtime, "state"),
      ],
      assert.fail,
      io,
    ),
    /unsupported protocol generation/,
  );
  assert.equal(io.input.destroyed, false);
  const out: string[] = [];
  await runHerdrCommand(["logout", ...args], (m) => out.push(m));
  await assert.rejects(store.read(old), /No saved credential/);
  await assert.rejects(
    runHerdrCommand([...run, "--scope", "session"], assert.fail),
    /No saved credential.*hidden prompt/,
  );
  assert.equal(await store.read(core), credential);
  await store.save(old, credential);
  await runHerdrCommand(["logout", ...selected, ...args], (m) => out.push(m));
  await assert.rejects(store.read(core), /No saved credential/);
  assert.equal(await store.read(old), credential);
  assert.doesNotMatch(out.join(""), /herdr1\.|PLANTED_SECRET/);
});

test("run rejects invalid, incomplete and conflicting options before login", options, async () => {
  const base = [
    "run",
    "--provider",
    "herdr-core",
    "--server",
    "https://example.com",
    "--device",
    id,
    "--state",
    "/synthetic",
  ];
  for (const args of [
    [...base, "--scope", "session"],
    [...base, "--hooks"],
    ["login", "--server", "https://example.com", "--device", "invalid", "--provider", "other"],
    [
      "login",
      "--server",
      "https://example.com",
      "--device",
      "invalid",
      "--provider",
      "herdr-core",
      "--provider",
      "herdr-core",
    ],
    base.slice(0, -2),
    base.slice(0, -1),
    ["run", "--provider", "other", ...base.slice(3)],
    [...base, "--bad", "x"],
    [...base, "--endpoint", "relative"],
    ["run", ...base.slice(3)],
  ])
    await assert.rejects(
      runHerdrCommand(args, assert.fail),
      /Use workspace|Omit --scope|absolute herdr-core/,
    );
});

test(
  "the state directory retains its provider across stop and refuses a mixed queue",
  options,
  async (t) => {
    const { core, state, selection, clock } = await setup(t);
    const legacy = await fakeHerdr(t);
    const other = new HerdrLocalState(state, clock.now);
    const storage = new HerdrLocalState(state, clock.now, {}, "herdr-core");
    const approved = storage.approve(selection);
    storage.begin(approved, true);
    const entry = {
      provider: "herdr",
      agentSessionId: randomUUID(),
      agentType: "pi",
      status: "idle",
    } as const;
    assert.throws(() => storage.queue(approved, [entry]), /HERDR_LOCAL_STATE_UNAVAILABLE/);
    storage.queue(approved, [{ ...entry, provider: "herdr-core" }]);
    const path = join(state, "queue.json");
    await writeFile(path, (await readFile(path, "utf8")).replace("herdr-core", "herdr"));
    assert.throws(() => storage.queue(approved), /HERDR_LOCAL_STATE_UNAVAILABLE/);
    const before = await files(state);
    assert.throws(() => other.stop(), /another provider/);
    assert.throws(
      () => other.approve({ ...selection, endpoint: legacy.endpoint }),
      /another provider/,
    );
    assert.deepEqual(await files(state), before);
    storage.stop();
    assert.throws(() => other.approval(), /another provider/);
    const oldState = join(core.runtime, "old");
    const original = new HerdrLocalState(oldState, clock.now);
    original.approve({ ...selection, endpoint: legacy.endpoint });
    const connector = new HerdrConnector(oldState, { provider: "herdr-core" });
    t.after(() => connector.close());
    assert.throws(() => connector.approve(selection), /another provider/);
    original.stop();
    assert.throws(() => connector.approve(selection), /another provider/);
  },
);

test("Herdr 0.9.5 retains the consent, queue, delivery and request bytes", options, async (t) => {
  const { server, state, clock, intake, expectCount, bodies } = await setup(t);
  const legacy = await fakeHerdr(t);
  const connector = new HerdrConnector(state, {
    clock,
    destination: { server: server.origin, deviceId: id, credential },
  });
  t.after(() => connector.close());
  connector.approve({ endpoint: legacy.endpoint, scope: "session" });
  intake.status = -1;
  await connector.start();
  const inventory = { type: "agent_list", agents: fixture.inventory.result.agents.slice(0, 1) };
  const ack = { type: "subscription_started" };
  for (const [i, result] of [fixture.ping.result, ack, inventory, ack, inventory].entries()) {
    await waitFor(() => legacy.calls.length > i);
    reply(legacy.calls[i]!, result, result === ack);
  }
  const base = await expectCount(1);
  assert.equal(base.kind, "baseline");
  const sentAt = new Date(clock.now()).toISOString();
  const { agentSessionId, observationId } = base.observations[0]!;
  const sample = { provider: "herdr", agentSessionId, agentType: "codex", status: "working" };
  assert.equal(
    bodies[0],
    JSON.stringify({
      version: 1,
      submissionId: base.submissionId,
      streamId: base.streamId,
      sentAt,
      sequence: 0,
      kind: "baseline",
      gapBeforeBaseline: false,
      observations: [
        {
          provider: "herdr",
          agentSessionId,
          observationId,
          agentType: "codex",
          status: "working",
          observedAt: sentAt,
          order: 1,
        },
      ],
    }),
  );
  const approvalId = JSON.parse(await readFile(join(state, "consent.json"), "utf8")).id;
  const binding = createHash("sha256")
    .update(JSON.stringify([server.origin, id]))
    .digest("hex");
  assert.deepEqual(await files(state), [
    JSON.stringify({ id: approvalId, endpoint: legacy.endpoint, scope: "session" }),
    JSON.stringify({ binding, confirmedMinimum: 0, pendingMinimum: clock.now() + 1 }),
    JSON.stringify({
      approvalId,
      nextOrder: 2,
      records: [
        {
          observationId: connector.pending()[0]!.observationId,
          observedAt: sentAt,
          order: 1,
          ...sample,
        },
      ],
    }),
  ]);
});

for (const fault of ["generation", "unknown state", "shape", "overflow"] as const) {
  test(`the real CLI stops without uploading on ${fault}`, options, async (t) => {
    const { core, server, requests } = await setup(t);
    if (fault === "generation") core.hello.generation = 2;
    if (fault === "unknown state") core.terminals = [row(PLANTED)];
    if (fault === "shape") core.terminals = [{ address: PLANTED }];
    if (fault === "overflow")
      core.terminals = Array.from({ length: 257 }, (_, i) =>
        agent(address(i + 1), "done", "pi", process.pid),
      );
    const cli = startCoreCli(
      t,
      core.runtime,
      server,
      { id, credential },
      "--endpoint",
      core.endpoint,
    );
    assert.equal(await cli.ended, 1);
    assert.match(cli.stderr, new RegExp(fault === "overflow" ? "256 agents" : fault));
    assert.doesNotMatch(cli.stdout + cli.stderr, /PLANTED_SECRET|t7k|herdr1\./);
    assert.equal(requests.length, 0);
  });
}

for (const phase of [
  "hello",
  "events.subscribe",
  "terminal.list",
  "upload",
  "retry",
  "idle",
  "reconnect",
]) {
  test(`Ctrl+C clears the queue during ${phase}`, options, async (t) => {
    const { core, state, server, intake, requests } = await setup(t);
    core.terminals = [agent("t7k", "working", PLANTED, process.pid)];
    core.answer = ({ method }) => method === phase;
    if (phase === "upload") intake.status = -1;
    if (phase === "retry") intake.status = 503;
    const run = startCoreCli(t, core.runtime, server, { id, credential });
    if (phase === "upload" || phase === "retry") await waitFor(() => requests.length >= 1);
    else if (phase === "idle" || phase === "reconnect") {
      await waitFor(() => requests.length === 2);
      if (phase === "reconnect") {
        await core.stop();
        await waitFor(() => run.stdout.includes("gap"));
      }
    } else await waitFor(() => core.count(phase) > 0);
    run.child.kill("SIGINT");
    assert.equal(await run.ended, 0);
    assert.equal(run.stderr, "");
    assert.match(run.stdout, /herdr-core collection stopped/);
    assert.doesNotMatch(run.stdout, /PLANTED_SECRET|t7k|herdr1\.|\//);
    assert.ok(!(await readdir(state)).includes("queue.json"));
    assert.deepEqual(JSON.parse(await readFile(join(state, "consent.json"), "utf8")), {
      provider: "herdr-core",
      stopped: true,
      interrupted: true,
    });
  });
}

test(
  "a slow first list records a gap and retries before the first baseline",
  options,
  async (t) => {
    const { core, open, expectCount, baselines, messages } = await setup(t);
    core.answer = ({ method }) => method === "terminal.list" && core.count(method) === 1;
    await open();
    await expectCount(2);
    assert.match(messages[0]!, /herdr-core does not answer/);
    assert.equal(messages.filter((m) => m.includes("gap")).length, 1);
    assert.equal(baselines()[0]!.gapBeforeBaseline, true);
  },
);

test(
  "an offline server leaves an ordered queue and a local stop cancels retry",
  options,
  async (t) => {
    const { open, clock, server, requests, state } = await setup(t);
    await new Promise<void>((resolve) => server.server.close(() => resolve()));
    const connector = await open();
    await waitFor(() => clock.waits().includes(250));
    assert.deepEqual(
      connector.pending().map((r) => r.order),
      [1],
    );
    connector.stop();
    await connector.finished();
    assert.equal(requests.length, 0);
    assert.deepEqual(clock.waits(), []);
    assert.ok(!(await readdir(state)).includes("queue.json"));
  },
);

test(
  "a clock jump during an upload discards the old queue and prompts a new baseline",
  options,
  async (t) => {
    const { open, intake, clock, expectCount, baselines, core } = await setup(t);
    intake.status = -1;
    await open();
    await expectCount(1);
    clock.jump(2000);
    core.terminals = [row("blocked")];
    intake.status = 204;
    intake.held[0]!.writeHead(204).end();
    assert.equal((await expectCount(3)).kind, "heartbeat");
    assert.equal(baselines()[1]!.gapBeforeBaseline, true);
    assert.equal(baselines()[1]!.observations[0]!.status, "blocked");
  },
);

test("a local withdrawal during a list stops collection without an upload", options, async (t) => {
  const { open, core, state, requests, clock, messages } = await setup(t);
  core.answer = ({ method }) => {
    if (method === "terminal.list") new HerdrLocalState(state, clock.now, {}, "herdr-core").stop();
    return false;
  };
  const connector = await open();
  await assert.rejects(connector.finished(), /approval/);
  assert.deepEqual(messages, []);
  assert.equal(requests.length, 0);
});

test(
  "the command reports a busy endpoint and a blocked upload without private data",
  options,
  async (t) => {
    const { core, server, intake } = await setup(t);
    intake.status = 401;
    const run = startCoreCli(t, core.runtime, server, { id, credential });
    await waitFor(() => run.stdout.includes("uploads stopped"));
    assert.match(run.stdout, /herdr-core uploads stopped/);
    const duplicate = startCoreCli(t, core.runtime, server, { id, credential });
    assert.equal(await duplicate.ended, 1);
    assert.match(duplicate.stderr, /already uses this endpoint/);
    assert.doesNotMatch(duplicate.stderr + run.stdout, /PLANTED_SECRET|herdr1\.|t7k/);
    run.child.kill("SIGINT");
    assert.equal(await run.ended, 0);
  },
);

test("two providers cannot claim the same new state directory", options, async (t) => {
  const { state, clock, selection } = await setup(t);
  const local = new HerdrLocalState(state, clock.now, {}, "herdr-core");
  const path = join(state, "consent.json");
  const sync = fs.fsyncSync;
  // Another process writes its stop between the initial read and publication.
  t.mock.method(
    fs,
    "fsyncSync",
    (fd: number) => {
      sync(fd);
      fs.writeFileSync(path, '{"stopped":true}', { mode: 0o600, flag: "wx" });
    },
    { times: 1 },
  );
  syncBuiltinESMExports();
  try {
    assert.throws(() => local.approve(selection), /HERDR_LOCAL_STATE_UNAVAILABLE/);
    assert.equal(await readFile(path, "utf8"), '{"stopped":true}');
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a change during an upload prompts the next list", options, async (t) => {
  const { open, intake, core, expectCount, change } = await setup(t);
  intake.status = -1;
  await open();
  await expectCount(1);
  change(row("blocked"));
  await sleep(100);
  intake.status = 204;
  intake.held[0]!.writeHead(204).end();
  assert.equal((await expectCount(3)).kind, "observations");
  assert.equal(core.count("terminal.list"), 2);
});

function observations(batch: HerdrSubmissionInput) {
  assert.ok("observations" in batch);
  return batch.observations;
}

test("only command and script wrappers can supply shell proof", options, async (t) => {
  const { core, open, expectCount } = await setup(t);
  const rows = [];
  let wrappers = 0;
  for (const shell of ["sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "tcsh"]) {
    for (const arg of [undefined, "-i", "-li", "--login", "--no-config", "+c", "--command-line"]) {
      const argv = arg ? [shell, arg] : [shell];
      for (const name of [shell, "", "/bin/" + shell]) {
        rows.push({ ...agent(address(rows.length + 1)), foreground: { pid: 101, name, argv } });
      }
    }
    for (const arg of [
      PLANTED,
      "-c",
      "-cecho",
      "-ic echo",
      "--command",
      "--command=echo",
      "--commands",
      "--commands=echo",
    ]) {
      rows.push({
        ...agent(address(rows.length + 1)),
        foreground: { pid: 101, name: shell, argv: [shell, "-i", arg] },
      });
      wrappers++;
    }
  }
  core.terminals = rows;
  await open();
  assert.equal(observations(await expectCount(1)).length, wrappers);
});

test("a second shell, suspension and editors cannot take a report", options, async (t) => {
  const { core, open, expectCount, change, baselines } = await setup(t, 30);
  const shell = { ...row(), foreground: { pid: 102, name: "bash", argv: ["bash", "-i"] } };
  const editor = { ...row(), foreground: { pid: 103, name: "editor", argv: [PLANTED] } };
  // The first status precedes the foreground update.
  core.terminals = [shell];
  await open();
  assert.deepEqual(observations(await expectCount(1)), []);
  await expectCount(2);
  let count = 2;
  const replace = async (value: unknown) => {
    change(value);
    await expectCount((count += 2));
    return baselines()
      .at(-1)!
      .observations.map((sample) => sample.agentSessionId);
  };
  const first = await replace(row());
  assert.equal(first.length, 1);
  assert.deepEqual(await replace(shell), []); // Ctrl+Z
  assert.deepEqual(await replace(row()), first);
  assert.deepEqual(await replace(editor), []); // The agent opens an editor.
  assert.deepEqual(await replace(row()), first);
  assert.deepEqual(await replace(shell), []); // Kill without a clear.
  core.terminals = [editor];
  core.dropConnections();
  await expectCount((count += 2));
  assert.deepEqual(baselines().at(-1)!.observations, []);
  const second = await replace(later(104));
  assert.equal(second.length, 1);
  assert.notDeepEqual(second, first);
  assert.deepEqual(await replace(row("working", 105)), []); // Older report.
  assert.deepEqual(await replace(later(104)), second);
  assert.deepEqual(await replace({ ...shell, status: null }), []); // Normal exit.
});

test("replacement baselines and changes use random session order", options, async (t) => {
  const { core, open, expectCount, change } = await setup(t);
  const rows = Array.from({ length: 16 }, (_, i) => agent(address(i + 1)));
  core.terminals = rows;
  await open();
  const ordered = (batch: HerdrSubmissionInput) => {
    const ids = observations(batch).map((sample) => sample.agentSessionId);
    assert.equal(ids.length, rows.length);
    assert.deepEqual(ids, [...ids].sort());
    return ids;
  };
  const first = ordered(await expectCount(1));
  await expectCount(2);
  rows[0] = agent("t1", "working", "pi", 102);
  change(...rows);
  const next = ordered(await expectCount(3));
  assert.equal(next.filter((id) => !first.includes(id)).length, 1);
  await expectCount(4);
  change(
    ...rows.map((entry) => ({ ...entry, status: { ...(entry.status as object), state: "done" } })),
  );
  assert.deepEqual(ordered(await expectCount(5)), next);
});

test("a change during a list prompts another list", options, async (t) => {
  const { core, open, expectCount } = await setup(t);
  core.answer = ({ method, id }, socket) => {
    if (method !== "terminal.list") return false;
    core.answer = undefined;
    const result = { ...core.list, terminals: core.terminals };
    core.terminals = [row("done")];
    core.event("status");
    setTimeout(() => socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"), 50);
    return true;
  };
  await open();
  assert.equal(observations(await expectCount(1))[0]!.status, "working");
  assert.equal(observations(await expectCount(3))[0]!.status, "done");
  assert.equal(core.count("terminal.list"), 2);
});

test("a new device retains the provider of an interrupted approval", options, async (t) => {
  const { state, selection } = await setup(t);
  const local = new HerdrLocalState(state, Date.now, {}, "herdr-core");
  const first = local.bindDelivery(local.approve(selection), "a".repeat(64));
  local.begin(first, true);
  local.stop();
  const next = local.approve(selection);
  assert.equal(next.interrupted, true);
  const bound = local.bindDelivery(next, "b".repeat(64));
  assert.deepEqual(local.approval(), bound);
  assert.equal(bound.interrupted, undefined);
});

test("approval rejects a missing socket before the run", options, async (t) => {
  const { core, state, selection } = await setup(t);
  await core.stop();
  const connector = new HerdrConnector(state, { provider: "herdr-core" });
  t.after(() => connector.close());
  assert.throws(() => connector.approve(selection), /There is no herdr-core socket/);
  assert.deepEqual(await files(state), []);
});

test("a closed output stops collection and clears the queue", options, async (t) => {
  const { core, server, state, expectCount } = await setup(t);
  const run = startCoreCli(t, core.runtime, server, { id, credential });
  await expectCount(2);
  run.child.stdout.destroy();
  core.dropConnections();
  assert.equal(await run.ended, 0);
  assert.equal(run.stderr, "The local Herdr output ended.\n");
  assert.ok(!(await readdir(state)).includes("queue.json"));
  assert.equal(new HerdrLocalState(state, Date.now, {}, "herdr-core").approval(), undefined);
});

for (const trigger of ["event", "Ctrl+C"]) {
  test(`another run replaces approval before ${trigger}`, options, async (t) => {
    const { core, server, expectCount } = await setup(t);
    const other = await fakeHerdrCore(t);
    const first = startCoreCli(t, core.runtime, server, { id, credential });
    await expectCount(2);
    const second = startCoreCli(
      t,
      core.runtime,
      server,
      { id, credential },
      "--endpoint",
      other.endpoint,
    );
    await expectCount(4);
    if (trigger === "event") core.event("status");
    else first.child.kill("SIGINT");
    assert.equal(await first.ended, 1);
    assert.match(first.stderr, /approval.*--state/);
    const local = new HerdrLocalState(join(core.runtime, "state"), Date.now, {}, "herdr-core");
    assert.equal(local.approval()?.endpoint, other.endpoint);
    second.child.kill("SIGINT");
    assert.equal(await second.ended, 0);
  });
}

test(
  "a crash at first publication leaves usable consent without hard links",
  options,
  async (t) => {
    const { state, selection } = await setup(t);
    const crash = childProcess.spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { HerdrLocalState } from "${new URL("./herdr-local-state.ts", import.meta.url).href}";
    for (const method of ["renameSync", "linkSync"]) {
      const original = fs[method];
      fs[method] = (...args) => {
        original(...args);
        process.kill(process.pid, "SIGKILL");
      };
    }
    syncBuiltinESMExports();
    new HerdrLocalState(process.argv[1], Date.now).approve(JSON.parse(process.argv[2]));
  `,
      state,
      JSON.stringify(selection),
    ]);
    assert.equal(crash.signal, "SIGKILL");
    const local = new HerdrLocalState(state, Date.now);
    assert.equal(local.approval(), undefined);
    assert.deepEqual(await files(state), ['{"stopped":true}']);
    const links = t.mock.method(fs, "linkSync", assert.fail);
    syncBuiltinESMExports();
    try {
      const other = new HerdrLocalState(state + "-other", Date.now, {}, "herdr-core");
      assert.ok(other.permits(other.approve(selection)));
      assert.ok(local.permits(local.approve(selection)));
      assert.equal(links.mock.callCount(), 0);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  },
);

test("the first rename excludes another provider until publication", options, async (t) => {
  const { state, selection } = await setup(t);
  const local = new HerdrLocalState(state, Date.now);
  const other = new HerdrLocalState(state, Date.now, {}, "herdr-core");
  const rename = fs.renameSync;
  let refused = false;
  t.mock.method(
    fs,
    "renameSync",
    (from: string, to: string) => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      try {
        other.approve(selection);
      } catch {
        refused = true;
      }
      rename(from, to);
    },
    { times: 1 },
  );
  syncBuiltinESMExports();
  try {
    assert.ok(local.permits(local.approve(selection)));
    assert.ok(refused);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test(
  "Herdr refuses a different approval before start and during collection",
  options,
  async (t) => {
    const { state } = await setup(t);
    const legacy = await fakeHerdr(t);
    const local = new HerdrLocalState(state, Date.now);
    const connector = new HerdrConnector(state);
    t.after(() => connector.close());
    const selection = { endpoint: legacy.endpoint, scope: "session" } as const;
    connector.approve(selection);
    local.approve(selection);
    await assert.rejects(connector.start(), /lost its approval/);
    connector.approve(selection);
    await connector.start();
    await waitFor(() => legacy.calls.length > 0);
    local.approve(selection);
    reply(legacy.calls[0]!, fixture.ping.result);
    await assert.rejects(connector.finished(), /lost its approval/);

    connector.approve(selection);
    await connector.start();
    await waitFor(() => legacy.calls.length === 2);
    // A close cancels the pending ping without starting recovery or reading another approval.
    const permits = t.mock.method(HerdrLocalState.prototype, "permits", () => false);
    await connector.close();
    assert.equal(permits.mock.callCount(), 0);
  },
);

test("a run detects lost approval while the socket is down", options, async (t) => {
  const { open, core, state, expectCount, messages } = await setup(t, 50);
  const connector = await open();
  await expectCount(2);
  await core.stop();
  await waitFor(() => messages.some((message) => message.includes("gap")));
  assert.ok(messages.every((message) => !message.includes("does not answer")));
  new HerdrLocalState(state, Date.now, {}, "herdr-core").stop();
  await assert.rejects(connector.finished(), /lost its approval/);
});
