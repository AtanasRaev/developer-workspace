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
import { proofLevel } from "./herdr-proof.ts";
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
  assert.equal(local.identify(unknown).agentSessionId, a.agentSessionId);
  local.interrupt();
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

test("only an attached client with the agent at the command position proves its run", () => {
  for (const [level, commands] of Object.entries({
    direct: [
      "docker compose --project-directory /invented/repo -f /invented/dev.yaml --env-file /invented/env exec -u dev -w /invented/repo app codex --sandbox read-only",
      "/usr/bin/docker compose -p demo --profile dev exec -T --index 2 x /bin/codex",
      "docker compose run --rm x codex",
      "docker compose --file=codex run --rm --no-deps -e TEST=1 x codex",
      "docker exec -it x codex",
      "docker exec -ti --user=dev -- x /opt/bin/codex",
      "docker --context dev exec -e codex x codex",
      "docker run --rm -it -v left:right image codex",
      "docker exec -- x codex -d",
      "docker compose exec -- x codex",
      "podman exec -it x codex",
      "podman run --name demo --rm demo /opt/codex",
      "nerdctl exec x codex",
      "nerdctl run --rm image codex",
    ],
    occupant: [
      "docker exec -it x bash",
      "docker exec -it x sh -c codex",
      "docker compose exec x env codex",
      "docker compose run -d x codex",
      "docker compose run --detach x codex",
      "docker compose run --detach=true x codex",
      "docker exec -itd x codex",
      "docker run --entrypoint codex image codex",
      "docker exec -e codex x bash",
      "docker exec --env=codex x /bin/sh",
      "docker exec --user codex x",
      "docker exec --user -d x codex",
      "docker exec x /bin/codex.sh",
      "docker exec x --env=/bin/codex",
      "docker-compose exec x codex",
      "env docker exec x codex",
      "sh -c codex",
      "bash /opt/start.sh codex",
      "/opt/start.sh codex",
      "docker exec codex sh",
      "docker compose -f codex exec x ./start.sh codex",
      "docker compose exec --not-known x codex",
      "docker exec -- -d x codex",
      "docker exec x -- codex",
      "docker compose run x node codex",
      "docker run -d image codex",
      "podman exec --detach x codex",
      "nerdctl compose exec x codex",
      "docker exec x claude",
      "docker exec x",
      "docker",
    ],
  }))
    for (const line of commands) {
      const argv = line.split(" ");
      assert.equal(proofLevel("codex", argv[0]!, argv, "1"), level, line);
    }
  assert.equal(proofLevel("claude", "docker", ["docker", "exec", "x", "claude"], "1"), "direct");
  assert.equal(
    proofLevel("unknown", "docker", ["docker", "exec", "x", "unknown"], "1"),
    "occupant",
  );
  assert.equal(proofLevel("codex", "docker", ["other", "exec", "x", "codex"], "1"), "occupant");
  assert.equal(proofLevel("codex", "other", ["docker", "exec", "x", "codex"], "1"), "occupant");
  assert.equal(proofLevel("codex", "docker", ["docker", "exec", "x", "codex"]), "occupant");
  assert.equal(proofLevel("codex", "codex", ["codex"], "1"), "process");
});

function container(command: string, pid = 21, app = "codex", option = PLANTED) {
  return {
    ...agent("t1", "working", app, pid),
    status_ms: 1000 + pid,
    foreground: {
      name: "docker",
      pid,
      argv: ["docker", "compose", "-f", option, "exec", "x", command, PLANTED],
    },
  };
}
test("a direct client survives connector restart, never client, boot, PID or app replacement", async (t) => {
  const { load, file, approval, list, stage } = await setup(t);
  const book = load();
  const first = list(book, [container("codex")]);
  stage(book, first);
  book.resolve(approval, true);
  assert.deepEqual(list(load(), [container("/opt/codex", 21, "codex", "different")]), first);
  assert.ok(!readFileSync(file, "utf8").includes(PLANTED));
  for (const [row, start, boot] of [
    [container("codex", 22), "10", "boot"],
    [{ ...container("codex"), status_ms: 2000 }, "11", "boot"],
    [container("codex"), "10", "reboot"],
    [container("claude", 21, "claude"), "10", "boot"],
    [container("bash"), "10", "boot"],
  ] as const) {
    const next = load(boot);
    assert.notEqual(list(next, [row], start)[0]!.agentSessionId, first[0]!.agentSessionId);
    assert.deepEqual(next.plan().endedSessionIds, [first[0]!.agentSessionId]);
  }
});

test("temporary runs last only through uninterrupted inventories with the same client and app", async (t) => {
  const { load, file, approval, list, stage } = await setup(t);
  const book = load();
  const row = container("bash");
  const first = list(book, [row]);
  stage(book, first);
  book.resolve(approval, true);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).data.open[0].proof, null);
  assert.ok(!readFileSync(file, "utf8").includes(PLANTED));
  for (let n = 0; n < 200; n++) {
    const r = { ...row, status: { state: n % 2 ? "blocked" : "working", app: "codex" } };
    assert.equal(
      list(book, n % 3 ? [r] : [r, agent("t2")]).find((a) => a.slotId === first[0]!.slotId)!
        .agentSessionId,
      first[0]!.agentSessionId,
    );
  }
  book.startInventory();
  book.retry(first[0]!.slotId);
  assert.deepEqual(list(book, [row]), first);
  assert.notDeepEqual(list(load(), [row]), first);
  let id = first[0]!.agentSessionId;
  function changed(r = row, start = "10") {
    const next = list(book, [r], start)[0]!.agentSessionId;
    assert.notEqual(next, id);
    id = next;
  }
  book.interrupt();
  changed();
  list(book, []);
  changed();
  list(book, [{ address: "t1", state: "finished" }]);
  changed();
  changed(container("bash", 23));
  changed(container("bash", 23), "11");
  changed(container("bash", 23, "pi"), "11");
  for (const unknown of [{ ...row, foreground: null }, container("codex", 21, "unknown-app")]) {
    const a = list(book, [unknown]);
    assert.deepEqual(list(book, [unknown]), a);
    assert.notDeepEqual(list(load(), [unknown]), a);
  }
});
