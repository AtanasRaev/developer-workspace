import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  agent,
  address,
  CORE_ID,
  foreground,
  temporaryRuntime,
  PLANTED,
} from "./fixtures/herdr-core-server.ts";
import { readCoreTerminals } from "./herdr-core-contract.ts";
import { processStart } from "./herdr-core-ipc.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { Sessions, bindingFor, bootIdentity, sessionStatus } from "./herdr-sessions.ts";

async function setup(t: TestContext) {
  const { runtime, endpoint } = await temporaryRuntime(t);
  const state = new HerdrLocalState(runtime, Date.now, {}, "herdr-core");
  const approval = state.approve({ endpoint, scope: "session" });
  const binding = bindingFor("https://example.com", randomUUID());
  const expected = Sessions.approve(state, binding, "herdr-core");
  const load = (boot: string | null = "boot") =>
    new Sessions(state, binding, "herdr-core", expected, boot);
  const file = join(runtime, "sessions.json");
  const list = (sessions: Sessions, terminals: unknown[], start = "10", coreId = CORE_ID) => {
    sessions.startInventory();
    return readCoreTerminals(
      { terminals, hidden_finished: 0 },
      {
        key: sessions.key,
        coreId,
        owners: sessions.owners,
        processStart: () => start,
        finished: (s) => sessions.finish(s),
      },
    ).readings.map((r) => ({
      ...sessions.identify(r),
      agentType: r.agentType,
      status: r.status,
      provider: "herdr-core" as const,
    }));
  };
  function stage(sessions: Sessions, rows: ReturnType<typeof list>) {
    const sentAt = new Date().toISOString();
    const { after, endedSessionIds } = sessions.plan();
    const body = JSON.stringify({
      version: 1,
      kind: "baseline",
      submissionId: randomUUID(),
      streamId: randomUUID(),
      sentAt,
      sequence: 0,
      gapBeforeBaseline: false,
      durableSessions: true,
      endedSessionIds,
      observations: rows.map((r, i) => ({
        ...r,
        observedAt: sentAt,
        order: i + 1,
        observationId: randomUUID(),
      })),
    });
    sessions.stage(approval, body, after);
    return body;
  }
  return { file, expected, state, binding, load, approval, list, stage };
}
test("only complete matching process proof survives a restart and an ambiguous send", async (t) => {
  const { load, file, list, approval, stage } = await setup(t);
  assert.ok(bootIdentity());
  const start = processStart(process.pid)!;
  assert.ok(start);
  const session = load();
  const row = agent("t2", "working", "codex", process.pid);
  const first = list(session, [row], start);
  const { slotId, agentSessionId } = first[0]!;
  assert.equal(
    slotId,
    createHmac("sha256", session.key)
      .update(JSON.stringify([CORE_ID, "t2"]))
      .digest("hex"),
  );
  const bytes = stage(session, first);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(file, "utf8").includes(PLANTED));
  assert.equal(load().pending?.body, bytes);
  load().resolve(approval, true);
  assert.deepEqual(list(load(), [row], start), first);
  for (const [book, other, time] of [
    [load("restart"), row, start],
    [load(null), row, start],
    [load(), row, start + "1"],
    [load(), agent("t2", "working", "pi", process.pid), start],
    [load(), agent("t2", "working", "codex", process.pid + 1), start],
    [load(), { ...row, foreground: { ...foreground(process.pid), name: "docker" } }, start],
    [load(), { ...row, foreground: null }, start],
  ] as const) {
    const next = list(book, [other], time)[0]!;
    assert.equal(next.slotId, slotId);
    assert.notEqual(next.agentSessionId, agentSessionId);
    assert.deepEqual(book.plan().endedSessionIds, [agentSessionId]);
  }
  assert.notEqual(list(load(), [row], start, "another")[0]!.slotId, slotId);
  assert.deepEqual(load("new boot").plan().endedSessionIds, [agentSessionId]);
  const local = load();
  const unknown = {
    slot: local.terminal(PLANTED),
    agentType: "codex" as const,
    session: null,
    since: new Date().toISOString(),
  };
  assert.equal(
    unknown.slot,
    createHmac("sha256", local.key)
      .update(JSON.stringify([PLANTED]))
      .digest("hex"),
  );
  const a = local.identify(unknown);
  assert.throws(() => local.identify(unknown), /Duplicate/);
  local.startInventory();
  assert.notEqual(local.identify(unknown).agentSessionId, a.agentSessionId);
});
test("absence alone keeps the slot, exits cover accepted runs only", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const first = list(book, [agent("t1"), agent("t2")]);
  stage(book, first);
  book.resolve(approval, true);
  list(book, [agent("t3")]);
  list(book, [{ address: "t3", state: "finished" }]);
  assert.deepEqual(book.plan().endedSessionIds, []);
  assert.equal(book.plan().after.open.length, 2);
  const present = list(book, [{ address: "t1", state: "finished" }, agent("t2")]);
  assert.equal(book.plan().endedSessionIds.length, 1);
  assert.ok(first.some((r) => r.agentSessionId === present[0]!.agentSessionId));
  stage(book, present);
  book.resolve(approval, true);
  assert.equal(load().plan().after.open.length, 1);
});
test("an exit during an outage cannot end the next run in the same slot", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const first = list(book, [agent("t1")]);
  stage(book, first);
  book.resolve(approval, true);
  list(book, [{ address: "t1", state: "finished" }]);
  const next = list(book, [agent("t1")]);
  assert.notDeepEqual(next, first);
  stage(book, next);
  book.resolve(approval, true);
  assert.deepEqual(list(book, [agent("t1")]), next);
  assert.deepEqual(book.plan().endedSessionIds, []);
});
test("a restart remembers the time of the latest report before an incremental upload", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const row = agent("t1");
  stage(book, list(book, [row]));
  book.resolve(approval, true);
  list(book, [{ ...row, status_ms: Number(row.status_ms) + 1 }]);
  book.stage(approval, JSON.stringify({ kind: "observations" }));
  assert.deepEqual(load().owners, book.owners);
});
test("damage, deletion or a different enrollment stops before the next write", async (t) => {
  const { load, expected, file, state, binding, approval } = await setup(t);
  const book = load();
  assert.equal(Sessions.approve(state, binding, "herdr-core"), expected);
  assert.throws(() => new Sessions(state, binding, "herdr", expected), /Enroll/);
  assert.throws(() => new Sessions(state, binding, "herdr-core", "wrong"), /Enroll/);
  assert.throws(() => Sessions.approve(state, "other", "herdr-core"), /Enroll/);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  for (const field of ["key", "open", "pending"]) {
    writeFileSync(file, JSON.stringify({ ...saved, data: { ...saved.data, [field]: PLANTED } }));
    assert.throws(() => load(), /Enroll/);
    assert.throws(() => sessionStatus(state), /Enroll/);
  }
  unlinkSync(file);
  assert.throws(() => load(), /Enroll/);
  assert.throws(() => book.mode(approval, "legacy"), /Enroll/);
});

test("the pin refuses automatic key replacement and an incomplete login resumes with the same key", async (t) => {
  const { load, file, state, expected, binding } = await setup(t);
  unlinkSync(join(file, "..", "sessions.pin"));
  assert.equal(Sessions.approve(state, binding, "herdr-core"), expected);
  unlinkSync(file);
  assert.throws(() => sessionStatus(state), /Enroll/);
  assert.throws(() => Sessions.approve(state, binding, "herdr-core"), /Enroll/);
  assert.throws(() => load(), /Enroll/);
});

test("256 present and 256 exits fit one receipt, a missing slot and the history limit both stop new runs", async (t) => {
  const { load, file, state, list, stage, approval } = await setup(t);
  const book = load();
  book.mode(approval, "durable");
  const terminals = Array.from({ length: 256 }, (_, i) => agent(address(i + 1)));
  stage(book, list(book, terminals));
  book.resolve(approval, true);
  assert.match(sessionStatus(state), /256/);
  list(book, [agent(address(257))]);
  assert.throws(() => book.plan(), /256/);
  const replacements = list(
    book,
    terminals.map((r) => ({ ...r, status: { app: "pi", state: "idle" } })),
  );
  assert.equal(book.plan().endedSessionIds.length, 256);
  const body = stage(book, replacements);
  assert.ok(Buffer.byteLength(body) <= 96 * 1024);
  book.resolve(approval, true);
  assert.throws(() => book.stage(approval, "x".repeat(96 * 1024 + 1)));
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.data.stored = 65536;
  saved.check = createHmac("sha256", book.key).update(JSON.stringify(saved.data)).digest("hex");
  writeFileSync(file, JSON.stringify(saved));
  assert.match(sessionStatus(state), /65,536/);
  const atLimit = load();
  list(atLimit, [{ ...terminals[0], status: { app: "pi", state: "working" } }]);
  assert.equal(atLimit.plan().after.stored, 65536);
  list(atLimit, [terminals[0]]);
  assert.throws(() => atLimit.plan(), /65,536/);
});
