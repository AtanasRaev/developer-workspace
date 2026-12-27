import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  agent as report,
  address,
  CORE_ID,
  foreground,
  temporaryRuntime,
  PLANTED,
} from "./fixtures/herdr-core-server.ts";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { readCoreTerminals } from "./herdr-core-contract.ts";
import { classify } from "./herdr-proof.ts";
import { processStart } from "./herdr-core-ipc.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { Sessions, bindingFor, bootIdentity, sessionStatus } from "./herdr-sessions.ts";

function agent(slot: string, state = "working", app = "claude-code", pid = 101) {
  return { ...report(slot, state, app, pid), foreground: { ...foreground(pid), name: app } };
}
function accept(book: Sessions, approval: Parameters<Sessions["resolve"]>[0]) {
  book.resolve(approval, HerdrSubmissionInput.parse(JSON.parse(book.pending!.body)));
}
function proofLevel(...args: Parameters<typeof classify>) {
  return classify(...args).level;
}
function native(app = "codex", pid = process.pid, time = 1000, program = app) {
  return {
    ...agent("t2", "working", app, pid),
    status_ms: time,
    foreground: { ...foreground(pid), name: program, argv: [program, PLANTED] },
  };
}
const bootDigest = (name: string) => createHash("sha256").update(name).digest("base64url");
async function setup(t: TestContext) {
  const { runtime, endpoint } = await temporaryRuntime(t);
  const state = new HerdrLocalState(runtime, Date.now, {}, "herdr-core");
  const approval = state.approve({ endpoint, scope: "session" });
  const binding = bindingFor("https://example.com", randomUUID());
  const expected = Sessions.approve(state, binding, "herdr-core");
  const load = (boot: string | null = "boot") =>
    new Sessions(state, binding, "herdr-core", expected, boot && bootDigest(boot));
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
    )
      .readings.filter((r) => {
        if (!sessions.uncertain(r)) return true;
        sessions.retry(r.slot);
        return false;
      })
      .map((r) => ({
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
  const row = native();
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
  accept(load(), approval);
  assert.deepEqual(list(load(), [row], start), first);
  for (const [book, other, time] of [
    [load("restart"), row, start],

    [load(), native("codex", process.pid, 1001), start + "1"],
    [load(), native("pi"), start],
    [load(), native("codex", process.pid + 1, 1001), start],
    [load(), native("codex", process.pid, 1001, "docker"), start],
  ] as const) {
    const next = list(book, [other], time)[0]!;
    assert.equal(next.slotId, slotId);
    assert.notEqual(next.agentSessionId, agentSessionId);
    assert.deepEqual(book.plan().endedSessionIds, [agentSessionId]);
  }
  const unavailable = load(null);
  assert.deepEqual(list(unavailable, [row], start), []);
  assert.deepEqual(unavailable.plan().endedSessionIds, []);
  assert.equal(unavailable.plan().after.boot, bootDigest("boot"));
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
  accept(book, approval);
  list(book, [agent("t3")]);
  list(book, [{ address: "t3", state: "finished" }]);
  assert.deepEqual(book.plan().endedSessionIds, []);
  assert.equal(book.plan().after.open.length, 2);
  const present = list(book, [{ address: "t1", state: "finished" }, agent("t2")]);
  assert.equal(book.plan().endedSessionIds.length, 1);
  assert.ok(first.some((r) => r.agentSessionId === present[0]!.agentSessionId));
  stage(book, present);
  accept(book, approval);
  assert.equal(load().plan().after.open.length, 1);
});
test("an exit during an outage cannot end the next run in the same slot", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const first = list(book, [agent("t1")]);
  stage(book, first);
  accept(book, approval);
  list(book, [{ address: "t1", state: "finished" }]);
  const next = list(book, [agent("t1")]);
  assert.notDeepEqual(next, first);
  stage(book, next);
  accept(book, approval);
  assert.deepEqual(list(book, [agent("t1")]), next);
  assert.deepEqual(book.plan().endedSessionIds, []);
});
test("a restart remembers the time of the latest report before an incremental upload", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const row = native();
  stage(book, list(book, [row]));
  accept(book, approval);
  const [reading] = list(book, [{ ...row, status_ms: Number(row.status_ms) + 1 }]);
  const sentAt = new Date().toISOString();
  book.stage(
    approval,
    JSON.stringify({
      version: 1,
      kind: "observations",
      submissionId: randomUUID(),
      streamId: randomUUID(),
      sentAt,
      sequence: 2,
      observations: [{ ...reading, observedAt: sentAt, order: 1, observationId: randomUUID() }],
    }),
  );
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
  accept(book, approval);
  assert.match(sessionStatus(state), /256/);
  list(book, [agent(address(257))]);
  assert.throws(() => book.plan(), /256/);
  const replacements = list(
    book,
    terminals.map((_, i) => agent(address(i + 1), "idle", "pi")),
  );
  assert.equal(book.plan().endedSessionIds.length, 256);
  const body = stage(book, replacements);
  assert.ok(Buffer.byteLength(body) <= 96 * 1024);
  accept(book, approval);
  assert.throws(() => book.stage(approval, "x".repeat(96 * 1024 + 1)));
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.data.stored = 65536;
  saved.check = createHmac("sha256", book.key).update(JSON.stringify(saved.data)).digest("hex");
  writeFileSync(file, JSON.stringify(saved));
  assert.match(sessionStatus(state), /65,536/);
  const atLimit = load();
  list(atLimit, [agent(address(1), "working", "pi")]);
  assert.equal(atLimit.plan().after.stored, 65536);
  list(atLimit, [terminals[0]]);
  assert.throws(() => atLimit.plan(), /65,536/);
});

test("only an attached client with the agent at the command position proves its run", () => {
  for (const [level, commands] of Object.entries({
    direct: [
      "docker compose --project-directory /invented/repo -f /invented/dev.yaml --env-file /invented/env exec -u dev -w /invented/repo app codex --sandbox read-only",
      "/usr/bin/docker compose -p demo --profile dev exec -T --index 2 x /bin/codex",
      "docker exec -it x codex",
      "docker exec -ti --user=dev -- x /opt/bin/codex",
      "docker --context dev exec -e codex x codex",
      "docker exec -- x codex -d",
      "docker compose exec -- x codex",
      "podman exec -it x codex",
      "nerdctl exec x codex",
    ],
    process: ["codex", "/bin/codex", "node /bin/codex", "bun /bin/codex"],
    occupant: [
      "vim",
      "ssh box",
      "tmux attach",
      "python codex",
      "node helper.js codex",
      "bun --eval codex",
      "node --require=/bin/codex",
      "node /bin/codex.js",
      "claude",
      "docker run image codex",
      "docker compose run x codex",
      "podman run x codex",
      "nerdctl run x codex",
      "docker run --rm image codex",
      "docker compose run --rm x codex",
      "docker compose --file=codex run --rm --no-deps -e TEST=1 x codex",
      "docker run --rm -it -v left:right image codex",
      "podman run --name demo --rm demo /opt/codex",
      "nerdctl run --rm image codex",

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
  assert.equal(proofLevel("claude", "/usr/lib/claude-code/claude", ["other"], "1"), "process");
  assert.equal(proofLevel("claude", "other", ["/usr/lib/claude-code/claude"], "1"), "process");
  assert.equal(proofLevel("claude", "node", ["node", "/bin/claude-code"], "1"), "process");
  assert.equal(proofLevel("codex", "node", ["codex", "other"], "1"), "occupant");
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
  accept(book, approval);
  assert.deepEqual(list(load(), [container("/opt/codex", 21, "codex", "different")]), first);
  const stale = load();
  assert.deepEqual(list(stale, [container("bash")]), []);
  assert.deepEqual(stale.plan().endedSessionIds, []);
  assert.ok(!readFileSync(file, "utf8").includes(PLANTED));
  for (const [row, start, boot] of [
    [container("codex", 22), "10", "boot"],
    [{ ...container("codex"), status_ms: 2000 }, "11", "boot"],
    [container("codex"), "10", "reboot"],
    [container("claude", 21, "claude"), "10", "boot"],
    [{ ...container("bash"), status_ms: 2000 }, "10", "boot"],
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
  accept(book, approval);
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
  changed({ ...container("bash", 23), status_ms: 2000 }, "11");
  changed(container("bash", 23, "pi"), "11");
  for (const unknown of [container("codex", 21, "unknown-app")]) {
    const a = list(book, [unknown]);
    assert.deepEqual(list(book, [unknown]), a);
    assert.notDeepEqual(list(load(), [unknown]), a);
  }
});

test("complete proof keeps provisional IDs while the first baseline is pending", async (t) => {
  const { list, load, stage, approval } = await setup(t);
  const book = load();
  const rows = [native(), container("codex")];
  const initial = list(book, rows);
  stage(book, initial);
  for (const current of [book, load()]) {
    for (let n = 0; n < 4; n++) assert.deepEqual(list(current, rows), initial);
    assert.deepEqual(current.plan().endedSessionIds, []);
  }
  const more = [...rows, agent("t3")];
  const expanded = list(book, more);
  accept(book, approval);
  assert.deepEqual(list(book, more), expanded);
  assert.deepEqual(list(book, rows), initial);
});

test("same-PID exec needs a fresh report and a new identity for each known program", async (t) => {
  for (const [from, to] of [
    ["claude", "claude-code"],
    ["docker", "claude"],
    ["docker", "podman"],
    ["docker", "vim"],
    ["bash", "docker"],
    ["codex", "node"],
  ]) {
    const { list, load, stage, approval } = await setup(t);
    const book = load();
    const app = from === "codex" ? "codex" : "claude";
    const row = (name: string, time: number) => ({
      ...native(app, 42, time),
      foreground: {
        pid: 42,
        name,
        argv: [name, ...(name === "node" ? [app] : ["exec", "x", app]), PLANTED],
      },
    });
    const first = list(book, [row(from!, 1)]);
    stage(book, first);
    accept(book, approval);
    for (const current of [book, load()]) {
      assert.deepEqual(list(current, [row(to!, 1)]), []);
      assert.deepEqual(current.plan().endedSessionIds, []);
      assert.notEqual(list(current, [row(to!, 2)])[0]!.agentSessionId, first[0]!.agentSessionId);
      assert.deepEqual(current.plan().endedSessionIds, [first[0]!.agentSessionId]);
    }
  }
});

// Each row starts with one accepted run. A return follows an omitted terminal.
for (const level of ["a", "b", "c"] as const)
  for (const restart of [false, true])
    test(`next readings at level ${level}, ${restart ? "restarted" : "running"}`, async (t) => {
      const { list, load, stage, approval } = await setup(t);
      const row =
        level === "a"
          ? { ...native("codex", 21), address: "t1" }
          : container(level === "b" ? "codex" : "bash");
      const original = load();
      const first = list(original, [row]);
      stage(original, first);
      accept(original, approval);
      const id = first[0]!.agentSessionId;
      const same = restart && level === "c" ? "new" : "same";
      const shell = { ...row, foreground: { pid: 21, name: "bash", argv: ["bash", "-i"] } };
      for (const [event, rows, result] of [
        ["same", [row], same],
        ["missing foreground", [{ ...row, foreground: null }], "omit"],
        ["missing start", [row], "omit"],
        ["other foreground, old report", [shell], "omit"],
        ["other foreground, new report", [{ ...shell, status_ms: 2000 }], "new"],
        ["other app", [container("pi", 21, "pi")], "new"],
        ["finished", [{ address: "t1", state: "finished" }], "end"],
        ["terminal gone", [], "omit"],
        ["terminal back", [row], level === "c" ? "new" : "same"],
      ] as const) {
        const book = load();
        if (!restart) {
          // Model a live connector by accepting a fresh run in the same journal.
          const base = list(book, [row]);
          stage(book, base);
          accept(book, approval);
        }
        const before = book.plan().after.open[0]!.agentSessionId;
        if (restart) assert.equal(before, id);
        if (event === "terminal back") list(book, []);
        const next = list(book, [...rows], event === "missing start" ? "" : "10");
        assert.equal(next.length, Number(result === "new" || result === "same"), event);
        if (next.length) assert.equal(next[0]!.agentSessionId === before, result === "same", event);
        assert.deepEqual(
          book.plan().endedSessionIds,
          result === "end" || result === "new" ? [before] : [],
          event,
        );
        if (result === "omit" && event !== "terminal gone") {
          assert.equal(book.plan().after.open[0]!.agentSessionId, before);
          assert.equal(list(book, [row])[0]!.agentSessionId === before, same === "same", event);
        }
      }
    });

test("a first report waits for the visible process when its start is unavailable", async (t) => {
  const { load, list, approval } = await setup(t);
  const book = load();
  const blocked = { ...native("codex", 42, 2000), status: { state: "blocked", app: "codex" } };
  assert.deepEqual(list(book, [blocked], ""), []);
  book.rememberReports(approval);
  const shell = { ...blocked, foreground: { pid: 22, name: "bash", argv: ["bash", "-i"] } };
  for (const current of [book, load()]) {
    assert.deepEqual(list(current, [shell]), []);
    assert.deepEqual(
      list(current, [{ ...shell, foreground: { ...shell.foreground, pid: 42 } }]),
      [],
    );
    assert.deepEqual(list(current, [native("codex", 43, 2000)]), []);
    assert.deepEqual(list(current, [{ ...blocked, status_ms: 1999 }]), []);
    assert.deepEqual(current.plan().after.open, []);
    assert.equal(list(current, [blocked])[0]?.status, "blocked");
    assert.equal(list(current, [{ ...shell, status_ms: 2001 }]).length, 1);
  }
});

for (const previous of ["no foreground", "Bash without proof", "Bash with proof"]) {
  test(`a new report waits for Codex after ${previous}`, async (t) => {
    const { load, list, approval, stage } = await setup(t);
    const book = load();
    const bash = { pid: 11, name: "bash", argv: ["bash", "-i"] };
    const row = { ...native(), foreground: previous === "no foreground" ? null : bash };
    const first = list(book, [row], previous === "Bash with proof" ? "10" : "");
    assert.equal(first.length, Number(previous === "Bash with proof"));
    stage(book, first);
    accept(book, approval);
    const blocked = { ...native("codex", 12, 2000), status: { state: "blocked", app: "codex" } };
    assert.deepEqual(list(book, [blocked], ""), []);
    assert.deepEqual(list(book, [{ ...blocked, foreground: bash }]), []);
    const next = list(book, [blocked]);
    assert.equal(next.length, 1);
    assert.equal(next[0]!.agentType, "codex");
    assert.equal(next[0]!.status, "blocked");
    assert.notEqual(next[0]!.agentSessionId, first[0]?.agentSessionId);
  });
}

test("a slow lookup reserves the new report and restores the same run with matching proof", async (t) => {
  for (const program of ["codex", PLANTED]) {
    const { load, list, approval, stage, file } = await setup(t);
    const book = load();
    const row = native("codex", 12, 1000, program);
    const first = list(book, [row]);
    stage(book, first);
    accept(book, approval);
    const owner = [...book.owners.values()][0]!.session;
    const blocked = { ...row, status_ms: 2000, status: { state: "blocked", app: "codex" } };
    assert.deepEqual(list(book, [blocked], ""), []);
    book.rememberReports(approval);
    assert.notEqual([...book.owners.values()][0]!.session, owner);
    assert.doesNotMatch(readFileSync(file, "utf8"), /PLANTED/);
    const expected = [{ ...first[0], status: "blocked" }];
    assert.deepEqual(list(book, [blocked]), expected);
    assert.deepEqual(list(load(), [blocked]), program === "codex" ? expected : []);
    const changed = { ...row, status_ms: 3000 };
    assert.deepEqual(list(book, [changed], ""), []);
    assert.notEqual(list(book, [changed], "11")[0]!.agentSessionId, first[0]!.agentSessionId);
  }
});

test("a new report replaces the private name and PID while the start time is missing", async (t) => {
  const { load, list } = await setup(t);
  const book = load();
  const first = native("codex", 12, 1000, PLANTED);
  const next = native("codex", 12, 2000, PLANTED + "other");
  assert.deepEqual(list(book, [first], ""), []);
  assert.deepEqual(list(book, [next], ""), []);
  assert.deepEqual(list(book, [{ ...first, status_ms: 2000 }]), []);
  const [accepted] = list(book, [next]);
  assert.ok(accepted);
  const other = native("codex", 13, 3000, next.foreground.name);
  assert.deepEqual(list(book, [other], ""), []);
  const [back] = list(book, [{ ...next, status_ms: 4000 }]);
  assert.notEqual(back!.agentSessionId, accepted.agentSessionId);
});

test("a first report without a foreground requires a new report", async (t) => {
  const { load, list, approval } = await setup(t);
  const book = load();
  const row = native();
  assert.deepEqual(list(book, [{ ...row, foreground: null }]), []);
  book.rememberReports(approval);
  const restarted = load();
  assert.deepEqual(list(restarted, [row]), []);
  assert.equal(list(restarted, [{ ...row, status_ms: 1001 }]).length, 1);
});

test("a slow start lookup compares private names only in memory", async (t) => {
  const { load, list, approval, file } = await setup(t);
  const book = load();
  const row = native("codex", 42, 1000, PLANTED);
  assert.deepEqual(list(book, [row], ""), []);
  book.rememberReports(approval);
  assert.doesNotMatch(readFileSync(file, "utf8"), /PLANTED/);
  assert.deepEqual(list(load(), [row]), []);
  assert.deepEqual(list(book, [native("codex", 42, 1000, PLANTED + "other")]), []);
  assert.equal(list(book, [row]).length, 1);
});

test("a fresh report without a foreground excludes the previous owner and Bash", async (t) => {
  for (const row of [{ ...native(), address: "t1" }, container("codex"), container("bash")]) {
    const { load, list, stage, approval } = await setup(t);
    const book = load();
    const first = list(book, [row]);
    stage(book, first);
    accept(book, approval);
    const blocked = { ...row, status_ms: 2000, status: { state: "blocked", app: "codex" } };
    assert.deepEqual(list(book, [{ ...blocked, foreground: null }]), []);
    book.rememberReports(approval);
    for (const current of [book, load()]) {
      assert.deepEqual(list(current, [blocked]), []);
      const shell = { ...blocked, foreground: { pid: 22, name: "bash", argv: ["bash", "-i"] } };
      assert.deepEqual(list(current, [shell]), []);
      assert.deepEqual(current.plan().endedSessionIds, []);
      assert.equal(list(current, [{ ...shell, status_ms: 2001 }]).length, 1);
    }
  }
});

test("the journal preserves newer report ownership during a pending baseline without changing the saved bytes", async (t) => {
  for (const row of [{ ...native(), address: "t1" }, container("codex"), container("bash")]) {
    const { load, list, approval, stage } = await setup(t);
    const book = load();
    const first = list(book, [row]);
    const body = stage(book, first);
    const missing = { ...row, status_ms: 2000, foreground: null };
    assert.deepEqual(list(book, [missing]), []);
    book.rememberReports(approval);
    const restored = load();
    assert.equal(restored.pending!.body, body);
    assert.equal(restored.owners.get(restored.pending!.after!.open[0]!.source!)!.time, 2000);
    assert.deepEqual(restored.owners, book.owners);
    const shell = { ...missing, foreground: { pid: 22, name: "bash", argv: ["bash"] } };
    assert.deepEqual(list(restored, [shell]), []);
    accept(restored, approval);
    for (const current of [restored, load()]) {
      assert.deepEqual(list(current, [shell]), []);
      assert.deepEqual(current.plan().endedSessionIds, []);
      assert.notEqual(
        list(current, [{ ...shell, status_ms: 2001 }])[0]!.agentSessionId,
        first[0]!.agentSessionId,
      );
    }
  }
});

test("accepting a pending replacement cannot rewind a later report or its owner", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const first = native("codex", 11, 1000);
  stage(book, list(book, [first]));
  accept(book, approval);
  const second = native("codex", 12, 2000);
  stage(book, list(book, [second]));
  const restarted = load();
  assert.deepEqual(list(restarted, [native("codex", 11, 2000)]), []);
  list(restarted, [{ ...second, status_ms: 3000, foreground: null }]);
  restarted.rememberReports(approval);
  const third = native("codex", 13, 4000);
  list(restarted, [third]);
  accept(restarted, approval);
  assert.deepEqual(list(restarted, [native("codex", 12, 4000)]), []);
  assert.deepEqual(list(load(), [native("codex", 11, 3000)]), []);
});

test("a report without a foreground stays unclaimed after a clock rollback", async (t) => {
  const { load, list, approval, stage } = await setup(t);
  const book = load();
  const future = Date.now() + 60000;
  const row = native("codex", 11, future);
  stage(book, list(book, [row]));
  list(book, [{ ...row, foreground: null, status_ms: future - 5000 }]);
  book.rememberReports(approval);
  const restarted = load();
  accept(restarted, approval);
  assert.deepEqual(list(load(), [native("codex", 22, future - 5000, "bash")]), []);
});

test("level c recognizes fixed labels and compares private program names only in memory", async (t) => {
  for (const [from, to] of [
    ["python", "ssh"],
    ["ssh", "vim"],
    ["vim", "tmux"],
    ["bash", "zsh"],
    [PLANTED + "one", PLANTED + "two"],
  ] as const) {
    const { load, list, approval, stage, file } = await setup(t);
    const book = load();
    const row = native("codex", 42, 1000, "/private/" + from);
    const other = native("codex", 42, 1000, "/private/" + to);
    const first = list(book, [row]);
    stage(book, first);
    accept(book, approval);
    const fixed = !from.includes(PLANTED);
    assert.equal(classify("codex", from, [from], "10").program, fixed ? from : "");
    assert.deepEqual(list(book, [row]), first);
    assert.deepEqual(list(book, [other]), []);
    assert.deepEqual(book.plan().endedSessionIds, []);
    const fresh = list(book, [{ ...other, status_ms: 1001 }]);
    assert.notEqual(fresh[0]!.agentSessionId, first[0]!.agentSessionId);
    assert.deepEqual(book.plan().endedSessionIds, [first[0]!.agentSessionId]);
    stage(book, fresh);
    assert.doesNotMatch(readFileSync(file, "utf8"), /PLANTED|private/);
    const restored = load();
    assert.equal(list(restored, [row]).length, 0);
    assert.equal(list(restored, [{ ...other, status_ms: 1001 }]).length, Number(fixed));
  }
});

test("the entire journal must match its schema even with a valid check", async (t) => {
  const { load, list, approval, stage, file, state } = await setup(t);
  const book = load();
  const rows = [native(), container("bash")];
  stage(book, list(book, rows));
  accept(book, approval);
  stage(book, list(book, rows));
  const saved = readFileSync(file, "utf8");
  const pending = load().pending!;
  // Slot order depends on the random enrollment key.
  const processIndex = pending.after!.open.findIndex((run) => run.proof !== null);
  const shellIndex = pending.after!.open.findIndex((run) => run.proof === null);
  assert.notEqual(processIndex, -1);
  assert.notEqual(shellIndex, -1);
  const input = JSON.parse(pending.body);
  const [left, right] = input.observations;
  const body = (changes: object) => JSON.stringify({ ...input, ...changes });
  for (const [path, value] of [
    ["extra", true],
    ["data.extra", 0],
    ["data.mode", "future"],
    ["data.minimum", -1],
    ["data.provider", "other"],
    ["data.binding", null],
    ["data.boot", "boot"],
    ["data.stored", 65537],
    ["data.stored", 1],
    ["data.finished", null],
    ["data.finished", [randomUUID()]],
    ["data.finished", [left.agentSessionId, left.agentSessionId]],
    ["data.open.0.extra", true],
    ["data.open.0.slotId", "oops"],
    ["data.open.0.agentSessionId", "invalid"],
    ["data.open.0.proof", 42],
    [`data.open.${processIndex}.owner`, bootDigest("invalid")],
    ["data.open.1.agentSessionId", left.agentSessionId],
    ["data.open.1.slotId", left.slotId],
    ["data.boot", null],
    ["data.minimum", 1.5],
    ["data.minimum", 8640000000000001],
    ["data.reports", null],
    ["data.reports.extra", true],
    ["data.reports.boot", "invalid"],
    ["data.reports.boot", null],
    ["data.reports.entries", {}],
    [
      "data.reports.entries",
      Array.from({ length: 1025 }, (_, i) => ({
        source: bootDigest(String(i)),
        session: bootDigest("owner"),
        time: 1000,
      })),
    ],
    ["data.reports.entries.0.extra", true],
    ["data.reports.entries.0.source", 42],
    ["data.reports.entries.0.session", null],
    ["data.reports.entries.0.time", -1],
    ["data.reports.entries.1.source", JSON.parse(saved).data.reports.entries[0].source],
    ["data.pending.after.open.0.since", 1000],
    ["data.open.0.since", null],
    ["data.open.0.source", []],
    [`data.open.${shellIndex}.owner`, "bad"],
    ["data.open.1.agentType", "other"],
    ["data.pending.extra", true],
    ["data.pending.body", "{"],
    ["data.pending.body", "{}"],
    ["data.pending.body", pending.body.padEnd(96 * 1024 + 1)],
    ["data.pending.body", body({ extra: true })],
    ["data.pending.body", body({ endedSessionIds: undefined })],
    ["data.pending.body", body({ endedSessionIds: [randomUUID()] })],
    [
      "data.pending.body",
      body({ observations: [left, { ...right, agentSessionId: randomUUID() }] }),
    ],
    [
      "data.pending.body",
      body({ observations: [left, { ...left, order: 2, observationId: randomUUID() }] }),
    ],
    ["data.pending.body", body({ observations: [{ ...left, provider: "herdr" }] })],
    ["data.pending.body", body({ observations: [{ ...left, agentType: "pi" }] })],
    ["data.pending.body", body({ observations: [{ ...left, slotId: right.slotId }] })],
    [
      "data.pending.body",
      body({
        kind: "observations",
        sequence: 2,
        durableSessions: undefined,
        endedSessionIds: undefined,
        gapBeforeBaseline: undefined,
      }),
    ],
    ["data.pending.approvalId", "oops"],
    ["data.pending.after", null],
    ["data.pending.after.extra", true],
    ["data.pending.after.open.0.extra", true],
    ["data.pending.after.open.0.source", bootDigest("changed")],
    [`data.pending.after.open.${processIndex}.proof`, bootDigest("changed")],
    ["data.pending.after.open.0.agentSessionId", randomUUID()],
    ["data.pending.after.stored", 3],
  ] as const) {
    const copy = JSON.parse(saved);
    const keys = path.split(".");
    const key = keys.pop()!;
    keys.reduce((obj, k) => obj[k], copy)[key] = value;
    copy.check = createHmac("sha256", book.key).update(JSON.stringify(copy.data)).digest("hex");
    writeFileSync(file, JSON.stringify(copy));
    assert.throws(load, /Enroll a new device/, path);
    assert.throws(() => sessionStatus(state), /Enroll a new device/, path);
  }
});

test("an alias cannot hide a visible level c replacement", async (t) => {
  for (const alias of ["bash", "node", "docker", "codex"]) {
    const { load, list } = await setup(t);
    const book = load();
    const row = (name: string, time: number) => ({
      ...native("codex", 42, time),
      foreground: { pid: 42, name, argv: [alias, alias === "codex" ? "codex" : PLANTED] },
    });
    const first = list(book, [row("python", 1)]);
    assert.deepEqual(list(book, [row("ssh", 1)]), []);
    assert.notDeepEqual(list(book, [row("ssh", 2)]), first);
  }
});

test("only an acknowledged status in current coverage can enter another baseline", async (t) => {
  for (const event of ["exit", "omission", "gap"]) {
    const { load, list, approval, stage } = await setup(t);
    const book = load();
    const rows = list(book, [native()]);
    const { slotId, agentSessionId } = rows[0]!;
    stage(book, rows);
    book.startInventory();
    assert.equal(book.retry(slotId, true), undefined);
    accept(book, approval);
    book.startInventory();
    const held = book.retry(slotId, true)!;
    assert.equal(held.agentSessionId, agentSessionId);
    assert.equal(held.status, "working");
    if (event === "exit") book.finish(slotId);
    if (event === "gap") book.interrupt();
    if (event === "omission") {
      stage(book, list(book, []));
      accept(book, approval);
    }
    book.startInventory();
    assert.equal(book.retry(slotId, true), undefined, event);
    assert.deepEqual(book.plan().endedSessionIds, event === "exit" ? [agentSessionId] : []);
  }
});

test("owner storage follows read order and retains only current, open and pending sources", async (t) => {
  const { load, list, stage, approval, state } = await setup(t);
  const book = load();
  stage(book, list(book, [native()]));
  accept(book, approval);
  const future = Date.now() + 60000;
  const row = { ...native("pi", 13, future), address: "t3" };
  const body = stage(book, list(book, [row]));
  const writes = t.mock.method(state, "writeSessions");
  const read = (terminals: unknown[]) => {
    const { readings } = readCoreTerminals(
      { terminals, hidden_finished: 0 },
      {
        key: book.key,
        coreId: CORE_ID,
        owners: book.owners,
        processStart: () => "10",
        finished: (s) => book.finish(s),
      },
    );
    book.rememberReports(approval, readings);
  };
  const later = { ...row, foreground: native("pi", 14).foreground, status_ms: future - 5000 };
  read([later]);
  read([later]);
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(load().pending!.body, body);
  assert.deepEqual(load().owners, book.owners);
  assert.deepEqual(
    [...load().owners.values()].map((o) => o.time),
    [1000, future - 5000],
  );
  assert.equal(load("another boot").owners.size, 0);
  for (let i = 4; i < 10; i++) {
    read([{ ...row, address: "t" + i }]);
    assert.equal(load().owners.size, 3);
  }
  read([]);
  assert.equal(load().owners.size, 2);
  accept(book, approval);
  assert.equal(load().owners.size, 2);
  book.finish(book.plan().after.open[0]!.slotId);
  stage(book, list(book, []));
  assert.equal(load().owners.size, 2);
  accept(book, approval);
  assert.equal(load().owners.size, 1);
});

test("a private owner survives an incremental upload only as an opaque token", async (t) => {
  const { load, list, stage, approval, file } = await setup(t);
  const book = load();
  const row = native("codex", 42, 1000, PLANTED);
  stage(book, list(book, [row]));
  accept(book, approval);
  const latest = { ...row, status_ms: 2000 };
  const [reading] = list(book, [latest]);
  const sentAt = new Date().toISOString();
  book.stage(
    approval,
    JSON.stringify({
      version: 1,
      kind: "observations",
      submissionId: randomUUID(),
      streamId: randomUUID(),
      sentAt,
      sequence: 2,
      observations: [{ ...reading, observedAt: sentAt, order: 1, observationId: randomUUID() }],
    }),
  );
  const owner = [...book.owners.values()][0]!;
  assert.ok(owner.local);
  assert.doesNotMatch(readFileSync(file, "utf8"), /PLANTED/);
  const restored = load();
  assert.deepEqual([...restored.owners.values()], [{ session: owner.session, time: 2000 }]);
  assert.deepEqual(list(restored, [latest]), []);
  assert.equal(list(restored, [{ ...latest, status_ms: 2001 }]).length, 1);
  assert.notEqual([...restored.owners.values()][0]!.session, owner.session);
});

test("one journal write clears a rejected replacement and keeps both confirmed ends", async (t) => {
  const { load, list, stage, approval, state } = await setup(t);
  const book = load();
  const runs = list(book, [native("codex", 11), agent("t3")]);
  stage(book, runs);
  accept(book, approval);
  const replacement = list(book, [native("codex", 12, 2000)]);
  const { endedSessionIds } = JSON.parse(stage(book, replacement));
  const slot = replacement[0]!.slotId;
  assert.deepEqual(endedSessionIds, [runs.find((run) => run.slotId === slot)!.agentSessionId]);
  book.finish(runs.find((run) => run.slotId !== slot)!.slotId, approval);
  const saved = load();
  const writes = t.mock.method(state, "writeSessions");
  saved.reject(approval, endedSessionIds);
  assert.equal(writes.mock.callCount(), 1);
  const next = load();
  assert.equal(next.pending, undefined);
  assert.deepEqual(
    next.plan().endedSessionIds,
    runs.map((run) => run.agentSessionId),
  );
});

test("an exit event before the next list survives a restart and applies only to accepted IDs", async (t) => {
  for (const outcome of ["accepted", "rejected", "withdrawn"]) {
    const { load, list, stage, approval, state } = await setup(t);
    const book = load();
    const [old] = list(book, [native()]);
    stage(book, [old!]);
    accept(book, approval);
    const [pending] = list(book, [native("codex", process.pid + 1, 2000)]);
    const body = stage(book, [pending!]);
    const writes = t.mock.method(state, "writeSessions");
    book.finish(old!.slotId, approval);
    book.finish(old!.slotId, approval);
    assert.equal(writes.mock.callCount(), 1);
    const saved = load();
    assert.equal(saved.pending!.body, body);
    if (outcome === "accepted") accept(saved, approval);
    else if (outcome === "rejected") saved.resolve(approval, false);
    else Sessions.withoutApproval(state, approval);
    const next = load();
    assert.equal(next.pending, undefined);
    assert.deepEqual(next.plan().endedSessionIds, [
      outcome === "accepted" ? pending!.agentSessionId : old!.agentSessionId,
    ]);
    assert.equal(next.retry(old!.slotId, true), undefined);
    stage(next, list(next, []));
    accept(next, approval);
    assert.deepEqual(load().plan().endedSessionIds, []);
  }
});
