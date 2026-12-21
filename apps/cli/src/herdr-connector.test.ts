import assert from "node:assert/strict";
import childProcess, { fork, type SpawnOptions } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import type { ServerResponse } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { test, type TestContext } from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { postAcknowledgment } from "./api.ts";
import { CliError } from "./error.ts";
import { manualClock } from "./fixtures/herdr-manual-clock.ts";
import { fakeHerdr, reply, until } from "./fixtures/herdr-server.ts";
import { syntheticHttps } from "./fixtures/herdr-https.ts";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };
import { runHerdrCommand } from "./herdr-command.ts";
import { HerdrConnector } from "./herdr-connector.ts";
import { HerdrDelivery } from "./herdr-delivery.ts";
import { lockHerdrEndpoint } from "./herdr-endpoint-lock.ts";
import { parseLocalObservation, readHerdrHooks } from "./herdr-hooks.ts";
import { HerdrLocalState, type HerdrRecord } from "./herdr-local-state.ts";

const skip = process.platform !== "linux" || process.geteuid?.() === 0;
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
  { skip, timeout: 30_000 },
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
    { skip, timeout: 30_000 },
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
      const movedPane = {
        ...approved,
        workspace_id: excluded.workspace_id,
        pane_id: "moved-pane",
        tab_id: "moved-tab",
      };
      if (moved) {
        event(lifecycle, "pane_moved", {
          type: "pane_moved",
          previous_workspace_id: approved.workspace_id,
          previous_pane_id: approved.pane_id,
          previous_tab_id: approved.tab_id,
          pane: movedPane,
        });
      } else {
        occupant(lifecycle, approved);
      }
      await until(() => connector.health === "stale");
      assert.equal(fake.calls.length, 6);
      inventory(invalid, [{ ...approved, agent_status: "done" }]);
      if (moved) {
        inventory(await call(fake, 6, "agent.list"), [movedPane, excluded]);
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
  { skip, timeout: 30_000 },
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

for (const approveFirst of [true, false]) {
  test(
    `restart records one gap when ${approveFirst ? "approve" : "start"} comes first`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { connector, fake, selection, open } = await setup(t);
      connector.approve(selection);
      await connector.start();
      await baseline(fake);
      await until(() => connector.health === "current");
      const history = connector.pending();
      assert.equal(history.length, 1);
      await connector.close();

      const restarted = open();
      if (!approveFirst) {
        await restarted.start();
        assert.equal(restarted.health, "confirmation-required");
      }
      restarted.approve(selection);
      await restarted.start();
      await baseline(fake, 5);
      await until(() => restarted.health === "current");
      const [first, gap, fresh] = restarted.pending();
      assert.deepEqual(first, history[0]);
      assert.ok(gap && "kind" in gap && gap.kind === "gap" && gap.order === 2);
      assert.ok(fresh && "agentSessionId" in fresh && fresh.order === 3);
      assert.notEqual(fresh.agentSessionId, "agentSessionId" in first! && first.agentSessionId);
      assert.equal(restarted.pending().length, 3);
    },
  );
}

test(
  "provider errors during the handshake retry with the confirmed scope",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, selection, clock } = await setup(t);
    connector.approve(selection);
    await connector.start();
    streamError(await call(fake, 0, "ping"), "SENSITIVE_provider_code");
    await until(() => clock.waits().includes(250));
    assert.equal(connector.health, "stale");
    const [gap] = connector.pending();
    assert.ok(gap && "kind" in gap && gap.kind === "gap" && gap.order === 1);
    clock.advance(250);

    streamError(await handshake(fake, 1), "SENSITIVE_provider_code");
    await until(() => clock.waits().includes(500));
    assert.deepEqual(connector.pending(), [gap]);
    clock.advance(500);
    await baseline(fake, 3);
    await until(() => connector.health === "current");
    const records = connector.pending();
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], gap);
    assert.ok(records[1] && "agentSessionId" in records[1] && records[1].order === 2);
  },
);

for (const malformed of [false, true]) {
  test(
    malformed
      ? "a malformed inventory success stops collection"
      : "provider inventory errors use bounded read retries",
    { skip, timeout: 30_000 },
    async (t) => {
      const { connector, fake, selection, clock, stateDir } = await setup(t);
      const logs: unknown[] = [];
      for (const method of ["log", "warn", "error"] as const) {
        t.mock.method(console, method, (...args: unknown[]) => logs.push(args));
      }
      connector.approve(selection);
      await connector.start();
      const { status } = await baseline(fake);
      await until(() => connector.health === "current");
      const history = connector.pending();
      update(status);
      const interrupted = await call(fake, 5, "agent.list");
      if (malformed) {
        reply(interrupted, { type: "agent_list", agents: "SENSITIVE_malformed" });
        await until(() => connector.health === "error");
        assert.deepEqual(clock.waits(), []);
        assert.equal(fake.calls.length, 6);
        assert.deepEqual(connector.pending(), history);
      } else {
        let failed = interrupted;
        const delays = [250, 500, 1000, 2000, 4000, 8000, 8000];
        for (const [index, delay] of delays.entries()) {
          streamError(failed, "SENSITIVE_provider_code");
          await until(() => clock.waits().includes(delay));
          assert.equal(connector.health, "stale");
          assert.equal(fake.calls.length, 6 + index);
          clock.advance(delay);
          failed = await call(fake, 6 + index, "agent.list");
        }
        inventory(failed, [approved, excluded]);
        reply(await call(fake, 13, "events.subscribe"), ack, true);
        inventory(await call(fake, 14, "agent.list"), [approved, excluded]);
        await until(() => connector.health === "current");
        const records = connector.pending();
        assert.deepEqual(records.slice(0, 1), history);
        assert.deepEqual(
          records.map((record) => ("kind" in record ? record.kind : record.status)),
          ["working", "gap", "working"],
        );
      }
      assert.doesNotMatch(await readFile(join(stateDir, "queue.json"), "utf8"), /SENSITIVE_/);
      assert.deepEqual(logs, []);
    },
  );
}

test(
  "lifecycle disconnect pauses selected scope across restart and same-path server replacement",
  { skip, timeout: 30_000 },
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
  { skip, timeout: 30_000 },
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
  { skip, timeout: 30_000 },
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
  { skip, timeout: 30_000 },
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
    { skip, timeout: 30_000 },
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
      assert.equal(
        await readFile(join(stateDir, "consent.json"), "utf8"),
        '{"stopped":true,"interrupted":true}',
      );
      await assert.rejects(stat(join(stateDir, "queue.json")), { code: "ENOENT" });
      if (inFlight) {
        restarted.approve(selection);
        await restarted.start();
        await baseline(fake, before);
        await until(() => restarted.health === "current");
        assert.deepEqual(
          restarted.pending().map((record) => ("kind" in record ? record.kind : record.status)),
          ["gap", "working", "blocked"],
        );
      }
    },
  );
}

test(
  "a changed scope invalidates the queue and corrupt consent fails closed",
  { skip, timeout: 30_000 },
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

test(
  "a restart and queue expiry produce one gap before the next baseline",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, selection, clock, open } = await setup(t);
    connector.approve(selection);
    await connector.start();
    await baseline(fake);
    await until(() => connector.health === "current");
    await connector.close();
    clock.advance(24 * 60 * 60 * 1000);

    const restarted = open();
    restarted.approve(selection);
    await restarted.start();
    await baseline(fake, 5);
    await until(() => restarted.health === "current");
    assert.deepEqual(
      restarted
        .pending()
        .map((record) => [record.order, "kind" in record ? record.kind : record.status]),
      [
        [2, "gap"],
        [3, "working"],
      ],
    );
  },
);

test(
  "unsafe state file permissions block reads and queued output",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, selection, stateDir } = await setup(t);
    connector.approve(selection);
    await chmod(join(stateDir, "consent.json"), 0o644);
    await assert.rejects(connector.start(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
    assert.equal(fake.calls.length, 0);
    assert.throws(() => connector.pending(), { message: "HERDR_LOCAL_STATE_UNAVAILABLE" });
  },
);

test(
  "there is one active connector per state directory and one active read loop per endpoint",
  { skip, timeout: 30_000 },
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

for (const crash of [false, true]) {
  test(
    `a second Node process can acquire the endpoint only after ${crash ? "a crash" : "close"}`,
    { skip, timeout: 30_000 },
    async (t) => {
      const fake = await fakeHerdr(t);
      const directory = dirname(fake.endpoint);
      const firstDir = join(directory, "first");
      const secondDir = join(directory, "second");
      function reader(state: string) {
        const process = fork(
          new URL("./fixtures/herdr-connector-process.ts", import.meta.url),
          [state, fake.endpoint],
          {
            execArgv: [],
            stdio: ["ignore", "ignore", "ignore", "ipc"],
          },
        );
        t.after(() => {
          if (process.exitCode === null && process.signalCode === null) process.kill();
        });
        return process;
      }
      async function sendAndExpect(
        process: ReturnType<typeof reader>,
        message: string,
        expected: object,
      ) {
        const response = once(process, "message", { signal: AbortSignal.timeout(2000) });
        process.send(message);
        const [status] = await response;
        assert.deepEqual(status, expected);
      }

      const first = reader(firstDir);
      const second = reader(secondDir);
      await sendAndExpect(first, "start", { health: "stale" });
      const { status } = await baseline(fake);
      const queue = join(firstDir, "queue.json");
      await until(() => fake.calls[4]!.socket.destroyed);
      // The status stream and the pending inventory hold the endpoint while the second starts.
      update(status);
      const held = await call(fake, 5, "agent.list");
      const history = JSON.parse(await readFile(queue, "utf8")).records;
      assert.equal(history.length, 2);
      await sendAndExpect(second, "start", { health: "error", error: "HERDR_CONNECTOR_ACTIVE" });
      assert.equal(fake.calls.length, 6);
      const disconnected = once(held.socket, "close", { signal: AbortSignal.timeout(2000) });
      if (crash) {
        const exit = once(first, "exit", { signal: AbortSignal.timeout(2000) });
        first.kill("SIGKILL");
        assert.deepEqual(await exit, [null, "SIGKILL"]);
      } else {
        await sendAndExpect(first, "close", { health: "off" });
      }
      await disconnected;
      await sendAndExpect(second, "start", { health: "stale" });
      await call(fake, 6, "ping");
      await sendAndExpect(second, "close", { health: "off" });

      if (crash) {
        const recovered = new HerdrConnector(firstDir);
        t.after(() => recovered.close());
        recovered.approve({ endpoint: fake.endpoint, scope: "session" });
        await recovered.start();
        await baseline(fake, 7);
        await until(() => recovered.health === "current");
        const records = recovered.pending();
        assert.deepEqual(records.slice(0, 2), history);
        assert.deepEqual(
          records.map((record) => [record.order, "kind" in record ? record.kind : record.status]),
          [
            [1, "working"],
            [2, "blocked"],
            [3, "gap"],
            [4, "working"],
            [5, "blocked"],
          ],
        );
      }
    },
  );
}

test(
  "the endpoint lock rejects symbolic links, hard links and group access",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, selection } = await setup(t);
    const directory = `/tmp/devws-herdr-locks-${process.geteuid!()}`;
    await mkdir(directory, { mode: 0o700, recursive: true });
    const lock = join(directory, createHash("sha256").update(fake.endpoint).digest("hex"));
    const target = join(dirname(fake.endpoint), "target");
    await writeFile(target, "untouched", { mode: 0o600 });
    t.after(() => unlink(lock).catch(() => undefined));
    connector.approve(selection);
    await symlink(target, lock);
    await assert.rejects(connector.start(), { message: "HERDR_ENDPOINT_LOCK_UNAVAILABLE" });
    await unlink(lock);
    await link(target, lock);
    await assert.rejects(connector.start(), { message: "HERDR_ENDPOINT_LOCK_UNAVAILABLE" });
    await unlink(lock);
    await writeFile(lock, "", { mode: 0o660 });
    await chmod(lock, 0o660);
    await assert.rejects(connector.start(), { message: "HERDR_ENDPOINT_LOCK_UNAVAILABLE" });
    assert.equal(await readFile(target, "utf8"), "untouched");
    assert.deepEqual(fake.calls, []);
  },
);

test(
  "a replacement endpoint cannot receive an inventory while the old lifecycle socket is still open",
  { skip, timeout: 30_000 },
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
  { skip, timeout: 30_000 },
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

type MockIntakeResponse = number | { minimum: string } | null;

function mockIntake(
  t: TestContext,
  status: () => MockIntakeResponse | Promise<MockIntakeResponse>,
) {
  const submissions: HerdrSubmissionInput[] = [];
  type Response = PassThrough & { statusCode: number; headers: Record<string, string> };
  t.mock.method(
    https,
    "request",
    (_url: URL, _options: unknown, receive: (res: Response) => void) => {
      let body = "";
      return new Writable({
        write(chunk, _encoding, done) {
          body += chunk.toString();
          done();
        },
        final(done) {
          submissions.push(HerdrSubmissionInput.parse(JSON.parse(body)));
          const complete = (result: MockIntakeResponse) => {
            if (result === null) {
              done(new Error("synthetic connection failure"));
              return;
            }
            const statusCode = typeof result === "number" ? result : 409;
            const headers: Record<string, string> =
              typeof result === "number" ? {} : { "herdr-minimum-baseline-at": result.minimum };
            const response = Object.assign(new PassThrough(), { statusCode, headers });
            receive(response);
            response.end(statusCode === 204 ? undefined : "SENSITIVE_server_text");
            done();
          };
          const result = status();
          if (!(result instanceof Promise)) complete(result);
          // A delayed test response can arrive even after the caller cancels the request.
          else void result.then(complete);
        },
      });
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return submissions;
}

// A clock gap uses the live lifecycle subscription, but installs new status
// subscriptions and reads a second inventory before delivery.
async function clockBaseline(
  fake: Fake,
  clock: ReturnType<typeof manualClock>,
  start: number,
  rows: typeof fixture.inventory.result.agents,
  elapsed = 250,
  inventoryWait = 30_000,
) {
  await until(() => clock.waits().includes(250));
  clock.advance(elapsed);
  const status = await subscribeStatus(fake, start, rows);
  reply(status, ack, true);
  inventory(await call(fake, start + 2, "agent.list"), rows);
  await until(() => clock.waits().includes(inventoryWait));
  return status;
}

function assertClockBaseline(submissions: HerdrSubmissionInput[], index: number, status: string) {
  const next = submissions[index]!;
  assert.equal(next.kind, "baseline");
  assert.equal(next.sequence, 0);
  assert.equal(next.gapBeforeBaseline, true);
  assert.notEqual(next.streamId, submissions[0]!.streamId);
  assert.equal(next.observations.length, 1);
  assert.equal(next.observations[0]!.status, status);
  assert.equal(next.observations[0]!.observedAt, next.sentAt);
  assert.ok(submissions.slice(0, index).every(({ sentAt }) => sentAt <= next.sentAt));
  assert.equal(submissions[index + 1]?.kind, "heartbeat");
  assert.equal(submissions[index + 1]?.streamId, next.streamId);
  return next;
}

test(
  "a five-second forward jump reconciles Working before a later Blocked alert",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    const started = Date.parse(submissions[0]!.sentAt);
    for (const index of [5, 6]) {
      clock.advance(30_000);
      inventory(await call(fake, index, "agent.list"), [approved]);
      await until(() => clock.waits().includes(30_000));
    }
    clock.advance(25_000);
    clock.jump(5_000);
    update(streams.status);
    const status = await clockBaseline(fake, clock, 7, [approved]);
    const next = assertClockBaseline(submissions, 4, "working");
    assert.equal(Date.parse(next.sentAt), started + 90_250);
    clock.advance(3_750);
    update(status);
    inventory(await call(fake, 10, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    await until(() => clock.waits().includes(30_000));
    const blocked = submissions[6]!;
    assert.equal(blocked.kind, "observations");
    assert.equal(blocked.streamId, next.streamId);
    assert.equal(blocked.observations[0]!.agentSessionId, next.observations[0]!.agentSessionId);
    assert.equal(blocked.observations[0]!.status, "blocked");
    assert.equal(Date.parse(blocked.observations[0]!.observedAt), started + 94_000);
    assert.ok(Date.parse(blocked.observations[0]!.observedAt) - Date.parse(next.sentAt) < 90_000);
  },
);

test(
  "a two-second rollback preserves the Unknown baseline and prevents a spurious Blocked alert",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    const started = Date.parse(submissions[0]!.sentAt);
    clock.advance(1_000);
    update(streams.status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "idle" }]);
    await until(() => clock.waits().includes(30_000));
    clock.advance(1_000);
    update(streams.status);
    inventory(await call(fake, 6, "agent.list"), [approved]);
    await until(() => clock.waits().includes(30_000));
    assert.equal(Date.parse(submissions[3]!.sentAt), started + 2_000);
    clock.advance(1_000);
    clock.jump(-2_000);
    update(streams.status);
    const status = await clockBaseline(fake, clock, 7, [{ ...approved, agent_status: "unknown" }]);
    const next = assertClockBaseline(submissions, 4, "unknown");
    // The server retains the previous stream's maximum device time.
    assert.equal(Date.parse(next.sentAt), started + 2_000);
    clock.advance(1_750);
    update(status);
    inventory(await call(fake, 10, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    await until(() => clock.waits().includes(30_000));
    const blocked = submissions[6]!;
    assert.equal(blocked.kind, "observations");
    assert.equal(blocked.streamId, next.streamId);
    assert.equal(blocked.observations[0]!.agentSessionId, next.observations[0]!.agentSessionId);
    assert.equal(blocked.observations[0]!.status, "blocked");
    assert.equal(Date.parse(blocked.observations[0]!.observedAt), started + 3_000);
  },
);

test(
  "small wall-clock drift and scheduler delay keep the stream",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    clock.advance(5_000);
    clock.jump(500);
    update(streams.status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    await until(() => clock.waits().includes(30_000));
    clock.advance(35_000);
    clock.jump(-400);
    inventory(await call(fake, 6, "agent.list"), [approved]);
    await until(() => clock.waits().includes(30_000));
    assert.deepEqual(
      submissions.map(({ kind }) => kind),
      ["baseline", "heartbeat", "observations", "observations", "heartbeat"],
    );
    assert.ok(submissions.every(({ streamId }) => streamId === submissions[0]!.streamId));
  },
);

test(
  "repeated jumps discard inventories read across clock changes",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams, connector } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    clock.advance(10_000);
    update(streams.status);
    const before = await call(fake, 5, "agent.list");
    clock.jump(5_000);
    inventory(before, [{ ...approved, agent_status: "blocked" }]);
    const status = await clockBaseline(fake, clock, 6, [approved]);
    assertClockBaseline(submissions, 2, "working");
    clock.advance(10_000);
    update(status);
    const second = await call(fake, 9, "agent.list");
    clock.jump(-4_000);
    inventory(second, [{ ...approved, agent_status: "blocked" }]);
    await clockBaseline(fake, clock, 10, [{ ...approved, agent_status: "unknown" }]);
    assertClockBaseline(submissions, 4, "unknown");
    assert.notEqual(submissions[2]!.streamId, submissions[4]!.streamId);
    assert.deepEqual(connector.pending(), []);
    assert.equal(submissions.length, 6);
  },
);

for (const response of [204, 503]) {
  test(
    `a clock jump while a submission awaits HTTP ${response} discards its unacknowledged queue`,
    { skip, timeout: 30_000 },
    async (t) => {
      let complete!: (status: number) => void;
      const delayed = new Promise<number>((resolve) => {
        complete = resolve;
      });
      t.after(() => complete(response));
      let hold = false;
      const { submissions, fake, clock, streams, connector } = await setupHooks(t, () =>
        hold ? delayed : 204,
      );
      await until(() => clock.waits().includes(30_000));
      hold = true;
      clock.advance(5_000);
      update(streams.status);
      inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
      await until(() => submissions.length === 3);
      const old = connector.pending();
      assert.equal(old.length, 1);
      clock.jump(5_000);
      hold = false;
      complete(response);
      await until(() => clock.waits().includes(250));
      assert.equal(connector.health, "stale");
      assert.ok(connector.pending().every((record) => "kind" in record));
      await clockBaseline(fake, clock, 6, [{ ...approved, agent_status: "working" }]);
      const next = assertClockBaseline(submissions, 3, "working");
      assert.ok(
        next.observations.every(({ observationId }) => observationId !== old[0]!.observationId),
      );
      assert.deepEqual(connector.pending(), []);
      assert.equal(submissions.length, 5);
    },
  );
}

test(
  "an offline queue is discarded across a clock jump before reconnect",
  { skip, timeout: 30_000 },
  async (t) => {
    let response = 204;
    const { submissions, fake, clock, streams, connector } = await setupHooks(t, () => response);
    await until(() => clock.waits().includes(30_000));
    response = 503;
    clock.advance(5_000);
    update(streams.status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    for (const delay of [250, 500]) {
      await until(() => clock.waits().includes(delay));
      clock.advance(delay);
    }
    await until(() => clock.waits().includes(30_000));
    assert.deepEqual(submissions[2], submissions[3]);
    assert.deepEqual(submissions[2], submissions[4]);
    const old = connector.pending();
    assert.equal(old.length, 1);
    clock.jump(-3_000);
    update(streams.status);
    await until(() => clock.waits().includes(250));
    assert.equal(connector.health, "stale");
    assert.ok(connector.pending().every((record) => "kind" in record));
    response = 204;
    const status = await clockBaseline(
      fake,
      clock,
      6,
      [{ ...approved, agent_status: "unknown" }],
      8_000,
    );
    const next = assertClockBaseline(submissions, 5, "unknown");
    assert.ok(
      next.observations.every(({ observationId }) => observationId !== old[0]!.observationId),
    );
    clock.advance(1_000);
    update(status);
    inventory(await call(fake, 9, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    await until(() => clock.waits().includes(30_000));
    const change = submissions[7]!;
    assert.equal(change.kind, "observations");
    assert.equal(change.streamId, next.streamId);
    assert.ok(change.observations.every(({ observedAt }) => observedAt >= next.sentAt));
    assert.deepEqual(connector.pending(), []);
  },
);

test(
  "a rejected forward-jump baseline does not prevent recovery after clock correction",
  { skip, timeout: 30_000 },
  async (t) => {
    let response = 204;
    const { submissions, fake, clock, streams, connector } = await setupHooks(t, () => response);
    await until(() => clock.waits().includes(30_000));
    clock.advance(5_000);
    clock.jump(3_600_000);
    response = 409;
    update(streams.status);
    const status = await clockBaseline(fake, clock, 5, [{ ...approved, agent_status: "blocked" }]);
    const rejected = submissions[2]!;
    assert.equal(rejected.kind, "baseline");
    assert.equal(submissions.length, 3);
    clock.jump(-3_600_000);
    response = 204;
    update(status);
    await clockBaseline(fake, clock, 8, [{ ...approved, agent_status: "unknown" }], 8_000);
    const next = submissions[3]!;
    assert.equal(next.kind, "baseline");
    assert.equal(next.gapBeforeBaseline, true);
    assert.notEqual(next.streamId, rejected.streamId);
    assert.ok(next.sentAt < rejected.sentAt);
    assert.equal(next.observations[0]!.status, "unknown");
    assert.equal(submissions[4]?.kind, "heartbeat");
    assert.deepEqual(connector.pending(), []);
  },
);

test(
  "an ambiguous future baseline followed by HTTP 409 does not stall recovery",
  { skip, timeout: 30_000 },
  async (t) => {
    const responses = [204, 204, 503, 409];
    const { submissions, fake, clock, streams } = await setupHooks(
      t,
      () => responses.shift() ?? 204,
    );
    await until(() => clock.waits().includes(30_000));
    clock.advance(5_000);
    clock.jump(3_600_000);
    update(streams.status);
    await until(() => clock.waits().includes(250));
    clock.advance(250);
    const status = await subscribeStatus(fake, 5, [approved]);
    reply(status, ack, true);
    inventory(await call(fake, 7, "agent.list"), [approved]);
    await until(() => submissions.length === 3 && clock.waits().includes(250));
    clock.advance(250);
    await until(() => submissions.length === 4 && clock.waits().includes(30_000));
    clock.jump(-3_600_000);
    update(status);
    await clockBaseline(fake, clock, 8, [approved], 8_000);
    const next = submissions[4];
    assert.equal(next?.kind, "baseline");
    assert.ok(Date.parse(next.sentAt) < Date.parse(submissions[2]!.sentAt));
    assert.equal(next.gapBeforeBaseline, true);
    assert.equal(submissions[5]?.kind, "heartbeat");
  },
);

for (const scenario of [
  "lost response",
  "lost response after restart",
  "offline after restart",
] as const) {
  const offline = scenario === "offline after restart";
  const restart = scenario !== "lost response";
  test(
    `recovers an unacknowledged baseline (${scenario})`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { selection, clock, stateDir } = await setup(t);
      let response: MockIntakeResponse = 204;
      const submissions = mockIntake(t, () => response);
      const deviceId = randomUUID();
      const destination = {
        server: "https://example.com",
        deviceId,
        credential: `herdr1.${deviceId}.${"A".repeat(43)}`,
      };
      const storage = new HerdrLocalState(stateDir, clock.now);
      const approval = storage.approve(selection);
      let delivery = new HerdrDelivery(destination, storage, clock);
      delivery.begin(approval);
      const signal = new AbortController().signal;
      const agent = {
        provider: "herdr" as const,
        agentSessionId: randomUUID(),
        agentType: "codex" as const,
        status: "working" as const,
      };
      const send = () => delivery.deliver(approval, [], [agent], signal, () => true);
      await send();
      clock.advance(4_000);
      if (offline) clock.jump(3_600_000);
      delivery.interrupt(true);
      response = offline ? 503 : null;
      const lost = send();
      for (const delay of [250, 500]) {
        await until(() => clock.waits().includes(delay));
        clock.advance(delay);
      }
      await lost;
      const attempted = Date.parse(submissions[2]!.sentAt);
      // The connector has no acknowledgment, even if intake saved the baseline.
      if (restart) {
        delivery = new HerdrDelivery(destination, new HerdrLocalState(stateDir, clock.now), clock);
        delivery.begin(approval);
        delivery.interrupt(true);
      }
      clock.advance(8_000);
      if (offline) {
        clock.jump(-3_600_000);
        response = 204;
        await send();
        const next = submissions[5];
        assert.equal(next?.kind, "baseline");
        assert.ok(Date.parse(next.sentAt) < attempted);
        assert.equal(submissions[6]?.kind, "heartbeat");
      } else {
        clock.jump(-10_000);
        response = { minimum: new Date(attempted + 1).toISOString() };
        await send();
        assert.equal(submissions[5]?.kind, "baseline");
        const delay = attempted + 1 - clock.now() - 1_000;
        assert.equal(delivery.baselineRetryDelay, delay);
        clock.advance(delay);
        response = 204;
        await send();
        const next = submissions[6];
        assert.equal(next?.kind, "baseline");
        assert.equal(Date.parse(next.sentAt), attempted + 1);
        assert.equal(submissions[7]?.kind, "heartbeat");
      }
    },
  );
}

for (const scenario of ["catch up", "within allowance", "unavailable after conflict"] as const) {
  test(
    `a legacy delivery file recovers the accepted heartbeat bound after rollback (${scenario})`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { selection, clock, stateDir } = await setup(t);
      const initial = clock.now();
      const deviceId = randomUUID();
      const destination = {
        server: "https://example.com",
        deviceId,
        credential: `herdr1.${deviceId}.${"A".repeat(43)}`,
      };
      const storage = new HerdrLocalState(stateDir, clock.now);
      const approval = storage.approve(selection);
      const delivery = new HerdrDelivery(destination, storage, clock);
      delivery.begin(approval);
      const path = join(stateDir, "delivery.json");
      const { binding } = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ binding, lastStart: initial }));
      clock.advance(7_000);
      clock.jump(-4_000);
      const minimum = initial + (scenario === "within allowance" ? 3_500 : 6_000);
      let response: MockIntakeResponse = { minimum: new Date(minimum).toISOString() };
      const submissions = mockIntake(t, () => response);
      const agent = {
        provider: "herdr" as const,
        agentSessionId: randomUUID(),
        agentType: "codex" as const,
        status: "working" as const,
      };
      const send = () =>
        delivery.deliver(approval, [], [agent], new AbortController().signal, () => true);
      await send();
      assert.equal(Date.parse(submissions[0]!.sentAt), initial + 3_000);
      const delay = scenario === "within allowance" ? 0 : 2_000;
      assert.equal(delivery.baselineRetryDelay, delay);
      response = 204;
      if (delay) {
        clock.advance(delay - 1);
        await send();
        assert.equal(submissions.length, 1);
        clock.advance(1);
      }
      if (scenario === "unavailable after conflict") {
        response = 503;
        const attempt = send();
        for (const wait of [250, 500]) {
          await until(() => clock.waits().includes(wait));
          clock.advance(wait);
        }
        await attempt;
        assert.equal(submissions.length, 4);
        assert.equal(delivery.baselineRetryDelay, undefined);
        response = 204;
        clock.advance(7_999);
        await send();
        assert.equal(submissions.length, 4);
        clock.advance(1);
      }
      const index = submissions.length;
      await send();
      const next = submissions[index];
      assert.equal(next?.kind, "baseline");
      assert.equal(Date.parse(next.sentAt), Math.max(minimum, clock.now()));
      assert.equal(next.observations[0]!.observedAt, next.sentAt);
      assert.equal(submissions[index + 1]?.kind, "heartbeat");
    },
  );
}

for (const increasing of [false, true]) {
  test(
    `baseline conflict retries are bounded and reset after acknowledgment (increasing: ${increasing})`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { selection, clock, stateDir } = await setup(t);
      const deviceId = randomUUID();
      const destination = {
        server: "https://example.com",
        deviceId,
        credential: `herdr1.${deviceId}.${"A".repeat(43)}`,
      };
      const storage = new HerdrLocalState(stateDir, clock.now);
      const approval = storage.approve(selection);
      const delivery = new HerdrDelivery(destination, storage, clock);
      delivery.begin(approval);
      let minimum = clock.now() + 1;
      let conflict = increasing;
      const submissions = mockIntake(t, () => {
        const last = submissions.at(-1)!;
        if (conflict || (last.kind === "baseline" && Date.parse(last.sentAt) < minimum)) {
          const required = conflict ? Date.parse(last.sentAt) + 1 : minimum;
          return { minimum: new Date(required).toISOString() };
        }
        return 204;
      });
      const agent = {
        provider: "herdr" as const,
        agentSessionId: randomUUID(),
        agentType: "codex" as const,
        status: "working" as const,
      };
      const signal = new AbortController().signal;
      const send = () => delivery.deliver(approval, [], [agent], signal, () => true);

      await send();
      assert.equal(submissions.length, 1);
      assert.equal(delivery.baselineRetryDelay, 0);
      await send();
      if (increasing) {
        for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
          assert.equal(delivery.baselineRetryDelay, delay);
          const count: number = submissions.length;
          // Provider events cannot bypass the retry wait.
          await send();
          clock.advance(delay - 1);
          await send();
          assert.equal(submissions.length, count);
          assert.equal(delivery.baselineRetryDelay, 1);
          clock.advance(1);
          await send();
          assert.equal(submissions.length, count + 1);
        }
        conflict = false;
        clock.advance(30_000);
        await send();
      } else {
        assert.equal(submissions.length, 3);
      }
      assert.equal(submissions.at(-2)?.kind, "baseline");
      assert.equal(submissions.at(-1)?.kind, "heartbeat");
      assert.equal(delivery.baselineRetryDelay, undefined);

      clock.advance(2_000);
      delivery.interrupt(true);
      minimum = clock.now() + 1;
      await send();
      assert.equal(delivery.baselineRetryDelay, 0);
      await send();
      assert.equal(submissions.at(-1)?.kind, "heartbeat");
      assert.equal(delivery.baselineRetryDelay, undefined);
    },
  );
}

for (const hook of [false, true]) {
  test(
    `a small rollback keeps readings and envelopes at or after the heartbeat (hook: ${hook})`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { submissions, fake, clock, streams, connector, hint } = await setupHooks(t, () => 204);
      await until(() => clock.waits().includes(30_000));
      clock.advance(30_000);
      inventory(await call(fake, 5, "agent.list"), [approved]);
      await until(() => clock.waits().includes(30_000));
      const heartbeat = submissions[2]!;
      assert.equal(heartbeat.kind, "heartbeat");
      clock.jump(-500);
      if (hook) {
        const result = connector.observeHook(hint());
        inventory(await call(fake, 6, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
        await result;
      } else {
        update(streams.status);
        inventory(await call(fake, 6, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
      }
      await until(() => clock.waits().includes(30_000));
      const later = submissions.slice(3);
      assert.ok(later.length >= (hook ? 2 : 1));
      for (const input of later) {
        assert.ok(input.sentAt >= heartbeat.sentAt);
        if (input.kind === "observations")
          assert.ok(input.observations[0]!.observedAt >= heartbeat.sentAt);
      }
    },
  );
}

for (const paused of [false, true]) {
  test(
    `a 20-second suspend follows the measured clock difference (monotonic paused: ${paused})`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { submissions, fake, clock, streams } = await setupHooks(t, () => 204);
      await until(() => clock.waits().includes(30_000));
      if (paused) clock.jump(20_000);
      else clock.advance(20_000);
      update(streams.status);
      if (paused) {
        await clockBaseline(fake, clock, 5, [{ ...approved, agent_status: "blocked" }]);
        assertClockBaseline(submissions, 2, "blocked");
      } else {
        inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
        await until(() => clock.waits().includes(30_000));
        assert.equal(submissions[2]?.kind, "observations");
        assert.equal(submissions[2]?.streamId, submissions[0]?.streamId);
      }
    },
  );
}

test(
  "a large rollback waits for the previous send-time bound and then reconciles",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams, connector } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    clock.advance(10_000);
    update(streams.status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "idle" }]);
    await until(() => clock.waits().includes(30_000));
    clock.advance(1_000);
    clock.jump(-8_000);
    update(streams.status);
    await clockBaseline(fake, clock, 6, [{ ...approved, agent_status: "unknown" }], 250, 5_750);
    assert.equal(submissions.length, 3);
    assert.ok(connector.pending().some((record) => "kind" in record));
    clock.advance(5_750);
    inventory(await call(fake, 9, "agent.list"), [{ ...approved, agent_status: "unknown" }]);
    await until(() => clock.waits().includes(30_000));
    assertClockBaseline(submissions, 3, "unknown");
    assert.deepEqual(connector.pending(), []);
  },
);

test(
  "an incremental reading during clock catch-up advances beyond the baseline",
  { skip, timeout: 30_000 },
  async (t) => {
    const { submissions, fake, clock, streams } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    clock.advance(2_000);
    update(streams.status);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "idle" }]);
    await until(() => clock.waits().includes(30_000));
    clock.advance(1_000);
    clock.jump(-2_000);
    update(streams.status);
    const status = await clockBaseline(fake, clock, 6, [approved]);
    const next = assertClockBaseline(submissions, 3, "working");
    assert.ok(Date.parse(next.sentAt) > clock.now());
    clock.advance(100);
    update(status);
    inventory(await call(fake, 9, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    await until(() => clock.waits().includes(30_000));
    const change = submissions[5]!;
    assert.equal(change.kind, "observations");
    assert.equal(change.streamId, next.streamId);
    assert.equal(change.observations[0]!.status, "blocked");
    assert.ok(change.observations[0]!.observedAt > next.sentAt);
    assert.ok(change.observations[0]!.observedAt <= change.sentAt);
    // Two more transitions occur while the wall clock is still behind the baseline.
    for (const [index, agentStatus] of [
      [10, "idle"],
      [11, "blocked"],
    ] as const) {
      update(status);
      inventory(await call(fake, index, "agent.list"), [
        { ...approved, agent_status: agentStatus },
      ]);
      await until(() => clock.waits().includes(30_000));
    }
    for (const index of [6, 7]) {
      const previous = submissions[index - 1]!;
      const current = submissions[index]!;
      assert.equal(previous.kind, "observations");
      assert.equal(current.kind, "observations");
      assert.ok(current.observations[0]!.observedAt > previous.observations[0]!.observedAt);
      assert.ok(current.observations[0]!.observedAt <= current.sentAt);
    }
  },
);

for (const restart of ["same scope", "changed scope", "changed enrollment"] as const) {
  test(
    `restarts delivery after a lifecycle interruption with ${restart}`,
    { skip, timeout: 30_000 },
    async (t) => {
      const submissions = mockIntake(t, () => 204);
      const fake = await fakeHerdr(t);
      const stateDir = join(dirname(fake.endpoint), "state");
      const clock = manualClock();
      const device = () => {
        const deviceId = randomUUID();
        const credential = `herdr1.${deviceId}.${"A".repeat(43)}`;
        return { server: "https://example.com", deviceId, credential };
      };
      const destination = device();
      const connector = new HerdrConnector(stateDir, { clock, destination });
      t.after(() => connector.close());
      const selection = { endpoint: fake.endpoint, scope: [approved.workspace_id] };
      connector.approve(selection);
      await connector.start();
      const { lifecycle } = await baseline(fake);
      await until(() => submissions[1]?.kind === "heartbeat");
      lifecycle.socket.destroy();
      await until(() => connector.health === "confirmation-required");
      assert.deepEqual(
        connector.pending().map((record) => "kind" in record && record.kind),
        ["gap"],
      );
      await connector.close();

      const restarted = new HerdrConnector(stateDir, {
        clock,
        destination: restart === "changed enrollment" ? device() : destination,
      });
      t.after(() => restarted.close());
      await restarted.start();
      assert.equal(restarted.health, "confirmation-required");
      restarted.approve({
        ...selection,
        scope: restart === "same scope" ? selection.scope : "session",
      });
      clock.advance(1);
      await restarted.start();
      assert.equal(
        restarted.pending().filter((record) => "kind" in record).length,
        restart === "changed enrollment" ? 0 : 1,
      );
      await baseline(fake, 5);
      await until(() => submissions[3]?.kind === "heartbeat");
      const first = submissions[0]!;
      const next = submissions[2]!;
      assert.equal(first.kind, "baseline");
      assert.equal(next.kind, "baseline");
      assert.equal(next.gapBeforeBaseline, restart !== "changed enrollment");
      assert.notEqual(next.streamId, first.streamId);
      assert.ok(next.sentAt > first.sentAt);
      assert.equal(next.observations.length, restart === "same scope" ? 1 : 2);
      assert.notEqual(next.observations[0]!.agentSessionId, first.observations[0]!.agentSessionId);
    },
  );
}

function mockHerdrKeyring(t: TestContext, credential: string) {
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, "spawn", (file: string, args: string[], options: SpawnOptions) => {
    if (file !== "/usr/bin/secret-tool") return spawn(file, args, options);
    return spawn(
      process.execPath,
      ["-e", "process.stdout.write(process.argv[1])", credential],
      options,
    );
  });
  syncBuiltinESMExports();
  const previousBus = process.env.DBUS_SESSION_BUS_ADDRESS;
  process.env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/synthetic-herdr-test";
  t.after(() => {
    if (previousBus === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
    else process.env.DBUS_SESSION_BUS_ADDRESS = previousBus;
  });
}

test("the Herdr login command shows consent before the credential prompt", { skip }, async (t) => {
  const deviceId = randomUUID();
  mockHerdrKeyring(t, `herdr1.${deviceId}.${"A".repeat(43)}`);
  const stderr = new PassThrough();
  const messages: string[] = [];
  stderr.on("data", (value: Buffer) => messages.push(value.toString()));
  await assert.rejects(
    runHerdrCommand(
      ["login", "--server", "https://example.com", "--device", deviceId],
      () => assert.fail("Unexpected CLI output"),
      { input: new PassThrough(), stdout: new PassThrough(), stderr },
    ),
    /Use an interactive terminal to enter the herdr device credential/,
  );
  assert.deepEqual(messages, [
    `Server https://example.com\nDevice ${deviceId}\n\n${herdrConsent}\nEnter the device credential to agree.\n`,
  ]);
});

for (const problem of ["non-private directory", "missing socket", "non-private socket"]) {
  test(
    `the run command gives fixed endpoint guidance for a ${problem}`,
    { skip, timeout: 30_000 },
    async (t) => {
      const fake = await fakeHerdr(t);
      const directory = dirname(fake.endpoint);
      const deviceId = randomUUID();
      mockHerdrKeyring(t, `herdr1.${deviceId}.${"A".repeat(43)}`);
      const stateDir = join(directory, "state");
      const endpoint =
        problem === "missing socket" ? join(directory, "missing.sock") : fake.endpoint;
      await mkdir(stateDir, { mode: 0o700 });
      if (problem === "non-private directory") await chmod(directory, 0o755);
      if (problem === "non-private socket") await chmod(endpoint, 0o666);

      await assert.rejects(
        runHerdrCommand(
          [
            "run",
            "--server",
            "https://example.com",
            "--device",
            deviceId,
            "--state",
            stateDir,
            "--endpoint",
            endpoint,
            "--scope",
            approved.workspace_id,
          ],
          () => assert.fail("Unexpected CLI output"),
        ),
        (error) =>
          error instanceof CliError &&
          error.message ===
            "Check the Herdr socket path, ownership, and permissions. Make sure only your user account can access the socket directory (for example, chmod 700).",
      );
      assert.deepEqual(fake.calls, []);
    },
  );
}

for (const denied of [401, 403]) {
  test(
    `reports HTTP ${denied} once and keeps uploads off while collection continues`,
    { skip, timeout: 30_000 },
    async (t) => {
      let status = denied;
      const submissions = mockIntake(t, () => status);
      const fake = await fakeHerdr(t);
      const stateDir = join(dirname(fake.endpoint), "state");
      const deviceId = randomUUID();
      const credential = `herdr1.${deviceId}.${"A".repeat(43)}`;
      mockHerdrKeyring(t, credential);

      const output: string[] = [];
      const running = runHerdrCommand(
        [
          "run",
          "--server",
          "https://example.com",
          "--device",
          deviceId,
          "--state",
          stateDir,
          "--endpoint",
          fake.endpoint,
          "--scope",
          approved.workspace_id,
        ],
        (message) => output.push(message),
      );
      try {
        const { status: stream } = await baseline(fake);
        await until(() => output.length === 1);
        assert.deepEqual(output, [
          "Herdr uploads stopped for this run. Check the device enrollment and credential.",
        ]);
        status = 204;
        update(stream);
        inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }]);
        const state = new HerdrLocalState(stateDir, Date.now);
        const approval = state.approval()!;
        await until(() =>
          state.queue(approval).some((record) => !("kind" in record) && record.status === "done"),
        );
        await fake.close();
        await running;
        assert.equal(submissions.length, 1);
        assert.equal(output.length, 2);
        assert.match(output[1]!, /^Herdr continuity ended\./);
      } finally {
        await fake.close();
        await running;
      }
    },
  );
}

test(
  "retries bounded HTTPS submissions, recovers with a fresh baseline, and aborts on stop",
  { skip, timeout: 30_000 },
  async (t) => {
    const fake = await fakeHerdr(t);
    const deviceId = randomUUID();
    const credential = `herdr1.${deviceId}.${"A".repeat(43)}`;
    const requests: { bytes: string; expectedPath: boolean; authenticated: boolean }[] = [];
    let abandoned = false;
    const { cert, origin: serverOrigin } = await syntheticHttps(
      t,
      dirname(fake.endpoint),
      (req, res) => {
        req.setEncoding("utf8");
        let bytes = "";
        req.on("data", (chunk: string) => {
          bytes += chunk;
        });
        req.on("end", () => {
          requests.push({
            bytes,
            expectedPath: req.url === "/api/v1/herdr/intake",
            authenticated: req.headers.authorization === `Bearer ${credential}`,
          });
          if (requests.length === 1) {
            res.writeHead(302, { Location: "/unexpected" }).end("SENSITIVE_redirect");
          } else if (requests.length === 2) {
            res.writeHead(503).end("SENSITIVE_ignored_error");
          } else if (requests.length < 6) {
            res.writeHead(204).end();
          } else {
            res.once("close", () => {
              abandoned = true;
            });
          }
        });
      },
    );
    const directory = dirname(fake.endpoint);
    const stateDir = join(directory, "outbound");
    const child = fork(
      fileURLToPath(new URL("./fixtures/herdr-delivery-process.ts", import.meta.url)),
      [stateDir, fake.endpoint],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { ...process.env, NODE_EXTRA_CA_CERTS: cert },
      },
    );
    t.after(() => {
      child.kill("SIGKILL");
    });
    const started = once(child, "message");
    child.send({ server: serverOrigin, deviceId, credential });
    assert.equal((await started)[0], "started");

    const first = await baseline(fake);
    await until(() => requests.length === 4);
    assert.equal(requests[0]!.bytes, requests[1]!.bytes);
    assert.equal(requests[0]!.bytes, requests[2]!.bytes);
    const start = HerdrSubmissionInput.parse(JSON.parse(requests[2]!.bytes));
    assert.equal(start.kind, "baseline");
    if (start.kind !== "baseline") throw new Error("Missing baseline");
    assert.equal(start.observations.length, 2);
    assert.equal(start.gapBeforeBaseline, true); // The one-record queue overran.
    const heartbeat = HerdrSubmissionInput.parse(JSON.parse(requests[3]!.bytes));
    assert.equal(heartbeat.kind, "heartbeat");
    assert.equal(heartbeat.streamId, start.streamId);
    assert.equal(heartbeat.sequence, 1);

    first.lifecycle.socket.destroy();
    await baseline(fake, 5);
    await until(() => requests.length === 6);
    const reconnected = HerdrSubmissionInput.parse(JSON.parse(requests[4]!.bytes));
    assert.equal(reconnected.kind, "baseline");
    assert.notEqual(reconnected.streamId, start.streamId);
    assert.ok(reconnected.sentAt > start.sentAt);

    const stopped = once(child, "message");
    child.send("stop");
    assert.equal((await stopped)[0], "stopped");
    await until(() => abandoned);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(requests.length, 6);
    for (const request of requests) {
      assert.ok(request.expectedPath && request.authenticated);
      assert.ok(!request.bytes.includes("SENSITIVE") && !request.bytes.includes(credential));
    }
    await assert.rejects(readFile(join(stateDir, "queue.json")), { code: "ENOENT" });
    assert.ok(!(await readFile(join(stateDir, "delivery.json"), "utf8")).includes(credential));
  },
);

test(
  "the connector does not accept hook observations by default",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, selection } = await setup(t);
    connector.approve(selection);
    await connector.start();
    await baseline(fake);
    await until(() => connector.health === "current");
    const pending = connector.pending();
    const observation = pending.find((record) => !("kind" in record));
    assert.ok(observation && !("kind" in observation));
    assert.equal(
      await connector.observeHook({
        kind: "agent_observed",
        agentSessionId: observation.agentSessionId,
        status: "blocked",
      }),
      "off",
    );
    assert.deepEqual(connector.pending(), pending);
    assert.equal(fake.calls.length, 5);
  },
);

async function setupHooks(t: TestContext, status: () => number | Promise<number>) {
  const submissions = mockIntake(t, status);
  const fake = await fakeHerdr(t);
  const clock = manualClock();
  const deviceId = randomUUID();
  const connector = new HerdrConnector(join(dirname(fake.endpoint), "state"), {
    clock,
    shareHooks: true,
    destination: {
      server: "https://example.com",
      deviceId,
      credential: `herdr1.${deviceId}.${"A".repeat(43)}`,
    },
  });
  t.after(() => connector.close());
  connector.approve({ endpoint: fake.endpoint, scope: [approved!.workspace_id] });
  await connector.start();
  const streams = await baseline(fake);
  const hint = () => {
    const first = submissions[0];
    assert.equal(first?.kind, "baseline");
    return {
      kind: "agent_observed",
      agentSessionId: first.observations[0]!.agentSessionId,
      status: "blocked",
    };
  };
  return { submissions, fake, clock, connector, streams, hint };
}

for (const status of [204, 503]) {
  test(
    `a delayed HTTP ${status} response after local stop cannot resume collection or delivery`,
    { skip, timeout: 30_000 },
    async (t) => {
      let complete!: (status: number) => void;
      const delayed = new Promise<number>((resolve) => {
        complete = resolve;
      });
      t.after(() => complete(status));
      let hold = false;
      const { connector, submissions, fake, clock, streams, hint } = await setupHooks(t, () =>
        hold ? delayed : 204,
      );
      await until(() => clock.waits().includes(30_000));
      hold = true;
      update(streams.status);
      inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }]);
      await until(() => submissions.length === 3);
      const pending = connector.pending();
      const submission = submissions[2]!;
      assert.equal(submission.kind, "observations");
      assert.deepEqual(submission.observations, pending);

      connector.stop();
      assert.equal(connector.health, "off");
      assert.deepEqual(connector.pending(), []);
      complete(status);
      await connector.finished();

      assert.equal(await connector.observeHook(hint()), "off");
      assert.deepEqual(clock.waits(), []);
      clock.advance(30_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(fake.calls.length, 6);
      assert.equal(submissions.length, 3);
      assert.equal(connector.health, "off");
      assert.deepEqual(connector.pending(), []);
    },
  );
}

test(
  "rejected hints leave the scheduled recovery inventory due",
  { skip, timeout: 30_000 },
  async (t) => {
    let response = 503;
    const { connector, submissions, fake, clock, hint } = await setupHooks(t, () => response);
    for (const delay of [250, 500]) {
      await until(() => clock.waits().includes(delay));
      clock.advance(delay);
    }
    await until(() => clock.waits().includes(30_000));
    assert.equal(submissions.length, 3);
    response = 204;

    for (let elapsed = 10_000; elapsed <= 30_000; elapsed += 10_000) {
      clock.advance(10_000);
      assert.equal(await connector.observeHook(hint()), "unavailable");
      if (elapsed < 30_000) assert.equal(fake.calls.length, 5);
    }
    inventory(await call(fake, 5, "agent.list"), [approved]);
    await until(() => submissions[4]?.kind === "heartbeat");
    assert.equal(submissions[3]?.kind, "baseline");
    await until(() => clock.waits().includes(30_000));
    assert.equal(await connector.observeHook(hint()), "accepted");
    inventory(await call(fake, 6, "agent.list"), [approved]);
  },
);

test(
  "a hint rejected during cooldown keeps the remaining inventory wait",
  { skip, timeout: 30_000 },
  async (t) => {
    const { connector, fake, clock, hint } = await setupHooks(t, () => 204);
    await until(() => clock.waits().includes(30_000));
    assert.equal(await connector.observeHook(hint()), "accepted");
    inventory(await call(fake, 5, "agent.list"), [approved]);
    await until(() => clock.waits().includes(30_000));
    clock.advance(1_000);
    assert.equal(await connector.observeHook({ ...hint(), status: "idle" }), "unavailable");
    await until(() => clock.waits().includes(29_000));
    clock.advance(29_000);
    inventory(await call(fake, 6, "agent.list"), [approved]);
  },
);

test(
  "a stalled hook heartbeat leaves the inventory due at 30 seconds",
  { skip, timeout: 30_000 },
  async (t) => {
    const fake = await fakeHerdr(t);
    const directory = dirname(fake.endpoint);
    const clock = manualClock();
    const deviceId = randomUUID();
    const submissions: HerdrSubmissionInput[] = [];
    let heartbeatClosed = false;
    const { cert, origin } = await syntheticHttps(t, directory, async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const submission = HerdrSubmissionInput.parse(JSON.parse(Buffer.concat(chunks).toString()));
      submissions.push(submission);
      if (submission.kind === "heartbeat" && submission.sequence === 2) {
        res.once("close", () => {
          heartbeatClosed = true;
        });
      } else res.writeHead(204).end();
    });
    const authority = getCACertificates("default");
    setDefaultCACertificates([...authority, await readFile(cert, "utf8")]);
    t.after(() => setDefaultCACertificates(authority));

    const connector = new HerdrConnector(join(directory, "state"), {
      clock,
      shareHooks: true,
      destination: { server: origin, deviceId, credential: `herdr1.${deviceId}.${"A".repeat(43)}` },
    });
    t.after(() => connector.close());
    connector.approve({ endpoint: fake.endpoint, scope: [approved.workspace_id] });
    await connector.start();
    await baseline(fake, 0, [approved]);
    await until(() => clock.waits().includes(30_000));
    const first = submissions[0]!;
    assert.equal(first.kind, "baseline");
    assert.equal(first.observations[0]!.status, "working");
    assert.equal(submissions[1]?.kind, "heartbeat");

    clock.advance(29_000);
    const hint = connector.observeHook({
      kind: "agent_observed",
      agentSessionId: first.observations[0]!.agentSessionId,
      status: "blocked",
    });
    await until(() => submissions[2]?.kind === "heartbeat");
    assert.equal(fake.calls.length, 5);
    clock.advance(1_000);
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
    assert.equal(await hint, "unavailable");
    await until(() => heartbeatClosed && submissions[4]?.kind === "heartbeat");

    const recovery = submissions[3]!;
    assert.equal(recovery.kind, "baseline");
    assert.equal(recovery.sequence, 0);
    assert.notEqual(recovery.streamId, first.streamId);
    assert.equal(recovery.gapBeforeBaseline, true);
    assert.equal(recovery.observations[0]!.status, "blocked");
    assert.equal(submissions[4]!.streamId, recovery.streamId);
    assert.equal(submissions[4]!.sequence, 1);
  },
);

for (const denied of [401, 403]) {
  test(
    `an HTTP ${denied} received before the inventory deadline blocks delivery after a delay`,
    {
      skip,
      timeout: 30_000,
    },
    async (t) => {
      const fake = await fakeHerdr(t);
      const directory = dirname(fake.endpoint);
      const clock = manualClock();
      const deviceId = randomUUID();
      const submissions: HerdrSubmissionInput[] = [];
      const { cert, origin } = await syntheticHttps(t, directory, async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
        submissions.push(HerdrSubmissionInput.parse(JSON.parse(Buffer.concat(chunks).toString())));
        res.writeHead(submissions.length === 3 ? denied : 204).end();
      });
      const authority = getCACertificates("default");
      setDefaultCACertificates([...authority, await readFile(cert, "utf8")]);
      t.after(() => setDefaultCACertificates(authority));

      const request = https.request;
      let responseAt: number | undefined;
      t.mock.method(https, "request", (...args: Parameters<typeof request>) => {
        const outgoing = request(...args);
        outgoing.once("response", ({ statusCode }) => {
          if (statusCode === denied) {
            responseAt = clock.now();
            // Advance time after the HTTP handler and before the awaiting code resumes.
            clock.advance(120);
          }
        });
        return outgoing;
      });
      syncBuiltinESMExports();
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      });

      const blocked = t.mock.fn();
      const connector = new HerdrConnector(join(directory, "state"), {
        clock,
        shareHooks: true,
        destination: {
          server: origin,
          deviceId,
          credential: `herdr1.${deviceId}.${"A".repeat(43)}`,
        },
        onDeliveryBlocked: blocked,
      });
      t.after(() => connector.close());
      connector.approve({ endpoint: fake.endpoint, scope: [approved.workspace_id] });
      await connector.start();
      await baseline(fake, 0, [approved]);
      await until(() => clock.waits().includes(30_000));
      const first = submissions[0]!;
      assert.equal(first.kind, "baseline");
      assert.equal(first.observations[0]!.status, "working");
      const started = clock.now();
      clock.advance(29_920);
      const hint = {
        kind: "agent_observed",
        agentSessionId: first.observations[0]!.agentSessionId,
        status: "blocked",
      };
      assert.equal(await connector.observeHook(hint), "unavailable");
      assert.equal(responseAt, started + 29_920);
      assert.equal(clock.now(), started + 30_040);
      assert.equal(blocked.mock.callCount(), 1);
      assert.deepEqual(
        submissions.map(({ kind, sequence }) => [kind, sequence]),
        [
          ["baseline", 0],
          ["heartbeat", 1],
          ["heartbeat", 2],
        ],
      );

      inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
      await until(() => clock.waits().includes(30_000));
      clock.advance(5_000);
      assert.equal(await connector.observeHook({ ...hint, status: "idle" }), "unavailable");
      assert.equal(submissions.length, 3);
      assert.equal(fake.calls.length, 6);
      assert.equal(blocked.mock.callCount(), 1);
    },
  );
}

for (const cause of [
  "read gap",
  "status stream loss",
  "lifecycle loss",
  "occupant loss",
  "deadline",
  "a stable read",
] as const) {
  test(
    `the hook input resumes after ${cause} with a hint queued during inventory`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { connector, submissions, fake, clock, streams, hint } = await setupHooks(t, () => 204);
      await until(() => clock.waits().includes(30_000));
      update(streams.status);
      let read = await call(fake, 5, "agent.list");
      const input = new PassThrough();
      const results: string[] = [];
      let offered = false;
      const reading = readHerdrHooks(
        input,
        (value) => {
          offered = true;
          return connector.observeHook(value);
        },
        async (frame) => {
          results.push(frame);
        },
      );
      input.end(JSON.stringify(hint()) + "\n\n");
      try {
        await until(() => offered);
        assert.deepEqual(results, []);

        switch (cause) {
          case "read gap":
            read.socket.end();
            await until(() => clock.waits().includes(250));
            assert.equal(connector.health, "stale");
            break;
          case "status stream loss":
            streams.status.socket.end();
            break;
          case "lifecycle loss":
            streams.lifecycle.socket.end();
            break;
          case "occupant loss":
            inventory(read, [{ ...approved, terminal_id: "replacement" }]);
            break;
          case "deadline":
            // Keep the inventory dirty for the entire hint wait.
            for (let index = 0; index < 5; index++) {
              update(streams.status);
              clock.advance(1_000);
              inventory(read, [approved]);
              read = await call(fake, 6 + index, "agent.list");
            }
            break;
          case "a stable read":
            inventory(read, [approved]);
            break;
        }

        await until(() => results.length === 2);
        const accepted = cause === "a stable read";
        assert.deepEqual(
          results.map((frame) => JSON.parse(frame)),
          [{ status: accepted ? "accepted" : "unavailable" }, { status: "invalid" }],
        );
        assert.equal(
          submissions.some((item) => item.sequence === 2),
          accepted,
        );
        if (accepted) inventory(await call(fake, 6, "agent.list"), [approved]);
      } finally {
        connector.stop();
        await reading;
      }
    },
  );
}

test(
  "opt-in hooks reconcile through the inventory and stop on gaps, revocation and local stop",
  { skip, timeout: 30_000 },
  async (t) => {
    let intakeStatus = 204;
    const submissions = mockIntake(t, () => intakeStatus);
    const fake = await fakeHerdr(t);
    const clock = manualClock();
    const deviceId = randomUUID();
    const credential = `herdr1.${deviceId}.${"A".repeat(43)}`;
    const connector = new HerdrConnector(join(dirname(fake.endpoint), "state"), {
      clock,
      shareHooks: true,
      destination: { server: "https://example.com", deviceId, credential },
    });
    t.after(() => connector.close());
    const selection = { endpoint: fake.endpoint, scope: [approved.workspace_id] };
    const makeHook = (agentSessionId: string, status = "blocked") => ({
      kind: "agent_observed",
      agentSessionId,
      status,
    });
    const errors = t.mock.method(process.stderr, "write", () => true);
    const logs = t.mock.method(console, "log", () => {});
    assert.equal(await connector.observeHook(makeHook(randomUUID())), "off");

    connector.approve(selection);
    assert.equal(await connector.observeHook(makeHook(randomUUID())), "unavailable");
    await connector.start();
    const { lifecycle } = await baseline(fake);
    await until(() => submissions[1]?.kind === "heartbeat");
    const first = submissions[0]!;
    assert.equal(first.kind, "baseline");
    const hook = makeHook(first.observations[0]!.agentSessionId);
    const privateValue = "SENSITIVE_hook_payload";
    const input = new PassThrough();
    const output: string[] = [];
    const reading = readHerdrHooks(
      input,
      (frame) => connector.observeHook(frame),
      async (line) => {
        output.push(line);
      },
    );
    input.end(
      [
        JSON.stringify({ ...hook, raw: privateValue }),
        '{ "secret": "SENSITIVE_malformed"',
        JSON.stringify({ ...hook, raw: privateValue.repeat(20) }),
        JSON.stringify(makeHook(approved.pane_id)),
        JSON.stringify(makeHook(randomUUID())),
        JSON.stringify(hook),
        JSON.stringify(hook),
      ].join("\n") + "\n",
    );
    await reading;
    assert.deepEqual(
      output.map((line) => JSON.parse(line)),
      [
        { status: "invalid" },
        { status: "invalid" },
        { status: "invalid" },
        { status: "invalid" },
        { status: "unavailable" },
        { status: "accepted" },
        { status: "duplicate" },
      ],
    );
    assert.doesNotMatch(output.join("\n"), /SENSITIVE|credential|\/tmp\//);
    assert.equal(errors.mock.callCount(), 0);
    assert.equal(logs.mock.callCount(), 0);
    assert.ok(!JSON.stringify(submissions).includes(credential));

    // A hint cannot supply the state. An unchanged inventory has no new observation.
    inventory(await call(fake, 5, "agent.list"), [approved, excluded]);
    await until(() => clock.waits().includes(30_000));
    assert.equal(submissions.length, 3);
    assert.equal(submissions[2]!.kind, "heartbeat");
    assert.equal(await connector.observeHook(hook), "duplicate");

    const next = makeHook(first.observations[0]!.agentSessionId, "done");
    assert.equal(await connector.observeHook(next), "unavailable");
    assert.equal(submissions.length, 3);
    assert.equal(fake.calls.length, 6);
    clock.advance(5_000);
    assert.equal(await connector.observeHook(next), "accepted");
    inventory(await call(fake, 6, "agent.list"), [
      { ...approved, agent_status: "blocked" },
      excluded,
    ]);
    await until(() => submissions[4]?.kind === "observations");
    const observed = submissions[4]!;
    assert.equal(submissions[3]!.kind, "heartbeat");
    assert.equal(observed.kind, "observations");
    assert.deepEqual(
      observed.observations.map(({ agentSessionId, status }) => ({ agentSessionId, status })),
      [{ agentSessionId: hook.agentSessionId, status: "blocked" }],
    );
    assert.doesNotMatch(JSON.stringify(submissions), /SENSITIVE|agent_observed/);

    lifecycle.socket.destroy();
    await until(() => connector.health === "confirmation-required");
    assert.equal(await connector.observeHook(next), "unavailable");
    connector.approve(selection);
    clock.advance(5_000);
    await connector.start();
    const resumed = await baseline(fake, 7);
    await until(() => submissions[6]?.kind === "heartbeat");
    const replacement = submissions[5]!;
    assert.equal(replacement.kind, "baseline");
    assert.equal(replacement.gapBeforeBaseline, true);
    assert.notEqual(replacement.observations[0]!.agentSessionId, hook.agentSessionId);
    assert.equal(await connector.observeHook(next), "unavailable");

    const current = makeHook(replacement.observations[0]!.agentSessionId);
    intakeStatus = 403;
    const denied = connector.observeHook(current);
    assert.equal(
      await connector.observeHook(makeHook(current.agentSessionId, "idle")),
      "unavailable",
    );
    assert.equal(await denied, "unavailable");
    assert.equal(submissions[7]!.kind, "heartbeat");
    intakeStatus = 204;
    clock.advance(5_000);
    assert.equal(
      await connector.observeHook(makeHook(current.agentSessionId, "idle")),
      "unavailable",
    );
    assert.equal(
      await connector.observeHook(
        makeHook(current.agentSessionId, replacement.observations[0]!.status),
      ),
      "unavailable",
    );
    assert.equal(submissions.length, 8);
    assert.equal(fake.calls.length, 12);
    connector.stop();
    update(resumed.status);
    assert.equal(await connector.observeHook(current), "off");
    assert.deepEqual(connector.pending(), []);
    assert.equal(fake.calls.length, 12);
  },
);

test(
  "local stop finishes and releases the endpoint after an HTTPS observation upgrade",
  { skip, timeout: 30_000 },
  async (t) => {
    const fake = await fakeHerdr(t);
    const stateDir = join(dirname(fake.endpoint), "upgrade-state");
    const deviceId = randomUUID();
    const credential = `herdr1.${deviceId}.${"A".repeat(43)}`;
    const submissions: HerdrSubmissionInput[] = [];
    let upgradeClosed = false;
    const { cert, origin } = await syntheticHttps(t, dirname(fake.endpoint), async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const submission = HerdrSubmissionInput.parse(JSON.parse(Buffer.concat(chunks).toString()));
      submissions.push(submission);
      if (submission.kind !== "observations") {
        res.writeHead(204).end();
        return;
      }
      req.socket.once("close", () => {
        upgradeClosed = true;
      });
      req.socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });
    const child = fork(
      fileURLToPath(new URL("./fixtures/herdr-delivery-process.ts", import.meta.url)),
      [stateDir, fake.endpoint, "--hooks"],
      {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { ...process.env, NODE_EXTRA_CA_CERTS: cert },
      },
    );
    t.after(() => {
      child.kill("SIGKILL");
    });
    const started = once(child, "message");
    child.send({ server: origin, deviceId, credential });
    assert.equal((await started)[0], "started");
    await baseline(fake);
    await until(() => submissions[1]?.kind === "heartbeat");
    const first = submissions[0]!;
    assert.equal(first.kind, "baseline");
    const accepted = once(child, "message");
    child.send({
      kind: "agent_observed",
      agentSessionId: first.observations[0]!.agentSessionId,
      status: "done",
    });
    assert.equal((await accepted)[0], "accepted");
    inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }, excluded]);
    await until(() => submissions[3]?.kind === "observations");
    await until(() => upgradeClosed);
    assert.throws(() => lockHerdrEndpoint(fake.endpoint), /HERDR_CONNECTOR_ACTIVE/);
    const stopped = once(child, "message");
    child.send("stop");
    assert.equal((await stopped)[0], "stopped");
    lockHerdrEndpoint(fake.endpoint)();
    await assert.rejects(readFile(join(stateDir, "queue.json")), { code: "ENOENT" });
  },
);

test(
  "hook stdout contains only JSON after denial and local stop",
  { skip, timeout: 30_000 },
  async (t) => {
    let intakeStatus = 204;
    const submissions = mockIntake(t, () => intakeStatus);
    const fake = await fakeHerdr(t);
    const deviceId = randomUUID();
    mockHerdrKeyring(t, `herdr1.${deviceId}.${"A".repeat(43)}`);
    const input = new PassThrough();
    const stdout = new PassThrough().setEncoding("utf8");
    const stderr = new PassThrough().setEncoding("utf8");
    let frames = "";
    let notices = "";
    stdout.on("data", (chunk: string) => {
      frames += chunk;
    });
    stderr.on("data", (chunk: string) => {
      notices += chunk;
    });
    const running = runHerdrCommand(
      [
        "run",
        "--server",
        "https://example.com",
        "--device",
        deviceId,
        "--state",
        join(dirname(fake.endpoint), "hook-state"),
        "--endpoint",
        fake.endpoint,
        "--scope",
        approved.workspace_id,
        "--hooks",
      ],
      (message) => {
        frames += message + "\n";
      },
      { input, stdout, stderr },
    );
    try {
      await baseline(fake);
      await until(() => submissions[1]?.kind === "heartbeat");
      const first = submissions[0]!;
      assert.equal(first.kind, "baseline");
      intakeStatus = 401;
      const hint = {
        kind: "agent_observed",
        agentSessionId: first.observations[0]!.agentSessionId,
      };
      input.write(JSON.stringify({ ...hint, status: "blocked" }) + "\n");
      await until(() => frames.includes("unavailable"));
      input.write(JSON.stringify({ ...hint, status: "idle" }) + "\n");
      await until(() => frames.split("\n").length === 3);
      assert.deepEqual(
        frames
          .trim()
          .split("\n")
          .map((frame) => JSON.parse(frame)),
        [{ status: "unavailable" }, { status: "unavailable" }],
      );
      assert.equal(fake.calls.length, 5);
    } finally {
      process.emit("SIGINT");
      await running;
    }
    assert.equal(
      notices,
      "Herdr uploads stopped for this run. Check the device enrollment and credential.\nHerdr collection stopped.\n",
    );
    assert.equal(frames.trim().split("\n").length, 2);
  },
);

for (const end of ["stop", "error"] as const) {
  test(
    `hook output stays at one frame until drain and cancels on ${end}`,
    { skip, timeout: 30_000 },
    async (t) => {
      mockIntake(t, () => 204);
      const fake = await fakeHerdr(t);
      const deviceId = randomUUID();
      mockHerdrKeyring(t, `herdr1.${deviceId}.${"A".repeat(43)}`);
      const input = new PassThrough();
      const stderr = new PassThrough().setEncoding("utf8");
      let notices = "";
      stderr.on("data", (chunk: string) => {
        notices += chunk;
      });
      let finishWrite: ((error?: Error) => void) | undefined;
      let writes = 0;
      const stdout = new Writable({
        highWaterMark: 16,
        write(_chunk, _encoding, done) {
          writes++;
          finishWrite = done;
        },
      });
      const running = runHerdrCommand(
        [
          "run",
          "--server",
          "https://example.com",
          "--device",
          deviceId,
          "--state",
          join(dirname(fake.endpoint), "stalled-hooks"),
          "--endpoint",
          fake.endpoint,
          "--scope",
          approved.workspace_id,
          "--hooks",
        ],
        () => assert.fail("Hook stdout must use JSON frames."),
        { input, stdout, stderr },
      );
      try {
        await baseline(fake);
        input.end("\n".repeat(10_000));
        await until(() => writes === 1);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(stdout.writableLength, Buffer.byteLength('{"status":"invalid"}\n'));
        finishWrite!();
        await until(() => writes === 2);
        assert.equal(stdout.writableLength, Buffer.byteLength('{"status":"invalid"}\n'));
        if (end === "error")
          finishWrite!(Object.assign(new Error("/synthetic/local/path"), { code: "EPIPE" }));
      } finally {
        if (end === "stop") process.emit("SIGINT");
        await running;
      }
      assert.equal(stdout.listenerCount("drain"), 0);
      assert.equal(stdout.destroyed, true);
      assert.equal(writes, 2);
      assert.equal(
        notices,
        end === "error" ? "The local Herdr output ended.\n" : "Herdr collection stopped.\n",
      );
      lockHerdrEndpoint(fake.endpoint)();
    },
  );
}

for (const end of ["stop", "collection error"] as const) {
  test(
    `the hook CLI exits after ${end} with a stalled stdout pipe`,
    { skip, timeout: 30_000 },
    async (t) => {
      const fake = await fakeHerdr(t);
      const directory = dirname(fake.endpoint);
      const deviceId = randomUUID();
      let heartbeats = 0;
      const { cert, origin } = await syntheticHttps(t, directory, (req, res) => {
        req.setEncoding("utf8");
        let body = "";
        req.on("data", (chunk: string) => {
          body += chunk;
        });
        req.on("end", () => {
          if (HerdrSubmissionInput.parse(JSON.parse(body)).kind === "heartbeat") heartbeats++;
          res.writeHead(204).end();
        });
      });
      const child = fork(
        fileURLToPath(new URL("./workspace.ts", import.meta.url)),
        [
          "herdr",
          "run",
          "--server",
          origin,
          "--device",
          deviceId,
          "--state",
          join(directory, "child-state"),
          "--endpoint",
          fake.endpoint,
          "--scope",
          approved.workspace_id,
          "--hooks",
        ],
        {
          execArgv: [
            "--import",
            fileURLToPath(new URL("./fixtures/herdr-keyring-preload.ts", import.meta.url)),
          ],
          stdio: ["pipe", "pipe", "pipe", "ipc"],
          env: {
            ...process.env,
            NODE_EXTRA_CA_CERTS: cert,
            DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic-herdr-test",
            HERDR_TEST_CREDENTIAL: `herdr1.${deviceId}.${"A".repeat(43)}`,
          },
        },
      );
      t.after(() => {
        child.kill("SIGKILL");
        child.stdout?.destroy();
      });
      let notices = "";
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
        notices += chunk;
      });
      child.stdin!.on("error", () => {});

      const { status } = await baseline(fake);
      await until(() => heartbeats === 1);
      const stalled = once(child, "message", { signal: AbortSignal.timeout(2_000) });
      child.stdin!.write("\n".repeat(10_000));
      assert.equal((await stalled)[0], "stdout stalled");
      const exited = once(child, "exit", { signal: AbortSignal.timeout(2_000) });
      if (end === "stop") child.kill("SIGINT");
      else {
        update(status);
        reply(await call(fake, 5, "agent.list"), { type: "invalid" });
      }
      assert.deepEqual(await exited, [end === "stop" ? 0 : 1, null]);
      await until(
        () =>
          notices ===
          (end === "stop"
            ? "Herdr collection stopped.\n"
            : "Herdr collection ended with an error.\n"),
      );
      lockHerdrEndpoint(fake.endpoint)();
    },
  );
}

test(
  "HTTPS intake rejects close, timeout and local abort without a response",
  { skip, timeout: 30_000 },
  async (t) => {
    const fake = await fakeHerdr(t);
    let onRequest = () => {};
    const { cert, origin } = await syntheticHttps(t, dirname(fake.endpoint), (req) => {
      if (req.url === "/close") req.socket.destroy();
      onRequest();
    });
    const authority = getCACertificates("default");
    setDefaultCACertificates([...authority, await readFile(cert, "utf8")]);
    t.after(() => setDefaultCACertificates(authority));
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 5_000);
      return timeout(250);
    });
    for (const path of ["/close", "/timeout", "/abort"]) {
      const cancel = new AbortController();
      onRequest = () => {
        if (path === "/abort") cancel.abort();
      };
      await assert.rejects(
        postAcknowledgment(new URL(path, origin), "synthetic", "{}", cancel.signal),
        { message: "HERDR_INTAKE_UNAVAILABLE" },
      );
    }
  },
);

type UploadFault = "offline" | "held" | "5xx" | "reset" | "revoked";

async function faultIntake(t: TestContext, directory: string) {
  let fault: UploadFault | undefined;
  const received: HerdrSubmissionInput[] = [];
  const receipts = new Map<string, HerdrSubmissionInput>();
  const held: ServerResponse[] = [];
  const { cert, origin, server } = await syntheticHttps(t, directory, (req, res) => {
    req.setEncoding("utf8");
    let body = "";
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      const submission = HerdrSubmissionInput.parse(JSON.parse(body));
      received.push(submission);
      if (fault === "revoked") return res.writeHead(401).end();

      // Model a committed receipt even if the response is lost.
      const previous = receipts.get(submission.submissionId);
      if (previous) assert.deepEqual(submission, previous);
      else receipts.set(submission.submissionId, submission);
      if (fault === "held") held.push(res);
      else if (fault === "reset") res.destroy();
      else res.writeHead(fault === "5xx" ? 503 : 204).end();
    });
  });
  return {
    cert,
    origin,
    received,
    receipts,
    held,
    setFault: async (value?: UploadFault) => {
      if (value === "offline" && server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        });
      } else if (value !== "offline" && !server.listening) {
        const listening = once(server, "listening");
        server.listen(Number(new URL(origin).port), "127.0.0.1");
        await listening;
      }
      fault = value;
    },
  };
}

function assertReceiptOrder(receipts: Iterable<HerdrSubmissionInput>) {
  let stream: string | undefined;
  let sequence = 0;
  let order = 0;
  let baselineTime = "";
  const streams = new Set<string>();
  const observationIds = new Set<string>();
  for (const receipt of receipts) {
    if (receipt.kind === "baseline") {
      assert.ok(!streams.has(receipt.streamId));
      assert.ok(receipt.sentAt > baselineTime);
      streams.add(receipt.streamId);
      baselineTime = receipt.sentAt;
      stream = receipt.streamId;
      sequence = 0;
      order = 0;
    }
    assert.equal(receipt.streamId, stream);
    assert.equal(receipt.sequence, sequence++);
    if ("observations" in receipt) {
      for (const observation of receipt.observations) {
        assert.ok(observation.order > order);
        assert.ok(!observationIds.has(observation.observationId));
        order = observation.order;
        observationIds.add(observation.observationId);
      }
    }
  }
}

function assertFreshFaultBaseline(baseline: Extract<HerdrSubmissionInput, { kind: "baseline" }>) {
  assert.equal(baseline.observations.length, 1);
  const observation = baseline.observations[0]!;
  assert.deepEqual(baseline.observations, [
    {
      provider: "herdr",
      agentType: approved!.agent,
      status: approved!.agent_status,
      agentSessionId: observation.agentSessionId,
      observationId: observation.observationId,
      observedAt: baseline.sentAt,
      order: 1,
    },
  ]);
}

function assertFaultDoneChange(
  change: Extract<HerdrSubmissionInput, { kind: "observations" }>,
  baseline: Extract<HerdrSubmissionInput, { kind: "baseline" }>,
) {
  assert.equal(change.streamId, baseline.streamId);
  assert.equal(change.sequence, 2);
  assert.deepEqual(
    change.observations.map(({ provider, agentSessionId, agentType, status }) => ({
      provider,
      agentSessionId,
      agentType,
      status,
    })),
    [
      {
        provider: "herdr",
        agentSessionId: baseline.observations[0]!.agentSessionId,
        agentType: approved!.agent,
        status: "done",
      },
    ],
  );
}

const stopNotice = "Herdr collection stopped.\n";
const blockedNotice =
  "Herdr uploads stopped for this run. Check the device enrollment and credential.\n";

async function setupFaultCli(t: TestContext) {
  const fake = await fakeHerdr(t);
  const directory = dirname(fake.endpoint);
  const stateDir = join(directory, "fault-state");
  const intake = await faultIntake(t, directory);
  const deviceId = randomUUID();
  let now = Date.parse("2026-03-01T10:00:00Z");

  const noTemporaryFiles = async () => {
    assert.ok(!(await readdir(stateDir)).some((name) => name.startsWith("temp-")));
  };
  const checkQueue = async () => {
    const queue = JSON.parse(await readFile(join(stateDir, "queue.json"), "utf8")) as {
      nextOrder: number;
      records: HerdrRecord[];
    };
    const state = new HerdrLocalState(stateDir, () => now);
    assert.deepEqual(state.queue(state.approval()!), queue.records);
    let last = 0;
    for (const record of queue.records) {
      assert.ok(record.order > last);
      last = record.order;
    }
    assert.ok(queue.nextOrder > last);
    await noTemporaryFiles();
    return queue;
  };

  const run = () => {
    const child = fork(
      fileURLToPath(new URL("./workspace.ts", import.meta.url)),
      [
        "herdr",
        "run",
        "--server",
        intake.origin,
        "--device",
        deviceId,
        "--state",
        stateDir,
        "--endpoint",
        fake.endpoint,
        "--scope",
        approved!.workspace_id,
        "--hooks",
      ],
      {
        execArgv: [
          "--import",
          fileURLToPath(new URL("./fixtures/herdr-keyring-preload.ts", import.meta.url)),
          "--import",
          fileURLToPath(new URL("./fixtures/herdr-clock-preload.ts", import.meta.url)),
        ],
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        env: {
          PATH: process.env.PATH,
          NODE_EXTRA_CA_CERTS: intake.cert,
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic-herdr-test",
          HERDR_TEST_CREDENTIAL: `herdr1.${deviceId}.${"A".repeat(43)}`,
          HERDR_TEST_TIME: String(now),
        },
      },
    );
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    });
    let waits: number[] = [];
    let notices = "";
    let frames = "";
    child.on("message", (message: { waits: number[] }) => {
      if (Array.isArray(message.waits)) waits = message.waits;
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      notices += chunk;
    });
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      frames += chunk;
    });
    child.stdin!.on("error", () => {});

    return {
      waits: () => waits,
      notices: () => notices,
      frames: () => frames,
      hint: (agentSessionId: string) => {
        child.stdin!.write(
          JSON.stringify({ kind: "agent_observed", agentSessionId, status: "idle" }) + "\n",
        );
      },
      advance: async (ms: number) => {
        await until(() => waits.includes(ms));
        waits = [];
        now += ms;
        child.send(ms);
      },
      crash: async () => {
        assert.ok(child.kill("SIGKILL"));
        assert.deepEqual(await exited, [null, "SIGKILL"]);
      },
      stop: async (expected = stopNotice) => {
        const calls = fake.calls.length;
        const requests = intake.received.length;
        assert.ok(child.kill("SIGINT"));
        await until(() => child.exitCode !== null || child.signalCode !== null);
        assert.deepEqual(await exited, [0, null]);
        await until(() => notices === expected);
        assert.equal(fake.calls.length, calls);
        assert.equal(intake.received.length, requests);
        await assert.rejects(readFile(join(stateDir, "queue.json")), { code: "ENOENT" });
        await noTemporaryFiles();
        assert.deepEqual(JSON.parse(await readFile(join(stateDir, "consent.json"), "utf8")), {
          stopped: true,
          interrupted: true,
        });
      },
    };
  };
  return { fake, intake, run, checkQueue };
}

for (const scenario of [
  "offline from start",
  "offline with queued observations",
  "in-flight observation",
  "5xx",
  "reset",
  "revoked",
] as const) {
  test(`the CLI stops and restarts after ${scenario}`, { skip, timeout: 30_000 }, async (t) => {
    const { fake, intake, run, checkQueue } = await setupFaultCli(t);
    const fromStart = scenario === "offline from start";
    if (fromStart) await intake.setFault("offline");
    const cli = run();
    const { status } = await baseline(fake);
    let pending: Awaited<ReturnType<typeof checkQueue>>;

    if (fromStart) {
      await until(() => cli.waits().includes(250));
      assert.equal(intake.received.length, 0);
      assert.equal(intake.receipts.size, 0);
      pending = await checkQueue();
      assert.equal(pending.records.length, 1);
    } else {
      await until(() => cli.waits().includes(30_000));
      assert.deepEqual(
        intake.received.map(({ kind }) => kind),
        ["baseline", "heartbeat"],
      );
      const empty = await checkQueue();
      assert.deepEqual(empty.records, []);
      await intake.setFault(
        scenario === "offline with queued observations"
          ? "offline"
          : scenario === "in-flight observation"
            ? "held"
            : scenario,
      );
      update(status);
      inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }]);
      if (scenario === "offline with queued observations") {
        await until(() => cli.waits().includes(250));
        assert.equal(intake.received.length, 2);
        assert.equal(intake.receipts.size, 2);
      } else {
        await until(() => intake.received.length === 3);
      }
      pending = await checkQueue();
      assert.equal(pending.records.length, 1);
      assert.equal(pending.records[0]!.order, empty.nextOrder);
      const lost = intake.received[2];
      if (scenario !== "offline with queued observations") {
        assert.equal(lost?.kind, "observations");
        assert.deepEqual(lost.observations, pending.records);
      }

      if (scenario === "5xx" || scenario === "reset") {
        assert.equal(lost?.kind, "observations");
        await cli.advance(250);
        await cli.advance(500);
        await until(() => cli.waits().includes(30_000));
        assert.deepEqual(intake.received.slice(2), [lost, lost, lost]);
        assert.equal(intake.receipts.size, 3);
        assert.deepEqual(await checkQueue(), pending);

        await intake.setFault();
        await cli.advance(30_000);
        inventory(await call(fake, 6, "agent.list"), [{ ...approved, agent_status: "done" }]);
        await until(() => cli.waits().includes(30_000) && intake.received.length === 7);
        const recovered = intake.received[5]!;
        assert.equal(recovered.kind, "baseline");
        assert.equal(recovered.gapBeforeBaseline, true);
        assert.notEqual(recovered.streamId, lost.streamId);
        assert.equal(recovered.observations[0]!.status, "done");
        assert.deepEqual((await checkQueue()).records, []);
      } else if (scenario === "revoked") {
        assert.equal(lost?.kind, "observations");
        await until(() => cli.notices() === blockedNotice && cli.waits().includes(30_000));
        cli.hint(lost.observations[0]!.agentSessionId);
        await until(() => cli.frames() === '{"status":"unavailable"}\n');
        await cli.advance(30_000);
        inventory(await call(fake, 6, "agent.list"), [{ ...approved, agent_status: "blocked" }]);
        await until(() => cli.waits().includes(30_000));
        assert.equal(intake.received.length, 3);
        const queued = await checkQueue();
        assert.deepEqual(queued.records.slice(0, 1), pending.records);
        assert.ok(queued.nextOrder > pending.nextOrder);
      } else if (scenario === "in-flight observation") {
        assert.equal(intake.held.length, 1);
        assert.equal(intake.held[0]!.writableEnded, false);
        assert.equal(intake.receipts.size, 3);
        await until(() => cli.waits().includes(5_000));
        assert.equal(intake.held[0]!.destroyed, false);
      }
    }

    await cli.stop(scenario === "revoked" ? blockedNotice + stopNotice : stopNotice);
    if (scenario === "in-flight observation") {
      const response = intake.held[0]!;
      await until(() => response.destroyed);
    }
    assertReceiptOrder(intake.receipts.values());

    const oldRequests = intake.received.length;
    const oldReceipts = intake.receipts.size;
    const previousIds = new Set(pending.records.map(({ observationId }) => observationId));
    if (scenario !== "revoked") await intake.setFault();
    const start = fake.calls.length;
    const restarted = run();
    await call(fake, start, "ping");
    const beforeBaseline = await checkQueue();
    assert.deepEqual(
      beforeBaseline.records.map((record) => "kind" in record && record.kind),
      ["gap"],
    );
    const next = await baseline(fake, start);
    await until(() => restarted.waits().includes(30_000));
    const fresh = intake.received[oldRequests]!;
    assert.equal(fresh.kind, "baseline");
    assert.equal(fresh.gapBeforeBaseline, true);
    assertFreshFaultBaseline(fresh);
    assert.ok(
      intake.received.slice(0, oldRequests).every(({ streamId }) => streamId !== fresh.streamId),
    );
    assert.ok(fresh.observations.every(({ observationId }) => !previousIds.has(observationId)));
    if (scenario === "revoked") {
      await until(() => restarted.notices() === blockedNotice);
      assert.equal(intake.received.length, oldRequests + 1);
      assert.equal(intake.receipts.size, oldReceipts);
    } else {
      assert.equal(intake.received.length, oldRequests + 2);
      assert.equal(intake.receipts.size, oldReceipts + 2);
      const empty = await checkQueue();
      assert.deepEqual(empty.records, []);
      update(next.status);
      inventory(await call(fake, fake.calls.length, "agent.list"), [
        { ...approved, agent_status: "done" },
      ]);
      await until(() => intake.received.length === oldRequests + 3);
      await until(() => restarted.waits().includes(30_000));
      const change = intake.received.at(-1)!;
      assert.equal(change.kind, "observations");
      assertFaultDoneChange(change, fresh);
      assert.equal(change.observations[0]!.order, empty.nextOrder);
      assert.ok(change.observations.every(({ observationId }) => !previousIds.has(observationId)));
      assert.deepEqual((await checkQueue()).records, []);
    }
    assertReceiptOrder(intake.receipts.values());
    await restarted.stop(scenario === "revoked" ? blockedNotice + stopNotice : stopNotice);
  });
}

for (const fault of ["5xx", "reset"] as const) {
  test(
    `a process crash after an ambiguous ${fault} response preserves the queue until restart`,
    { skip, timeout: 30_000 },
    async (t) => {
      const { fake, intake, run, checkQueue } = await setupFaultCli(t);
      const cli = run();
      const { status } = await baseline(fake);
      await until(() => cli.waits().includes(30_000));
      await intake.setFault(fault);
      update(status);
      inventory(await call(fake, 5, "agent.list"), [{ ...approved, agent_status: "done" }]);
      await until(() => cli.waits().includes(250));
      const submission = intake.received[2]!;
      assert.equal(submission.kind, "observations");
      const pending = await checkQueue();
      assert.deepEqual(pending.records, submission.observations);
      assert.equal(intake.receipts.size, 3);
      await cli.crash();
      assert.deepEqual(await checkQueue(), pending);

      await intake.setFault();
      const restarted = run();
      await call(fake, 6, "ping");
      const beforeBaseline = await checkQueue();
      assert.deepEqual(beforeBaseline.records.slice(0, -1), pending.records);
      assert.equal(beforeBaseline.records.at(-1)?.order, pending.nextOrder);
      const gap = beforeBaseline.records.at(-1)!;
      assert.ok("kind" in gap && gap.kind === "gap");
      const next = await baseline(fake, 6);
      await until(() => restarted.waits().includes(30_000));
      const fresh = intake.received[3]!;
      assert.equal(fresh.kind, "baseline");
      assert.equal(fresh.gapBeforeBaseline, true);
      assertFreshFaultBaseline(fresh);
      assert.notEqual(fresh.streamId, submission.streamId);
      assert.equal(intake.receipts.size, 5);
      const queue = await checkQueue();
      assert.deepEqual(queue.records, []);
      assert.ok(queue.nextOrder > pending.nextOrder);
      update(next.status);
      inventory(await call(fake, 11, "agent.list"), [{ ...approved, agent_status: "done" }]);
      await until(() => intake.received.length === 6 && restarted.waits().includes(30_000));
      const change = intake.received[5]!;
      assert.equal(change.kind, "observations");
      assertFaultDoneChange(change, fresh);
      assert.equal(change.observations[0]!.order, queue.nextOrder);
      assertReceiptOrder(intake.receipts.values());
      await restarted.stop();
    },
  );
}

test("the documented hook example is one valid frame", async () => {
  const guide = await readFile(new URL("../../../docs/v0.7-herdr.md", import.meta.url), "utf8");
  const hooks = guide.slice(guide.indexOf("Add `--hooks`"));
  const example = hooks.match(/```[^\n]*\n([\s\S]*?)\n```/)?.[1];
  assert.ok(example && !example.includes("\n"));
  assert.ok(Buffer.byteLength(example) <= 256);
  assert.ok(parseLocalObservation(JSON.parse(example)));
});
