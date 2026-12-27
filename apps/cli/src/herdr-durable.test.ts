import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };
import { address, agent, fakeHerdrCore, PLANTED } from "./fixtures/herdr-core-server.ts";
import { syntheticHttps } from "./fixtures/herdr-https.ts";
import { manualClock } from "./fixtures/herdr-manual-clock.ts";
import { fakeHerdr, reply } from "./fixtures/herdr-server.ts";
import { runHerdrCommand } from "./herdr-command.ts";
import { HerdrDelivery } from "./herdr-delivery.ts";
import { HerdrConnector, LostApprovalError } from "./herdr-connector.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { runService } from "./herdr-service.ts";
import { Sessions, SessionError, SessionWriteError, bindingFor } from "./herdr-sessions.ts";

async function until(test: () => boolean) {
  const end = performance.now() + 8000;
  while (!test()) {
    assert.ok(performance.now() < end, "Expected provider or intake call");
    await sleep(5);
  }
}
const schema = (projects: boolean) => ({
  components: {
    schemas: {
      HerdrSubmissionInput: {
        oneOf: [
          // A marker on another variant cannot enable proposals.
          {
            properties: {
              kind: { const: "observations" },
              observations: { items: { properties: { projectId: { type: "string" } } } },
            },
          },
          {
            properties: {
              kind: { const: "baseline" },
              durableSessions: { const: true },
              endedSessionIds: { type: "array" },
              observations: {
                items: {
                  properties: {
                    slotId: { type: "string" },
                    ...(projects ? { projectId: { type: "string", format: "uuid" } } : {}),
                  },
                },
              },
            },
          },
        ],
      },
    },
  },
});
const alice = (status = "working") => ({
  ...agent("t1", status, "claude-code", process.pid),
  foreground: { pid: process.pid, name: "claude", argv: ["/usr/lib/claude-code/claude", PLANTED] },
});
const bob = {
  ...agent("t2", "idle", "codex", process.pid),
  foreground: { pid: process.pid, name: "codex", argv: ["codex", PLANTED] },
};
const skip = process.platform !== "linux" || process.geteuid?.() === 0;
async function setup(
  t: TestContext,
  provider: "herdr-core" | "herdr" = "herdr-core",
  consent = true,
  count = 1024,
) {
  const core = await fakeHerdrCore(t);
  core.terminals = [alice()];
  const deviceId = randomUUID();
  const token = "herdr1." + deviceId + "." + "A".repeat(43);
  const clock = manualClock();
  const requests: HerdrSubmissionInput[] = [];
  const baselines = () => requests.filter((r) => r.kind === "baseline");
  const bodies: string[] = [];
  const messages: string[] = [];
  const directory = join(core.runtime, "state");
  const state = new HerdrLocalState(directory, clock.now, {}, provider);
  const control = {
    old: false,
    projects: false,
    checks: 0,
    status: 204,
    hold: "",
    minimum: "",
    held: undefined as ServerResponse | undefined,
  };
  const { origin, cert } = await syntheticHttps(t, core.runtime, (req, res) => {
    if (req.method === "GET") {
      assert.equal(req.url, "/api/v1/openapi.json");
      assert.equal(req.headers.authorization, undefined);
      control.checks++;
      return res.end(JSON.stringify(control.old ? {} : schema(control.projects)));
    }
    assert.equal(req.url, "/api/v1/herdr/intake");
    assert.equal(req.headers.authorization, "Bearer " + token);
    assert.equal(req.headers["herdr-baseline-bound"], "1");
    let body = "";
    req
      .setEncoding("utf8")
      .on("data", (s) => (body += s))
      .on("end", () => {
        const value = HerdrSubmissionInput.parse(JSON.parse(body));
        assert.doesNotMatch(
          body + JSON.stringify(req.headers),
          /SENSITIVE|PLANTED|default\.sock|Bearer b2\./,
        );
        if (value.kind === "baseline" && value.durableSessions) {
          const journal = readFileSync(join(directory, "sessions.json"), "utf8");
          assert.doesNotMatch(journal, /PLANTED/);
          const file = JSON.parse(journal);
          assert.equal(file.data.pending.body, body);
        }
        requests.push(value);
        bodies.push(body);
        if (value.kind === control.hold) {
          control.held = res;
          return;
        }
        if (control.minimum) res.setHeader("Herdr-Minimum-Baseline-At", control.minimum);
        const code =
          control.status === 400 && !body.includes("durableSessions") && !body.includes("slotId")
            ? 204
            : control.status;
        res.writeHead(code).end(code === 204 ? undefined : PLANTED);
      });
  });
  const ca = getCACertificates();
  setDefaultCACertificates([...ca, readFileSync(cert, "utf8")]);
  t.after(() => setDefaultCACertificates(ca));
  const credential = consent
    ? "b2." +
      Sessions.approve(state, bindingFor(origin, deviceId), provider) +
      "." +
      token.split(".")[2]
    : token;
  async function open(endpoint = core.endpoint) {
    const connector = new HerdrConnector(directory, {
      clock,
      provider,
      coreLimits: { intervalMs: 10 },
      limits: { count },
      destination: { server: origin, deviceId, credential },
      notice: (s) => messages.push(s),
    });
    t.after(() => connector.close());
    connector.approve({ endpoint, scope: "session" });
    await connector.start();
    return connector;
  }
  const status = async () => {
    const output: string[] = [];
    await runHerdrCommand(["status", "--state", directory], (s) => output.push(s));
    assert.equal(output.length, 1);
    assert.doesNotMatch(output[0]!, /\n|PLANTED|herdr1\.|https|devws-core-/);
    return output[0]!;
  };
  const change = (...rows: unknown[]) => {
    clock.advance(10);
    core.terminals = rows;
    core.event("status", { msg: PLANTED });
  };
  return {
    open,
    core,
    requests,
    bodies,
    control,
    clock,
    baselines,
    change,
    status,
    messages,
    directory,
    origin,
    deviceId,
    credential,
  };
}
test(
  "a second inventory waits for the first heartbeat and preserves proven neighbors and exits",
  { skip },
  async (t) => {
    const { open, core, requests, control, baselines, change, status, messages, clock } =
      await setup(t);
    control.hold = "heartbeat";
    const connector = await open();
    await until(() => !!control.held);
    assert.match(
      await status(),
      /^Last recorded mode. Durable mode. Local approval and server support confirmed/,
    );
    const first = baselines()[0]!.observations[0]!;
    change(alice(), bob);
    assert.equal(core.count("terminal.list"), 1);
    control.hold = "";
    control.held!.writeHead(204).end();
    await until(() => core.count("terminal.list") >= 3);
    assert.deepEqual(
      requests.map((r) => r.kind),
      ["baseline", "heartbeat", "baseline", "heartbeat"],
    );
    const second = baselines()[1]!;
    assert.equal(second.gapBeforeBaseline, false);
    const other = second.observations.find((r) => r.agentType === "codex")!;
    assert.ok(second.observations.some((r) => r.agentSessionId === first.agentSessionId));
    change(alice(), { address: "t2", state: "finished" });
    await until(() => core.count("terminal.list") >= 5);
    assert.deepEqual(baselines()[2]!.endedSessionIds, [other.agentSessionId]);
    change(alice("blocked"));
    await until(() => requests.at(-1)?.kind === "observations");
    const last = requests.at(-1)!;
    assert.ok(last.kind === "observations");
    assert.equal(last.observations[0]!.slotId, first.slotId);
    assert.equal(last.observations[0]!.agentSessionId, first.agentSessionId);
    await connector.close();
    clock.advance(3000);
    await open();
    await until(() => baselines().length === 4);
    assert.equal(baselines()[3]!.observations[0]!.agentSessionId, first.agentSessionId);
    assert.equal(baselines()[3]!.gapBeforeBaseline, true);
    assert.doesNotMatch(JSON.stringify([messages, connector.health]), /PLANTED/);
    for (const line of core.lines)
      assert.ok(["hello", "terminal.list", "events.subscribe"].includes(JSON.parse(line).method));
  },
);
for (const hold of ["baseline", "heartbeat", "observations"]) {
  test("a restart replays exact " + hold + " bytes before reading changes", { skip }, async (t) => {
    const { open, control, requests, bodies, change, clock, core, baselines } = await setup(t);
    control.hold = hold;
    const connector = await open();
    if (hold === "observations") {
      await until(() => core.count("terminal.list") >= 2);
      change(alice("blocked"));
    }
    await until(() => !!control.held);
    const index = requests.length - 1;
    await connector.close();
    control.hold = "";
    clock.advance(180000);
    core.terminals = [alice("idle"), bob];
    await open();
    await until(() => baselines().at(-1)?.observations.length === 2);
    assert.equal(bodies[index], bodies[index + 1]);
    assert.equal(baselines().at(-1)!.gapBeforeBaseline, true);
    assert.ok(
      baselines()
        .at(-1)!
        .observations.some(
          (r) => r.agentSessionId === baselines()[0]!.observations[0]!.agentSessionId,
        ),
    );
  });
}
for (const mode of ["old", "no consent", "strict"]) {
  test("legacy compatibility with " + mode, { skip }, async (t) => {
    const { open, requests, control, status, core } = await setup(
      t,
      "herdr-core",
      mode !== "no consent",
    );
    control.old = mode === "old";
    if (mode === "strict") control.status = 400;
    await open();
    if (mode === "strict") {
      await until(() => core.count("terminal.list") >= 2);
      assert.equal(requests[0]?.kind, "baseline");
      assert.ok("durableSessions" in requests[0]!);
    }
    await until(() => requests.at(-1)?.kind === "heartbeat");
    assert.equal(control.checks, mode === "no consent" ? 0 : 1);
    assert.doesNotMatch(
      JSON.stringify(requests.slice(-2)),
      /durableSessions|slotId|endedSessionIds/,
    );
    assert.match(await status(), /^Last recorded mode. Legacy mode/);
  });
}
test(
  "protocol 22 never treats a terminal or a private reference as process proof",
  { skip },
  async (t) => {
    const { open, baselines, requests, clock } = await setup(t, "herdr");
    const fake = await fakeHerdr(t);
    const connector = await open(fake.endpoint);
    let index = 0;
    const next = async (method: string, value: unknown) => {
      await until(() => fake.calls.length > index);
      const call = fake.calls[index++]!;
      assert.equal(call.request.method, method);
      reply(call, value, method === "events.subscribe");
    };
    await next("ping", fixture.ping.result);
    await next("events.subscribe", { type: "subscription_started" });
    await next("agent.list", fixture.inventory.result);
    await next("events.subscribe", { type: "subscription_started" });
    await next("agent.list", fixture.inventory.result);
    await next("agent.list", fixture.inventory.result);
    await until(() => clock.waits().includes(30000));
    clock.advance(30000);
    await next("agent.list", fixture.inventory.result);
    await until(() => requests.length >= 3 && clock.waits().includes(30000));
    assert.deepEqual(
      requests.map((r) => r.kind),
      ["baseline", "heartbeat", "heartbeat"],
    );
    const id = () =>
      baselines()
        .at(-1)!
        .observations.find((o) => o.agentType === "codex")!;
    const first = id();
    const [one, two] = fixture.inventory.result.agents;
    const single = { type: "agent_list", agents: [{ ...one!, agent_status: "blocked" }] };
    clock.advance(30000);
    await next("agent.list", single);
    const subscribe = () => next("events.subscribe", { type: "subscription_started" });
    const baseline = async (rows: unknown) => {
      await subscribe();
      await next("agent.list", rows);
      await next("agent.list", rows);
      await until(() => clock.waits().includes(30000));
    };
    // The change on the still subscribed pane lasts for one list.
    await subscribe();
    const resumed = { ...single, agents: [one] };
    await next("agent.list", resumed);
    await until(() => clock.waits().includes(30000));
    assert.equal(id().status, "blocked");
    const resume = requests.at(-1)!;
    assert.ok(resume.kind === "observations");
    assert.deepEqual(
      resume.observations.map((o) => [o.agentSessionId, o.status]),
      [[first.agentSessionId, "working"]],
    );
    assert.equal(id().agentSessionId, first.agentSessionId);
    assert.equal(baselines().at(-1)!.gapBeforeBaseline, false);
    clock.advance(30000);
    await next("agent.list", { ...single, agents: [one, two] });
    await baseline(fixture.inventory.result);
    assert.equal(id().agentSessionId, first.agentSessionId);
    const change = async (rows: unknown, exit = false) => {
      const before = id();
      clock.advance(1000);
      if (exit)
        fake.calls[1]!.socket.write(
          JSON.stringify({ event: "pane_exited", data: { ...one, type: "pane_exited" } }) + "\n",
        );
      else clock.advance(29000);
      await next("agent.list", rows);
      if (exit) {
        await subscribe();
        // The covered pane has its own baseline before the replacement can join it.
        await until(() => fake.calls.length > index);
        assert.deepEqual(baselines().at(-1)!.endedSessionIds, [before.agentSessionId]);
        assert.deepEqual(
          baselines()
            .at(-1)!
            .observations.map((o) => o.agentType),
          ["pi"],
        );
        clock.advance(10);
        await next("agent.list", rows);
      }
      await next("agent.list", rows);
      await until(() => clock.waits().includes(30000));
      return before;
    };
    const previous = await change(fixture.inventory.result, true);
    assert.deepEqual(baselines().at(-2)!.endedSessionIds, [previous.agentSessionId]);
    assert.deepEqual(baselines().at(-1)!.endedSessionIds, []);
    assert.equal(
      baselines()
        .at(-1)!
        .observations.find((o) => o.agentType === "pi")!.agentSessionId,
      baselines().at(-2)!.observations[0]!.agentSessionId,
    );
    assert.notEqual(id().agentSessionId, previous.agentSessionId);
    const other = { type: "agent_list", agents: [{ ...one!, agent: "claude" }, two] };
    const beforeApp = await change(other);
    assert.notEqual(
      baselines()
        .at(-1)!
        .observations.find((o) => o.agentType === "claude")!.agentSessionId,
      beforeApp.agentSessionId,
    );
    clock.advance(30000);
    await next("agent.list", fixture.inventory.result);
    await next("agent.list", fixture.inventory.result);
    await until(() => clock.waits().includes(30000));
    const beforeGap = id();
    clock.jump(120000);
    clock.advance(30000);
    await until(() => clock.waits().includes(250));
    clock.advance(250);
    await next("agent.list", single);
    await baseline(single);
    assert.equal(baselines().at(-1)!.gapBeforeBaseline, true);
    assert.notEqual(id().agentSessionId, beforeGap.agentSessionId);
    const beforeRestart = id();
    await connector.close();
    clock.advance(1000);
    await open(fake.endpoint);
    await next("ping", fixture.ping.result);
    await subscribe();
    await next("agent.list", single);
    await baseline(single);
    assert.equal(id().slotId, first.slotId);
    assert.notEqual(id().agentSessionId, beforeRestart.agentSessionId);
  },
);

test(
  "an aged bound after a five-second lead uses a fresh inventory and fresh IDs",
  { skip },
  async (t) => {
    const { open, core, control, clock, baselines } = await setup(t);
    const handled = t.mock.method(HerdrDelivery.prototype, "reconciled");
    control.minimum = new Date(clock.now() + 5001).toISOString();
    control.status = 409;
    await open();
    await until(() => baselines().length === 1);
    const first = baselines()[0]!;
    clock.advance(5000);
    core.event("status");
    await until(() => core.count("terminal.list") >= 2 && handled.mock.callCount() >= 2);
    assert.equal(baselines().length, 1);
    clock.advance(90000);
    core.terminals = [alice("blocked")];
    control.status = 204;
    control.minimum = "";
    core.event("status");
    await until(() => baselines().length === 2);
    const second = baselines()[1]!;
    assert.notEqual(second.submissionId, first.submissionId);
    assert.notEqual(second.streamId, first.streamId);
    assert.notEqual(second.observations[0]!.observationId, first.observations[0]!.observationId);
    assert.equal(second.observations[0]!.status, "blocked");
    assert.equal(Date.parse(second.sentAt), clock.now());
  },
);
test("a delayed list after a rollback transfers only a changed report", { skip }, async (t) => {
  const { open, core, clock, baselines, change } = await setup(t);
  const time = clock.now();
  core.terminals = [
    { ...bob, status_ms: time },
    { ...alice(), status_ms: time },
  ];
  await open();
  await until(() => core.count("terminal.list") >= 2);
  const original = baselines()[0]!.observations.find((r) => r.agentType === "codex")!;
  clock.jump(-5000);
  core.answer = ({ method }) => {
    if (method === "terminal.list") {
      clock.advance(7000);
      core.answer = undefined;
    }
    return false;
  };
  const docker = (app: string) => ({
    pid: process.pid,
    name: "docker",
    argv: ["docker", "compose", "exec", "x", app],
  });
  change(
    { ...bob, status_ms: time - 3000, foreground: docker("codex") },
    { ...alice(), status_ms: time, foreground: docker("claude") },
  );
  await until(() => baselines().length >= 2);
  const next = baselines()[1]!;
  assert.equal(next.gapBeforeBaseline, true);
  assert.deepEqual(next.endedSessionIds, [original.agentSessionId]);
  assert.deepEqual(
    next.observations.map((r) => r.agentType),
    ["codex"],
  );
  change({ ...bob, status_ms: time - 4000 });
  await until(() => baselines().length >= 3);
  assert.deepEqual(baselines()[2]!.observations, []);
});

test(
  "a long exchange, suspend, rollback and an empty stream require a gap",
  { skip },
  async (t) => {
    const { open, core, clock, baselines, change } = await setup(t);
    const handled = t.mock.method(HerdrDelivery.prototype, "reconciled");
    const processed = (count: number) =>
      until(() => core.count("terminal.list") >= count && handled.mock.callCount() >= count);
    await open();
    await processed(2);
    clock.advance(58000);
    change(alice(), bob);
    await processed(4);
    assert.equal(baselines()[1]!.gapBeforeBaseline, true);
    clock.jump(-5000);
    change(alice());
    await processed(5);
    assert.equal(baselines().length, 2);
    clock.advance(6000);
    change(alice());
    await processed(7);
    assert.equal(baselines()[2]!.gapBeforeBaseline, true);
    clock.jump(120000);
    change();
    await until(() => baselines().length === 4);
    assert.deepEqual(baselines()[3]!.observations, []);
    assert.equal(baselines()[3]!.durableSessions, true);
    assert.equal(baselines()[3]!.gapBeforeBaseline, true);
  },
);

test(
  "the login notice names both identifiers before the hidden prompt and status reveals no settings",
  { skip },
  async (t) => {
    const { runtime } = await fakeHerdrCore(t);
    const original = process.env;
    process.env = {
      ...original,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
      XDG_CONFIG_HOME: runtime,
    };
    t.after(() => {
      process.env = original;
    });
    const io = { input: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() };
    await assert.rejects(
      runHerdrCommand(
        [
          "login",
          "--durable",
          "--state",
          runtime,
          "--provider",
          "herdr-core",
          "--server",
          "https://example.com",
          "--device",
          randomUUID(),
        ],
        assert.fail,
        io,
      ),
      /interactive terminal/,
    );
    assert.match(
      String(io.stderr.read()),
      /irreversible identifier for each terminal place and a random ID for each agent run[\s\S]*Enter the device credential to agree/,
    );
    const messages: string[] = [];
    await runHerdrCommand(["status"], (s) => messages.push(s));
    assert.deepEqual(messages, ["No installed service. Specify --state for a terminal run."]);
  },
);

test("persistent unqualified conflicts stop with a fixed recovery action", { skip }, async (t) => {
  const { open, core, control, clock, baselines } = await setup(t);
  control.status = 409;
  const connector = await open();
  await until(() => baselines().length === 1);
  await until(() => connector.pending().length > 0);
  const end = connector.finished();
  const poke = setInterval(() => {
    clock.advance(10000);
    core.event("status");
  }, 20);
  try {
    await assert.rejects(end, /Enroll a new device/);
  } finally {
    clearInterval(poke);
  }
  assert.equal(baselines().length, 2);
});

function fakeLogin(t: TestContext, saved?: string, service = false) {
  const original = process.env;
  process.env = { ...original, DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic" };
  const calls: string[] = [];
  t.mock.method(childProcess, "spawn", (file: string, args: string[]) => {
    assert.doesNotMatch(JSON.stringify(args), /herdr1\.|b2\./);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: () => {},
    });
    if (service && file === "/usr/bin/busctl") {
      assert.ok(args.includes("SearchItems"));
      setImmediate(() => {
        child.stdout.write('aoao 1 "/synthetic" 0');
        child.emit("close", 0);
      });
      return child;
    }
    assert.equal(file, "/usr/bin/secret-tool");
    const action = args[0]!;
    calls.push(action);
    if (action === "store")
      child.stdin.on("data", (chunk) => {
        saved = String(chunk);
      });
    else assert.equal(action, "lookup");
    setImmediate(() => {
      if (action === "lookup" && saved) child.stdout.write(saved);
      child.emit("close", saved ? 0 : 1);
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    process.env = original;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return {
    calls,
    get saved() {
      return saved;
    },
  };
}

test(
  "switch modes with the saved credential only after explicit terminal consent",
  { skip },
  async (t) => {
    const { runtime } = await fakeHerdrCore(t);
    const deviceId = randomUUID();
    const token = "herdr1." + deviceId + "." + "A".repeat(43);
    const state = join(runtime, "private");
    const messages: string[] = [];
    const store = fakeLogin(t);
    const { calls } = store;
    const login = async (durable: boolean, answer: string, tty = true, dir = state) => {
      const input = Object.assign(new PassThrough(), {
        isTTY: tty,
        isRaw: false,
        setRawMode: () => {},
      });
      const stderr = Object.assign(new PassThrough(), { isTTY: tty });
      stderr.on("data", (s) => messages.push(String(s)));
      input.end(answer + "\n");
      return runHerdrCommand(
        [
          "login",
          ...(durable ? ["--durable", "--state", dir] : []),
          "--provider",
          "herdr-core",
          "--server",
          "https://example.com",
          "--device",
          deviceId,
        ],
        (s) => messages.push(s),
        { input, stderr, stdout: new PassThrough() },
      );
    };
    await login(false, token);
    assert.equal(store.saved, token);
    assert.deepEqual(calls, ["lookup", "store"]);
    await assert.rejects(login(true, "AGREE", false), /interactive terminal/);
    assert.equal(calls.length, 2);
    for (const word of ["", "yes", "agree", "AGREE "])
      await assert.rejects(login(true, word), /cancelled/);
    assert.equal(store.saved, token);
    assert.equal(existsSync(state), false);
    await login(true, "AGREE");
    assert.match(String(store.saved), /^b2\./);
    assert.ok(existsSync(join(state, "sessions.json")));
    const marker = store.saved;
    await assert.rejects(login(true, "AGREE", true, join(runtime, "missing")), /Enroll/);
    await assert.rejects(login(false, ""), /cancelled/);
    assert.equal(store.saved, marker);
    await login(false, "AGREE");
    assert.equal(store.saved, token);
    assert.equal(calls.filter((s) => s === "store").length, 3);
    assert.match(messages.join(""), /irreversible identifier.*agent run[\s\S]*Type AGREE.*durable/);
    assert.match(messages.join(""), /Type AGREE.*legacy/);
    assert.doesNotMatch(messages.join(""), /herdr1\.|b2\.|AAAAAA/);
  },
);

for (const direct of [true, false])
  test(
    "the Docker " +
      (direct ? "agent" : "shell") +
      " follows the correct lifetime across gaps and restart",
    { skip },
    async (t) => {
      const { core, change, requests, open, clock, baselines, messages } = await setup(t);
      const row = (status: string) => ({
        ...agent("t1", status, "codex", process.pid),
        foreground: {
          pid: process.pid,
          name: "docker",
          argv: [
            "/usr/bin/docker",
            "compose",
            "-f",
            PLANTED,
            "exec",
            "x",
            direct ? "codex" : "bash",
            PLANTED,
          ],
        },
      });
      const handled = t.mock.method(HerdrDelivery.prototype, "reconciled");
      const settled = async (n: number) =>
        until(() => baselines().length === n && handled.mock.calls.at(-1)?.result === true);
      core.terminals = [row("working")];
      const connector = await open();
      await settled(1);
      const id = () =>
        baselines()
          .at(-1)!
          .observations.find((r) => r.agentType === "codex")!.agentSessionId;
      const first = id();
      change(row("blocked"));
      await until(() => requests.at(-1)?.kind === "observations");
      const observations = requests.at(-1)!;
      assert.ok(observations.kind === "observations");
      assert.equal(observations.observations[0]!.agentSessionId, first);
      change(row("working"), aliceAtAnotherSlot());
      await settled(2);
      assert.equal(id(), first);
      assert.equal(baselines()[1]!.gapBeforeBaseline, false);
      clock.advance(58000);
      change(row("working"));
      await settled(3);
      assert.equal(baselines()[2]!.gapBeforeBaseline, true);
      assert.equal(id() === first, direct);
      const next = id();
      await connector.close();
      clock.advance(3000);
      await open();
      await settled(4);
      assert.equal(id() === next, direct);
      const beforeExit = id();
      clock.advance(1000);
      core.notify({
        method: "event",
        params: { type: "finished", terminal: "t1", data: { title: PLANTED } },
      });
      await settled(5);
      assert.notEqual(id(), beforeExit);
      assert.deepEqual(baselines()[4]!.endedSessionIds, [beforeExit]);
      assert.doesNotMatch(
        JSON.stringify([
          messages,
          requests,
          readFileSync(join(core.runtime, "state", "sessions.json"), "utf8"),
        ]),
        /PLANTED|docker|bash/,
      );
      function aliceAtAnotherSlot() {
        return agent("t2", "working", "claude-code", process.pid);
      }
    },
  );

test(
  "an old server can acknowledge a pending heartbeat without confirming support",
  { skip },
  async (t) => {
    const { open, control, clock, baselines, bodies, status } = await setup(t);
    control.hold = "heartbeat";
    const connector = await open();
    await until(() => !!control.held);
    const pending = bodies[1];
    await connector.close();
    control.hold = "";
    control.old = true;
    clock.advance(3000);
    await open();
    await until(() => baselines().length === 2);
    assert.equal(bodies[2], pending);
    assert.equal(control.checks, 2);
    assert.doesNotMatch(bodies[3]!, /slotId|durableSessions|endedSessionIds/);
    assert.match(await status(), /Legacy mode. The server did not confirm support/);
  },
);

test(
  "repeated lists during a baseline outage keep just two provisional records",
  { skip },
  async (t) => {
    const { core, open, control, clock, requests, change, bodies } = await setup(t);
    core.terminals = [
      alice(),
      {
        ...bob,
        foreground: {
          pid: process.pid,
          name: "docker",
          argv: ["docker", "compose", "exec", "x", "codex"],
        },
      },
    ];
    control.status = 503;
    const connector = await open();
    for (const ms of [250, 500]) {
      await until(() => clock.waits().includes(ms));
      clock.advance(ms);
    }
    await until(() => requests.length === 3);
    const lists = t.mock.method(Sessions.prototype, "startInventory");
    for (let i = 1; i <= 4; i++) {
      change(...core.terminals);
      await until(() => lists.mock.callCount() === i);
    }
    assert.deepEqual(bodies, [bodies[0], bodies[0], bodies[0]]);
    const first = requests[0]!;
    assert.ok(first.kind === "baseline");
    assert.deepEqual(
      connector.pending().map((r) => ("kind" in r ? r.kind : r.agentSessionId)),
      first.observations.map((r) => r.agentSessionId),
    );
  },
);

for (const command of ["codex", "docker compose exec x codex", "docker exec x bash"])
  test("missing evidence gets two retries before omission for " + command, { skip }, async (t) => {
    const { core, open, clock, requests, change, baselines } = await setup(t);
    const argv = command.split(" ");
    const row = { ...bob, foreground: { pid: process.pid, name: argv[0]!, argv } };
    core.terminals = [row];
    const seen = t.mock.method(HerdrDelivery.prototype, "reconciled");
    const lists = t.mock.method(Sessions.prototype, "rememberReports");
    const settled = async (n: number) =>
      until(() => baselines().length === n && seen.mock.calls.at(-1)?.result === true);
    await open();
    await settled(1);
    const id = baselines()[0]!.observations[0]!.agentSessionId;
    const before = lists.mock.callCount();
    const missing = { ...row, foreground: null };
    const saved = core.answer;
    core.answer = (req, socket) => {
      if (req.method === "terminal.list" && lists.mock.callCount() > before) core.terminals = [row];
      return saved?.(req, socket) ?? false;
    };
    change(missing);
    await until(() => lists.mock.callCount() >= before + 2);
    assert.equal(requests.length, 2);
    core.answer = saved;
    for (const other of [
      missing,
      { ...row, foreground: { pid: process.pid, name: "bash", argv: ["bash", "-i"] } },
    ]) {
      const count = lists.mock.callCount();
      const n = baselines().length;
      change(other);
      await settled(n + 1);
      assert.equal(lists.mock.callCount() - count, 4);
      assert.deepEqual(baselines()[n]!.observations, []);
      assert.deepEqual(baselines()[n]!.endedSessionIds, []);
      clock.advance(10);
      change(row);
      await settled(n + 2);
      assert.equal(baselines()[n + 1]!.observations[0]!.agentSessionId, id);
    }
  });

test("uncertain places cannot delay other changes, exits or heartbeats", { skip }, async (t) => {
  const { core, open, clock, baselines, requests, change } = await setup(t);
  const a = alice();
  const c = {
    ...bob,
    address: "t3",
    foreground: { pid: process.pid, name: "bash", argv: ["bash"] },
  };
  const missing = { ...a, foreground: null };
  const blocked = { ...bob, status: { state: "blocked", app: "codex" } };
  core.terminals = [a, bob, c];
  const seen = t.mock.method(HerdrDelivery.prototype, "reconciled");
  await open();
  await until(() => seen.mock.calls.at(-1)?.result === true);
  const first = baselines()[0]!.observations;
  const target = first.find((o) => o.agentType === "claude")!;
  const steps = [
    [missing, blocked, c],
    [a, { ...bob, foreground: null }, c],
    [missing, bob],
    [missing, bob, c],
    [missing, bob, c],
    [missing, bob, c],
  ];
  const counts: number[] = [];
  core.answer = (request) => {
    if (request.method === "terminal.list" && steps.length) {
      counts.push(requests.length);
      clock.advance(counts.length === 2 ? 26000 : 100);
      core.terminals = steps.shift()!;
    }
    return false;
  };
  change(...core.terminals);
  await until(() => counts.length === 6 && seen.mock.calls.at(-1)?.result === true);
  assert.deepEqual(counts, [2, 3, 4, 6, 8, 10]);
  assert.equal(requests[2]?.kind, "observations");
  assert.equal(requests[3]?.kind, "heartbeat");
  const block = requests[2]!;
  assert.ok(block.kind === "observations");
  assert.deepEqual(
    block.observations.map((o) => o.status),
    ["blocked"],
  );
  const b = block.observations[0]!.agentSessionId;
  const shell = first.find((o) => o !== target && o.agentSessionId !== b)!;
  for (const baseline of baselines().slice(1, 3)) {
    assert.equal(baseline.gapBeforeBaseline, false);
    expectStatus(baseline.observations, target.agentSessionId, "working");
    expectStatus(baseline.observations, b, "idle");
  }
  function expectStatus(rows: typeof first, id: string, status: string) {
    assert.equal(rows.find((o) => o.agentSessionId === id)?.status, status);
  }
  assert.equal(baselines()[1]!.observations.length, 2);
  const returned = baselines()[2]!.observations.find((o) => o.slotId === shell.slotId)!;
  assert.notEqual(returned.agentSessionId, shell.agentSessionId);
  assert.deepEqual(baselines()[2]!.endedSessionIds, [shell.agentSessionId]);
  assert.equal(baselines()[3]!.observations.length, 2);
  assert.ok(baselines()[3]!.observations.every((o) => o.slotId !== target.slotId));
});

for (const held of [true, false])
  test(
    "queue loss discards " +
      (held ? "a held status" : "temporary continuity") +
      " before submission",
    { skip },
    async (t) => {
      const { core, open, baselines, change, requests } = await setup(t, "herdr-core", true, 1);
      const target = held
        ? alice()
        : { ...alice(), foreground: { pid: process.pid, name: "vim", argv: ["vim"] } };
      core.terminals = [target];
      const seen = t.mock.method(HerdrDelivery.prototype, "reconciled");
      await open();
      await until(() => seen.mock.calls.at(-1)?.result === true);
      const id = baselines()[0]!.observations[0]!.agentSessionId;
      let lists = 0;
      core.answer = (req) => {
        if (req.method === "terminal.list" && ++lists === 2) assert.equal(requests.length, 2);
        return false;
      };
      change(held ? { ...target, foreground: null } : target, bob, { ...bob, address: "t3" });
      await until(() => baselines().length === 2 && requests.length === 4 && lists >= 3);
      const after = baselines()[1]!;
      assert.equal(after.gapBeforeBaseline, true);
      assert.equal(after.observations.length, held ? 2 : 3);
      assert.ok(after.observations.every((o) => o.agentSessionId !== id));
      assert.deepEqual(after.endedSessionIds, held ? [] : [id]);
    },
  );

for (const during of ["list", "subscription"])
  test(
    "a close during the " + during + " preserves another pane's reading",
    { skip },
    async (t) => {
      const { open, clock, baselines } = await setup(t, "herdr");
      const fake = await fakeHerdr(t);
      const removed = t.mock.method(Sessions.prototype, "forget");
      const list = fixture.inventory.result;
      const [a, b] = list.agents;
      const answer = async (index: number, result: unknown) => {
        await until(() => fake.calls.length > index);
        const call = fake.calls[index]!;
        reply(call, result, call.request.method === "events.subscribe");
      };
      const subscribe = { type: "subscription_started" };
      await open(fake.endpoint);
      await answer(0, fixture.ping.result);
      await answer(1, subscribe);
      await answer(2, list);
      await answer(3, subscribe);
      await answer(4, list);
      await answer(5, list);
      await until(() => clock.waits().includes(30000));
      const first = baselines()[0]!.observations.find((o) => o.agentType === "codex")!;
      clock.advance(30000);
      await until(() => fake.calls.length > 6);
      const transient = {
        ...list,
        agents: [
          { ...a!, agent_status: "blocked" },
          b!,
          { ...b!, pane_id: "new", terminal_id: "new" },
        ],
      };
      if (during === "subscription") {
        await answer(6, transient);
        await until(() => fake.calls.length > 7);
      }
      const before = removed.mock.callCount();
      fake.calls[1]!.socket.write(
        JSON.stringify({ event: "pane_closed", data: { ...b!, type: "pane_closed" } }) + "\n",
      );
      await until(() => removed.mock.callCount() > before);
      if (during === "list") await answer(6, transient);
      await until(() => fake.calls.length > 7);
      assert.equal(fake.calls[7]!.request.method, "events.subscribe");
      await answer(7, subscribe);
      await until(() => fake.calls.length > 8);
      assert.deepEqual(
        baselines()[1]!.observations.map((o) => [o.agentSessionId, o.status]),
        [[first.agentSessionId, "blocked"]],
      );
    },
  );

for (const mode of ["herdr-core", "herdr", "service"] as const)
  for (const withdrawn of [false, true])
    test(
      mode +
        " stops after an exit write fails with " +
        (withdrawn ? "withdrawn approval" : "a disk error"),
      { skip, timeout: 15000 },
      async (t) => {
        const provider = mode === "service" ? "herdr-core" : mode;
        const {
          directory,
          origin,
          deviceId,
          credential,
          core,
          clock,
          requests,
          messages,
          baselines,
          open,
        } = await setup(t, provider);
        fakeLogin(t, credential, mode === "service");
        const previous = process.exitCode;
        t.after(() => {
          process.exitCode = previous;
        });
        const fake = provider === "herdr" ? await fakeHerdr(t) : undefined;
        const endpoint = fake?.endpoint ?? core.endpoint;
        const agent = fixture.inventory.result.agents[0]!;
        const subscribe = { type: "subscription_started" };
        let index = 0;
        const answer = async (result: unknown) => {
          await until(() => fake!.calls.length > index);
          const call = fake!.calls[index++]!;
          reply(call, result, result === subscribe);
        };
        const finished = t.mock.method(HerdrConnector.prototype, "finished");
        const finish = t.mock.method(Sessions.prototype, "finish");
        const notice = (line: string) => messages.push(line);
        const run =
          mode === "service"
            ? runService(
                Buffer.from(
                  JSON.stringify([
                    "/fake/node",
                    "/fake/cli",
                    origin,
                    deviceId,
                    directory,
                    endpoint,
                  ]),
                ).toString("base64url"),
                notice,
              )
            : runHerdrCommand(
                [
                  "run",
                  "--server",
                  origin,
                  "--device",
                  deviceId,
                  "--state",
                  directory,
                  "--endpoint",
                  endpoint,
                  ...(fake ? ["--scope", "session"] : ["--provider", "herdr-core"]),
                ],
                notice,
              ).then(() => process.exitCode);
        if (fake) {
          const list = { type: "agent_list", agents: [agent] };
          for (const result of [fixture.ping.result, subscribe, list, subscribe, list, list])
            await answer(result);
        }
        const journal = () =>
          JSON.parse(readFileSync(join(directory, "sessions.json"), "utf8")).data;
        await until(() => requests.length === 2 && !journal().pending);
        const id = baselines()[0]!.observations[0]!.agentSessionId;
        const write = t.mock.method(
          HerdrLocalState.prototype,
          "writeSessions",
          function (this: HerdrLocalState) {
            if (withdrawn) this.stop();
            throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
          },
        );
        if (fake)
          fake.calls[1]!.socket.write(
            JSON.stringify({ event: "pane_exited", data: { ...agent, type: "pane_exited" } }) +
              "\n",
          );
        else core.notify({ method: "event", params: { type: "exit", terminal: "t1" } });
        assert.equal(await run, withdrawn ? 67 : 69);
        await assert.rejects(
          finished.mock.calls[0]!.result!,
          withdrawn ? LostApprovalError : SessionError,
        );
        assert.match(
          messages.at(-1)!,
          withdrawn ? /lost its approval/ : /free space and write permission.*state directory/,
        );
        assert.equal(write.mock.callCount(), 1);
        const book = finish.mock.calls[0]!.this;
        assert.ok(book instanceof Sessions);
        book.startInventory();
        assert.deepEqual(book.plan().endedSessionIds, [id]);
        assert.equal(finished.mock.callCount(), 1);
        write.mock.restore();
        clock.jump(Date.now() + 3000 - clock.now());
        core.terminals = [];
        await open(endpoint);
        if (fake) {
          for (const result of [fixture.ping.result, subscribe, { type: "agent_list", agents: [] }])
            await answer(result);
        }
        await until(() => baselines().length === 2);
        assert.deepEqual(baselines()[1]!.endedSessionIds, []);
        assert.deepEqual(
          journal().open.map((r: { agentSessionId: string }) => r.agentSessionId),
          [id],
        );
      },
    );

test(
  "an unreadable approval keeps the session write diagnostic during a mode change",
  { skip },
  async (t) => {
    const { open } = await setup(t);
    t.mock.method(HerdrLocalState.prototype, "writeSessions", function (this: HerdrLocalState) {
      t.mock.method(this, "permits", () => {
        throw new Error(PLANTED);
      });
      throw new Error(PLANTED);
    });
    const connector = await open();
    await assert.rejects(connector.finished(), /free space and write permission.*state directory/);
  },
);

test(
  "foreground approval loss outside a journal write keeps the original error",
  { skip },
  async (t) => {
    const { directory, origin, deviceId, credential, core } = await setup(t);
    fakeLogin(t, credential);
    const failure = new LostApprovalError("synthetic approval loss");
    t.mock.method(HerdrConnector.prototype, "start", async () => {
      throw failure;
    });
    await assert.rejects(
      runHerdrCommand(
        [
          "run",
          "--server",
          origin,
          "--device",
          deviceId,
          "--state",
          directory,
          "--endpoint",
          core.endpoint,
          "--provider",
          "herdr-core",
        ],
        () => {},
      ),
      failure,
    );
  },
);

const where = PLANTED + "_space / " + PLANTED + "_tab";
const mapped = (value: string, projectId: string) => ({ kind: "tab", value, projectId });
const saveMap = (directory: string, ...rules: unknown[]) =>
  writeFileSync(join(directory, "project-map.json"), JSON.stringify(rules), { mode: 0o600 });

test(
  "a running connector uses a confirmed rule only for a new worker, across streams and restart",
  { skip },
  async (t) => {
    const { open, control, directory, change, clock, baselines, messages, requests, bodies } =
      await setup(t);
    const reconciled = t.mock.method(HerdrDelivery.prototype, "reconciled");
    const processed = (n: number) => until(() => reconciled.mock.callCount() >= n);
    control.projects = true;
    const connector = await open();
    await processed(2);
    assert.match(messages.join(" "), /Project rules are missing/);
    const project = randomUUID();
    const input = Object.assign(new PassThrough(), { isTTY: true });
    input.end("yes\n");
    const stderr = Object.assign(new PassThrough(), { isTTY: true });
    await runHerdrCommand(
      ["map", "add", "--state", directory, "--tab", where, "--project", project],
      () => {},
      { input, stderr, stdout: stderr },
    );
    assert.equal(control.checks, 1);
    change(alice());
    await processed(3);
    assert.equal(baselines().length, 1);
    const worker = {
      ...bob,
      labels: { where },
      foreground: { ...bob.foreground, cwd: "/" + PLANTED + "/running" },
    };
    control.hold = "baseline";
    change(alice(), worker);
    await until(() => !!control.held);
    const second = baselines()[1]!.observations;
    assert.equal(second.find((r) => r.agentType === "codex")!.projectId, project);
    assert.equal(second.find((r) => r.agentType === "claude")!.projectId, undefined);
    assert.doesNotMatch(readFileSync(join(directory, "queue.json"), "utf8"), /PLANTED|projectId/);
    const saved = bodies.at(-1);
    await connector.close();
    saveMap(directory, mapped(where, randomUUID()), mapped(PLANTED + "_rule", randomUUID()));
    control.hold = "";
    clock.advance(3000);
    await open();
    await until(() => baselines().length === 4 && requests.at(-1)?.kind === "heartbeat");
    assert.equal(bodies.filter((body) => body === saved).length, 2);
    assert.deepEqual(
      baselines()[3]!.observations.map((r) => r.agentSessionId),
      second.map((r) => r.agentSessionId),
    );
    assert.ok(baselines()[3]!.observations.every((r) => !("projectId" in r)));
    change(alice("blocked"), worker);
    await until(() => requests.at(-1)?.kind === "observations");
    assert.doesNotMatch(bodies.at(-1)!, /projectId/);
    assert.doesNotMatch(JSON.stringify(messages), /PLANTED/);
  },
);

test(
  "shared folders do not merge tabs and conflicting nested folders give no proposal",
  { skip },
  async (t) => {
    const { open, control, directory, core, baselines } = await setup(t);
    control.projects = true;
    const a = randomUUID(),
      b = randomUUID();
    const folder = "/" + PLANTED;
    saveMap(
      directory,
      mapped(where, a),
      mapped(where + "2", b),
      { kind: "folder", value: folder + "/root", projectId: a },
      { kind: "folder", value: folder + "/root/nested", projectId: b },
    );
    core.terminals = [
      { ...alice(), labels: { where }, foreground: { ...alice().foreground, cwd: folder } },
      { ...bob, labels: { where: where + "2" }, foreground: { ...bob.foreground, cwd: folder } },
      {
        ...bob,
        address: "t3",
        labels: null,
        foreground: { ...bob.foreground, cwd: folder + "/root/nested" },
      },
      { ...alice(), address: "t4", labels: { where: {} }, cwd: folder + "/root/sub" },
    ];
    await open();
    await until(() => baselines().length === 1);
    const rows = baselines()[0]!.observations;
    assert.deepEqual(
      rows.filter((r) => r.agentType === "claude").map((r) => r.projectId),
      [a, a],
    );
    assert.deepEqual(
      rows
        .filter((r) => r.agentType === "codex")
        .map((r) => r.projectId)
        .sort(),
      [b, undefined],
    );
  },
);

for (const mode of ["missing", "damaged", "unsafe", "unreadable"]) {
  test(mode + " rule file gives one private notice and readings continue", { skip }, async (t) => {
    const { open, control, directory, change, messages, baselines, core } = await setup(t);
    const file = join(directory, "project-map.json");
    control.projects = true;
    if (mode !== "missing") saveMap(directory, mapped(where, randomUUID()));
    if (mode === "damaged") saveMap(directory, mapped(where, randomUUID()), mapped("bad", PLANTED));
    if (mode === "unsafe") chmodSync(file, 0o644);
    if (mode === "unreadable") chmodSync(file, 0);
    await open();
    await until(() => core.count("terminal.list") >= 2);
    change(alice(), bob);
    await until(() => baselines().length === 2);
    assert.ok(baselines().every((b) => b.observations.every((r) => !("projectId" in r))));
    assert.equal(messages.filter((line) => line.includes("Project rules")).length, 1);
    assert.doesNotMatch(JSON.stringify(messages), /PLANTED|devws-core-/);
  });
}

for (const mode of ["no durable sessions", "no project field", "legacy login"]) {
  test("no project proposal with " + mode, { skip }, async (t) => {
    const { directory, open, control, baselines } = await setup(
      t,
      "herdr-core",
      mode !== "legacy login",
    );
    control.old = mode === "no durable sessions";
    control.projects = mode !== "no project field";
    saveMap(directory, mapped(where, randomUUID()));
    await open();
    await until(() => baselines().length === 1);
    assert.equal(!!baselines()[0]!.durableSessions, mode === "no project field");
    assert.equal(baselines()[0]!.observations[0]!.projectId, undefined);
  });
}

test(
  "a replacement of 256 mapped runs drops every proposal before staging the oversized baseline",
  { skip },
  async (t) => {
    const { open, control, directory, core, change, baselines, bodies } = await setup(t);
    control.projects = true;
    const project = randomUUID();
    saveMap(directory, mapped(where, project));
    // Replace all occupants in place. Each replacement reports an exit in the same plan.
    const rows = Array.from({ length: 256 }, (_, i) => address(i + 1));
    core.terminals = rows.map((address) => ({ ...alice(), address }));
    await open();
    await until(() => core.count("terminal.list") >= 2);
    assert.equal(baselines()[0]!.observations.length, 256);
    assert.ok(baselines()[0]!.observations.every((r) => r.projectId === project));
    change(
      ...rows.map((address) => ({ ...bob, address, status: { state: "working", app: "codex" } })),
    );
    await until(() => baselines().length === 2);
    const second = baselines()[1]!;
    assert.equal(second.endedSessionIds?.length, 256);
    assert.equal(second.observations.length, 256);
    assert.ok(second.observations.every((r) => !("projectId" in r)));
    assert.ok(Buffer.byteLength(bodies[2]!) <= 96 * 1024);
  },
);

for (const withdrawn of [true, false]) {
  test(
    "Herdr 0.9.5 preserves a failed resolve with " +
      (withdrawn ? "withdrawn" : "unreadable") +
      " approval",
    { skip },
    async (t) => {
      const { open, control, messages } = await setup(t, "herdr");
      const fake = await fakeHerdr(t);
      control.hold = "baseline";
      const connector = await open(fake.endpoint);
      const subscribe = { type: "subscription_started" };
      for (const [i, value] of [
        fixture.ping.result,
        subscribe,
        fixture.inventory.result,
        subscribe,
        fixture.inventory.result,
      ].entries()) {
        await until(() => fake.calls.length > i);
        reply(fake.calls[i]!, value, value === subscribe);
      }
      await until(() => !!control.held);
      t.mock.method(HerdrLocalState.prototype, "writeSessions", function (this: HerdrLocalState) {
        if (withdrawn) this.stop();
        else
          t.mock.method(this, "permits", () => {
            throw new Error(PLANTED);
          });
        throw new Error(PLANTED);
      });
      control.held!.writeHead(204).end();
      await assert.rejects(connector.finished(), (error: Error) => {
        assert.doesNotMatch(error.message + messages.join(""), /PLANTED/);
        return withdrawn
          ? error instanceof LostApprovalError && error.cause instanceof SessionWriteError
          : error instanceof SessionWriteError;
      });
    },
  );
}

test(
  "run keeps private terminal and rule text out of output, errors, queue and journal",
  { skip },
  async (t) => {
    const { directory, core, control, credential, origin, deviceId, baselines, messages } =
      await setup(t);
    fakeLogin(t, credential);
    control.projects = true;
    const project = randomUUID();
    saveMap(directory, mapped(where, project), mapped(PLANTED + "_rule", randomUUID()));
    core.terminals = [
      { ...alice(), foreground: { ...alice().foreground, cwd: "/" + PLANTED + "/running" } },
    ];
    const run = runHerdrCommand(
      [
        "run",
        "--provider",
        "herdr-core",
        "--server",
        origin,
        "--device",
        deviceId,
        "--state",
        directory,
        "--endpoint",
        core.endpoint,
      ],
      (s) => messages.push(s),
    );
    try {
      await until(() => baselines().length === 1);
      assert.equal(baselines()[0]!.observations[0]!.projectId, project);
      for (const name of ["queue.json", "sessions.json"])
        assert.doesNotMatch(readFileSync(join(directory, name), "utf8"), /PLANTED/);
      core.terminals = [{ ...alice(), status: { state: PLANTED } }];
      core.event("status");
      await assert.rejects(run, (error: Error) => {
        assert.match(error.message, /unknown state/);
        assert.doesNotMatch(error.stack + messages.join(""), /PLANTED/);
        return true;
      });
    } finally {
      if (core.connections()) process.emit("SIGINT");
      await run.catch(() => {});
    }
  },
);

for (const statusCode of [204, 400]) {
  test(
    "a rejected saved proposal gets one fresh durable baseline before HTTP " + statusCode,
    { skip },
    async (t) => {
      const { directory, control, open, baselines, bodies, clock, core, requests, status } =
        await setup(t);
      control.projects = true;
      const project = randomUUID();
      saveMap(directory, mapped(where, project));
      control.hold = "baseline";
      const first = await open();
      await until(() => !!control.held);
      assert.equal(baselines()[0]!.observations[0]!.projectId, project);
      await first.close();
      const previous = control.held;
      control.projects = false;
      clock.advance(180000);
      core.terminals = [alice(), bob];
      await open();
      await until(() => control.held !== previous);
      assert.equal(bodies[1], bodies[0]);
      control.hold = "";
      control.status = statusCode;
      control.held!.writeHead(400).end();
      await until(() => requests.at(-1)?.kind === "heartbeat");
      const fresh = baselines()[2]!;
      assert.equal(fresh.durableSessions, true);
      assert.notEqual(fresh.submissionId, baselines()[0]!.submissionId);
      assert.equal(fresh.observations.length, 2);
      assert.ok(fresh.observations.every((r) => r.slotId && !("projectId" in r)));
      assert.equal(baselines().length, statusCode === 204 ? 3 : 4);
      if (statusCode === 400) assert.equal(baselines()[3]!.durableSessions, undefined);
      assert.match(await status(), statusCode === 204 ? /Durable mode/ : /Legacy mode/);
    },
  );
}

for (const statusCode of [204, 400]) {
  test(
    "a saved replacement preserves the end after the terminal closes and the retry gets HTTP " +
      statusCode,
    { skip },
    async (t) => {
      const { directory, control, open, baselines, change, clock, core, requests } = await setup(t);
      const journal = () => JSON.parse(readFileSync(join(directory, "sessions.json"), "utf8")).data;
      control.projects = true;
      const first = await open();
      await until(() => requests.length === 2 && !journal().pending);
      const original = baselines()[0]!.observations[0]!;
      const project = randomUUID();
      saveMap(directory, mapped(where, project));
      control.hold = "baseline";
      change({
        ...agent("t1", "working", "codex", process.ppid),
        foreground: { ...bob.foreground, pid: process.ppid },
      });
      await until(() => !!control.held);
      const saved = baselines()[1]!;
      assert.equal(saved.observations[0]!.projectId, project);
      assert.deepEqual(saved.endedSessionIds, [original.agentSessionId]);
      await first.close();

      core.terminals = [bob];
      control.projects = false;
      clock.advance(180000);
      const previous = control.held;
      const second = await open();
      await until(() => control.held !== previous);
      assert.deepEqual(baselines()[2], saved);
      control.hold = "";
      control.status = statusCode;
      control.held!.writeHead(400).end();
      await until(() => requests.at(-1)?.kind === "heartbeat");
      const fresh = baselines()[3]!;
      assert.equal(fresh.durableSessions, true);
      if (statusCode === 400) {
        assert.equal(baselines()[4]!.durableSessions, undefined);
        await second.close();
        clock.advance(3000);
        control.status = 204;
        await open();
        await until(() => baselines().length === 6 && requests.at(-1)?.kind === "heartbeat");
        assert.deepEqual(baselines()[5]!.endedSessionIds, [original.agentSessionId]);
      }
      assert.deepEqual(fresh.endedSessionIds, [original.agentSessionId]);
      assert.deepEqual(journal().finished, []);
      assert.deepEqual(
        journal().open.map((run: { agentSessionId: string }) => run.agentSessionId),
        [baselines().at(-1)!.observations[0]!.agentSessionId],
      );
    },
  );
}

test("legacy fallback stops reading project rules", { skip }, async (t) => {
  const { directory, control, open, change, baselines, requests, messages } = await setup(t);
  control.projects = true;
  control.status = 400;
  saveMap(directory, mapped(where, randomUUID()));
  await open();
  await until(() => requests.at(-1)?.kind === "heartbeat");
  assert.ok(baselines()[0]!.observations[0]!.projectId);
  assert.equal(baselines()[1]!.durableSessions, undefined);
  saveMap(directory, PLANTED);
  change(alice(), bob);
  await until(() => baselines().length === 3);
  assert.ok(!messages.some((line) => line.includes("Project rules")));
});
