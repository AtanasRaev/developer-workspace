import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fakeHerdr, reply, until } from "./fixtures/herdr-server.ts";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };
import { HerdrConnector } from "./herdr-connector.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";

const skip = process.platform === "win32" || process.geteuid?.() === 0;
const [approved, excluded] = fixture.inventory.result.agents;
assert.ok(approved && excluded);
const ack = { type: "subscription_started" };
type Fake = Awaited<ReturnType<typeof fakeHerdr>>;
type Call = Fake["calls"][number];
const id = "connector:1";
const lifecycleRequest = {
  id,
  method: "events.subscribe",
  params: {
    subscriptions: [
      { type: "pane.agent_detected" },
      { type: "pane.moved" },
      { type: "pane.exited" },
      { type: "pane.closed" },
    ],
  },
};

function manualClock() {
  let time = Date.parse("2026-03-01T10:00:00Z");
  const waiting = new Map<() => void, number>();
  return {
    waits: () => [...waiting.values()],
    now: () => time,
    advance: (ms: number) => {
      time += ms;
      for (const [done, delay] of waiting) {
        if (ms >= delay) done();
        else waiting.set(done, delay - ms);
      }
    },
    wait: (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const done = () => {
          signal.removeEventListener("abort", done);
          waiting.delete(done);
          resolve();
        };
        if (signal.aborted) done();
        else {
          waiting.set(done, ms);
          signal.addEventListener("abort", done, { once: true });
        }
      }),
  };
}

async function setup(
  t: TestContext,
  scope: "session" | readonly string[] = [approved!.workspace_id],
) {
  const fake = await fakeHerdr(t);
  const stateDir = join(dirname(fake.endpoint), "state");
  const clock = manualClock();
  const open = () => {
    const connector = new HerdrConnector(stateDir, { clock });
    t.after(() => connector.close());
    return connector;
  };
  return {
    fake,
    stateDir,
    clock,
    open,
    connector: open(),
    selection: { endpoint: fake.endpoint, scope },
  };
}

async function call(fake: Fake, index: number, method: string) {
  await until(() => fake.calls.length > index);
  const next = fake.calls[index]!;
  assert.equal(next.request.method, method);
  return next;
}

async function handshake(fake: Fake, start = 0) {
  reply(await call(fake, start, "ping"), fixture.ping.result);
  return call(fake, start + 1, "events.subscribe");
}

function inventory(request: Call, rows: unknown[]) {
  reply(request, { type: "agent_list", agents: rows });
}

async function subscribeStatus(fake: Fake, start: number, rows = [approved!, excluded!]) {
  inventory(await call(fake, start, "agent.list"), rows);
  return call(fake, start + 1, "events.subscribe");
}

async function baseline(fake: Fake, start = 0, rows = [approved!, excluded!]) {
  const lifecycle = await handshake(fake, start);
  reply(lifecycle, ack, true);
  const status = await subscribeStatus(fake, start + 2, rows);
  reply(status, ack, true);
  inventory(await call(fake, start + 4, "agent.list"), rows);
  return { lifecycle, status };
}

function event(call: Call, event: string, data: object) {
  call.socket.write(JSON.stringify({ event, data }) + "\n");
}

function occupant(
  call: Call,
  row: { pane_id: string; workspace_id: string },
  type = "pane_agent_detected",
) {
  event(call, type, {
    type,
    pane_id: row.pane_id,
    workspace_id: row.workspace_id,
    title: "SENSITIVE_title",
  });
}

function update(call: Call, row = approved!) {
  event(call, "pane.agent_status_changed", {
    pane_id: row.pane_id,
    workspace_id: row.workspace_id,
    agent_status: "done",
  });
}

function streamError(call: Call, code: string) {
  call.socket.end(
    JSON.stringify({ id: call.request.id, error: { code, message: "SENSITIVE_provider_error" } }) +
      "\n",
  );
}

test(
  "collection starts off and uses only acknowledged in-scope subscriptions and fresh inventories",
  { skip },
  async (t) => {
    const { connector, fake, clock, selection, stateDir } = await setup(t);
    await connector.start();
    assert.equal(connector.health, "off");
    assert.equal(fake.calls.length, 0);
    connector.approve(selection);
    await connector.start();
    const lifecycle = await handshake(fake);
    assert.deepEqual(lifecycle.request, lifecycleRequest);
    assert.deepEqual(
      fake.calls.map(({ request }) => request),
      [{ id, method: "ping", params: {} }, lifecycleRequest],
    );
    assert.deepEqual(connector.pending(), []);

    reply(lifecycle, ack, true);
    const status = await subscribeStatus(fake, 2);
    assert.deepEqual(status.request, {
      id,
      method: "events.subscribe",
      params: { subscriptions: [{ type: "pane.agent_status_changed", pane_id: approved.pane_id }] },
    });
    assert.equal(fake.calls.length, 4);
    reply(status, ack, true);
    inventory(await call(fake, 4, "agent.list"), [approved, excluded]);
    await until(() => connector.health === "current");

    const [first] = connector.pending();
    assert.ok(first && !("kind" in first));
    assert.equal(first.status, "working");
    update(status);
    const read = await call(fake, 5, "agent.list");
    update(status);
    assert.equal(fake.calls.length, 6);
    assert.deepEqual(connector.pending(), [first]);
    const changed = { ...approved, agent_status: "blocked" };
    inventory(read, [changed, excluded]);
    inventory(await call(fake, 6, "agent.list"), [changed, excluded]);
    await until(() => clock.waits().includes(30_000));
    const [unchanged, second] = connector.pending();
    assert.deepEqual(unchanged, first);
    assert.ok(second && !("kind" in second));
    assert.equal(second.status, "blocked");
    assert.equal(second.agentSessionId, first.agentSessionId);
    assert.equal(second.order, 2);
    assert.equal(new Set(fake.calls.map((entry) => entry.socket)).size, 7);
    for (const { request } of fake.calls.filter((entry) => entry.request.method === "agent.list")) {
      assert.deepEqual(request, { id, method: "agent.list", params: {} });
    }
    for (const file of ["consent.json", "queue.json"]) {
      assert.equal((await stat(join(stateDir, file))).mode & 0o777, 0o600);
    }
    const bytes = await readFile(join(stateDir, "queue.json"), "utf8");
    assert.doesNotMatch(bytes, /SENSITIVE_|51632|91743|81724|workspace_id|pane_id|revision/);
    assert.deepEqual(JSON.parse(bytes).records, connector.pending());
  },
);

for (const moved of [false, true]) {
  test(
    `an in-flight ${moved ? "move out of scope" : "occupant replacement with reused pane ID"} discards the inventory`,
    { skip },
    async (t) => {
      const { connector, fake, clock, selection } = await setup(t);
      connector.approve(selection);
      await connector.start();
      const { lifecycle, status } = await baseline(fake);
      await until(() => connector.health === "current");
      const [before] = connector.pending();
      assert.ok(before && !("kind" in before));

      update(status);
      const invalid = await call(fake, 5, "agent.list");
      if (moved) {
        event(lifecycle, "pane_moved", {
          type: "pane_moved",
          previous_workspace_id: approved.workspace_id,
          previous_pane_id: approved.pane_id,
          pane: { ...approved, workspace_id: excluded.workspace_id },
        });
      } else {
        occupant(lifecycle, approved);
      }
      await until(() => connector.health === "stale");
      assert.equal(fake.calls.length, 6);
      inventory(invalid, [{ ...approved, agent_status: "done" }]);
      if (moved) {
        inventory(await call(fake, 6, "agent.list"), [excluded]);
      } else {
        const renewed = await subscribeStatus(fake, 6);
        reply(renewed, ack, true);
        inventory(await call(fake, 8, "agent.list"), [approved, excluded]);
      }
      await until(() => clock.waits().includes(30_000));
      const records = connector.pending();
      if (moved) assert.deepEqual(records, [before]);
      else {
        const after = records[1];
        assert.equal(records.length, 2);
        assert.ok(after && !("kind" in after));
        assert.notEqual(after.agentSessionId, before.agentSessionId);
        assert.equal(after.status, "working");
      }
    },
  );
}

test(
  "the separate inventory connection checks permissions before sending any request",
  { skip },
  async (t) => {
    const { connector, fake, selection } = await setup(t);
    connector.approve(selection);
    await connector.start();
    const lifecycle = await handshake(fake);
    await chmod(fake.endpoint, 0o666);
    reply(lifecycle, ack, true);
    await until(() => connector.health === "confirmation-required");
    assert.deepEqual(
      fake.calls.map(({ request }) => request.method),
      ["ping", "events.subscribe"],
    );
    assert.deepEqual(
      connector.pending().map((record) => "kind" in record && record.kind),
      ["gap"],
    );
  },
);

test(
  "lifecycle disconnect pauses selected scope across restart and same-path server replacement",
  { skip },
  async (t) => {
    const { connector, fake, selection, open } = await setup(t);
    connector.approve(selection);
    await connector.start();
    await baseline(fake);
    await until(() => connector.health === "current");
    const [first] = connector.pending();
    assert.ok(first && !("kind" in first));
    await fake.close();
    await until(() => connector.health === "confirmation-required");
    const history = connector.pending();
    assert.equal(history.length, 2);

    const replacement = await fakeHerdr(t, fake.endpoint);
    await connector.close();
    const restarted = open();
    await restarted.start();
    assert.equal(restarted.health, "confirmation-required");
    assert.deepEqual(restarted.pending(), history);
    assert.deepEqual(replacement.calls, []);

    restarted.approve(selection);
    await restarted.start();
    await baseline(replacement);
    await until(() => restarted.health === "current");
    const records = restarted.pending();
    assert.deepEqual(records.slice(0, 2), history);
    const fresh = records[2];
    assert.ok(fresh && !("kind" in fresh));
    assert.notEqual(fresh.agentSessionId, first.agentSessionId);
    assert.equal(fresh.order, 3);
  },
);

test(
  "a whole-session overrun discards the read and starts a fresh segment after backoff",
  { skip },
  async (t) => {
    const { connector, fake, selection, clock, open } = await setup(t, "session");
    connector.approve(selection);
    await connector.start();
    const { lifecycle, status } = await baseline(fake);
    await until(() => connector.health === "current");
    const first = connector.pending();
    update(status);
    const invalid = await call(fake, 5, "agent.list");
    streamError(lifecycle, "events_lost");
    await until(() => clock.waits().includes(250));
    assert.equal(connector.health, "stale");
    inventory(invalid, [{ ...approved, agent_status: "done" }]);
    assert.equal(fake.calls.length, 6);
    assert.deepEqual(connector.pending().slice(0, 2), first);

    clock.advance(250);
    await baseline(fake, 6);
    await until(() => connector.health === "current");
    const history = connector.pending();
    assert.deepEqual(
      history.map((record) => ("kind" in record ? record.kind : record.status)),
      ["working", "blocked", "gap", "working", "blocked"],
    );
    assert.notEqual(
      "agentSessionId" in history[0]! && history[0].agentSessionId,
      "agentSessionId" in history[3]! && history[3].agentSessionId,
    );

    await connector.close();
    const restarted = open();
    await restarted.start();
    await baseline(fake, 11);
    await until(() => restarted.health === "current");
    const after = restarted.pending();
    assert.deepEqual(after.slice(0, 5), history);
    assert.deepEqual(
      after.map((record) => record.order),
      [1, 2, 3, 4, 5, 6, 7, 8],
    );
  },
);

test(
  "status subscription rejection records a generic gap and reconciles with the live lifecycle stream",
  { skip },
  async (t) => {
    const { connector, fake, selection, clock, stateDir } = await setup(t);
    const logs: unknown[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
    t.mock.method(console, "warn", (...args: unknown[]) => logs.push(args));
    t.mock.method(console, "log", (...args: unknown[]) => logs.push(args));
    connector.approve(selection);
    await connector.start();
    const lifecycle = await handshake(fake);
    reply(lifecycle, ack, true);
    const status = await subscribeStatus(fake, 2);
    streamError(status, "pane_not_found");
    await until(() => clock.waits().includes(250));
    assert.equal(connector.health, "stale");
    const before = connector.pending();
    assert.deepEqual(
      before.map((record) => "kind" in record && record.kind),
      ["gap"],
    );
    clock.advance(250);
    const retry = await subscribeStatus(fake, 4);
    reply(retry, ack, true);
    inventory(await call(fake, 6, "agent.list"), [approved, excluded]);
    await until(() => connector.health === "current");
    assert.deepEqual(connector.pending().slice(0, 1), before);
    assert.doesNotMatch(await readFile(join(stateDir, "queue.json"), "utf8"), /SENSITIVE_/);
    assert.deepEqual(logs, []);
  },
);

test(
  "excluded activity at equal stream health leaves the observations and order equal",
  { skip },
  async (t) => {
    let serial = 0;
    t.mock.method(
      crypto,
      "randomUUID",
      () => `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`,
    );
    const second = {
      ...approved,
      pane_id: "SENSITIVE_second",
      agent: "claude",
      agent_status: "idle",
    };
    async function collect(noise: boolean) {
      serial = 0;
      const { connector, fake, selection, clock } = await setup(t);
      connector.approve(selection);
      await connector.start();
      const { lifecycle, status } = await baseline(
        fake,
        0,
        noise ? [excluded!, second, approved!] : [approved!, second],
      );
      await until(() => connector.health === "current");
      if (noise) {
        occupant(lifecycle, excluded!, "pane_exited");
        occupant(lifecycle, { ...excluded!, pane_id: "SENSITIVE_new" });
      }
      update(status);
      const rows = [{ ...approved!, agent_status: "blocked" }, second];
      inventory(await call(fake, 5, "agent.list"), noise ? [excluded!, ...rows.reverse()] : rows);
      await until(() => clock.waits().includes(30_000));
      assert.equal(fake.calls.length, 6);
      const records = connector.pending();
      await connector.close();
      return records;
    }
    assert.deepEqual(await collect(true), await collect(false));
  },
);

for (const inFlight of [false, true]) {
  test(
    `local stop cancels ${inFlight ? "an in-flight inventory" : "offline retries"} and stays off after restart`,
    { skip },
    async (t) => {
      const { connector, fake, selection, clock, open, stateDir } = await setup(t, "session");
      connector.approve(selection);
      await connector.start();
      const { status } = await baseline(fake);
      await until(() => connector.health === "current");
      let held: Call | undefined;
      if (inFlight) {
        update(status);
        held = await call(fake, 5, "agent.list");
      } else {
        await fake.close();
        await until(() => clock.waits().includes(250));
      }
      const before = fake.calls.length;
      connector.stop();
      if (held) inventory(held, [approved, excluded]);
      clock.advance(30_000);
      await connector.close();
      const restarted = open();
      await restarted.start();
      assert.equal(restarted.health, "off");
      assert.deepEqual(restarted.pending(), []);
      assert.deepEqual(clock.waits(), []);
      assert.equal(fake.calls.length, before);
      assert.equal(await readFile(join(stateDir, "consent.json"), "utf8"), '{"stopped":true}');
      await assert.rejects(stat(join(stateDir, "queue.json")), { code: "ENOENT" });
    },
  );
}

test(
  "a changed scope invalidates the queue and corrupt consent fails closed",
  { skip },
  async (t) => {
    const { connector, fake, selection, stateDir, open } = await setup(t);
    connector.approve(selection);
    await connector.start();
    await baseline(fake);
    await until(() => connector.health === "current");
    assert.equal(connector.pending().length, 1);
    connector.approve({ ...selection, scope: [excluded.workspace_id] });
    assert.deepEqual(connector.pending(), []);
    await connector.close();
    await writeFile(join(stateDir, "consent.json"), '{"scope":"SENSITIVE_invalid"}');
    const restarted = open();
    const errors: string[] = [];
    await assert.rejects(restarted.start(), (error: Error) => {
      errors.push(String(error.stack));
      return error.message === "HERDR_LOCAL_STATE_UNAVAILABLE" && error.cause === undefined;
    });
    assert.throws(() => restarted.pending(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
    assert.doesNotMatch(errors.join(""), /SENSITIVE_/);
    assert.equal(fake.calls.length, 5);
    restarted.stop();
    assert.deepEqual(restarted.pending(), []);
  },
);

for (const limit of ["count", "bytes", "ageMs"] as const) {
  test(
    `the queue bounds ${limit}, keeps IDs and ordering across restart, and marks loss generically`,
    { skip },
    async (t) => {
      const { selection, clock, stateDir, connector } = await setup(t);
      await connector.close();
      const limits = {
        count: 10,
        bytes: 4096,
        ageMs: 2000,
        [limit]: { count: 2, bytes: 500, ageMs: 10 }[limit],
      };
      const storage = new HerdrLocalState(stateDir, clock.now, limits);
      const approval = storage.approve(selection);
      const row = {
        provider: "herdr",
        agentSessionId: crypto.randomUUID(),
        agentType: "codex",
        status: "idle",
      } as const;
      storage.queue(approval, [row]);
      clock.advance(limit === "ageMs" ? 11 : 1);
      const records = storage.queue(approval, limit === "ageMs" ? [row] : [row, row, row]);
      assert.ok("kind" in records[0]!);
      assert.ok("provider" in records.at(-1)!);
      assert.ok(records.length <= limits.count);
      assert.ok((await stat(join(stateDir, "queue.json"))).size <= limits.bytes);
      const reopened = new HerdrLocalState(stateDir, clock.now, limits);
      assert.deepEqual(reopened.queue(approval), records);
      assert.doesNotMatch(await readFile(join(stateDir, "queue.json"), "utf8"), /SENSITIVE_/);
      assert.deepEqual(Object.keys(records[0]!).sort(), [
        "kind",
        "observationId",
        "observedAt",
        "order",
      ]);
    },
  );
}

test("unsafe state file permissions block reads and queued output", { skip }, async (t) => {
  const { connector, fake, selection, stateDir } = await setup(t);
  connector.approve(selection);
  await chmod(join(stateDir, "consent.json"), 0o644);
  await assert.rejects(connector.start(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
  assert.equal(fake.calls.length, 0);
  assert.throws(() => connector.pending(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
});

test(
  "there is one active connector per state directory and one active read loop per endpoint",
  { skip },
  async (t) => {
    const { connector, fake, selection, stateDir } = await setup(t);
    assert.throws(() => new HerdrConnector(stateDir), { message: "HERDR_CONNECTOR_ACTIVE" });
    const dir = join(dirname(fake.endpoint), "another");
    await mkdir(dir, { mode: 0o700 });
    const second = new HerdrConnector(dir);
    t.after(() => second.close());
    connector.approve(selection);
    await connector.start();
    second.approve(selection);
    await assert.rejects(second.start(), { message: "HERDR_CONNECTOR_ACTIVE" });
    await call(fake, 0, "ping");
    assert.equal(fake.calls.length, 1);
  },
);

test(
  "a replacement endpoint cannot receive an inventory while the old lifecycle socket is still open",
  { skip },
  async (t) => {
    const { connector, fake, selection } = await setup(t);
    connector.approve(selection);
    await connector.start();
    const lifecycle = await handshake(fake);
    await rename(fake.endpoint, join(dirname(fake.endpoint), "old.sock"));
    const replacement = await fakeHerdr(t, fake.endpoint);
    reply(lifecycle, ack, true);
    await until(() => connector.health === "confirmation-required");
    assert.deepEqual(replacement.calls, []);
    assert.equal(connector.pending().length, 1);
  },
);

test(
  "a corrupt queue cannot emit provider text or accept new observations",
  { skip },
  async (t) => {
    const { connector, fake, selection, stateDir } = await setup(t);
    connector.approve(selection);
    await connector.start();
    const { status } = await baseline(fake);
    await until(() => connector.health === "current");
    const path = join(stateDir, "queue.json");
    const raw = JSON.parse(await readFile(path, "utf8"));
    raw.records[0].title = "SENSITIVE_injected";
    await writeFile(path, JSON.stringify(raw));
    update(status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }]);
    await until(() => connector.health === "error");
    assert.throws(() => connector.pending(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
    connector.stop();
    await assert.rejects(stat(path), { code: "ENOENT" });
  },
);
