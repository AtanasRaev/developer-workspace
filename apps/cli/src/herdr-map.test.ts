import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { inspect, promisify } from "node:util";
import {
  agent,
  fakeHerdrCore,
  foreground,
  PLANTED,
  terminal,
} from "./fixtures/herdr-core-server.ts";
import { runHerdrCommand } from "./herdr-command.ts";
import { readCoreTerminals } from "./herdr-core-contract.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { matchProject, maxBytes, maxRules, type Rule } from "./herdr-project-rules.ts";

const skip = process.platform !== "linux" || process.geteuid?.() === 0;
const a = randomUUID();
const b = randomUUID();
const tab = PLANTED + " / worker";
async function setup(t: TestContext) {
  const core = await fakeHerdrCore(t);
  const state = join(core.runtime, "state");
  const file = join(state, "project-map.json");
  const run = async (args: string[], answer = "yes", tty = true) => {
    const input = Object.assign(new PassThrough(), { isTTY: tty });
    const stderr = Object.assign(new PassThrough(), { isTTY: tty });
    const lines: string[] = [];
    stderr.on("data", (chunk) => lines.push(String(chunk)));
    input.end(answer + "\n");
    await runHerdrCommand(
      ["map", args[0]!, "--state", state, ...args.slice(1)],
      (message) => lines.push(message),
      { input, stderr, stdout: new PassThrough() },
    );
    return lines.join("\n");
  };
  return { core, state, file, run, list: () => run(["list", "--endpoint", core.endpoint]) };
}

test(
  "only typed yes adds a local rule and list escapes terminal text, even on a worker",
  { skip },
  async (t) => {
    const { core, state, file, run, list } = await setup(t);
    const where = tab + "\x1b[2J\n\x9b\u202e";
    const add = ["add", "--tab", where, "--project", a];
    await assert.rejects(run(add, "yes", false), /interactive terminal/);
    for (const answer of ["YES", "yes ", "", "no"])
      await assert.rejects(run(add, answer), /cancelled/);
    assert.ok(!existsSync(file));
    const result = await run(add);
    assert.ok(result.includes(a));
    assert.match(result, /stay on this device.*new agent runs.*only the project ID/);
    assert.doesNotMatch(result, /[\x1b\x9b\u202e]/);
    assert.equal(statSync(state).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(file).uid, process.geteuid!());
    assert.equal(core.lines.length, 0);
    core.terminals = [
      { ...agent("t1"), labels: { where }, foreground: { ...foreground(1), cwd: "/a\r\n\x1b" } },
      {
        ...agent("t2"),
        labels: { where: where + "!", "herdr.tab": where },
        foreground: { ...foreground(2), cwd: "/a\r\n\x1b" },
      },
      terminal("t3", { labels: { where: "space / empty" } }),
      terminal("remote/t4", { labels: { where: "remote" } }),
      {
        ...agent("t5"),
        labels: { where: "z".repeat(10000) },
        cwd: "ignored",
        foreground: { ...foreground(3), cwd: {} },
      },
    ];
    const output = await list();
    assert.match(output, /^1\. tab .*\\u001b.*\\n.*\\u009b.*\\u202e/);
    assert.match(output, /folder "\/a\\r\\n\\u001b" — rules 1/);
    assert.match(output, /!"[,] folder .* — no match/);
    assert.match(output, /space \/ empty/);
    assert.doesNotMatch(output, /remote|zzz|ignored|[\x1b\x9b\r\u202e]/);
    assert.deepEqual(
      core.lines.map((line) => JSON.parse(line).method),
      ["hello", "terminal.list"],
    );
    await core.stop();
    assert.equal(await list(), output.split("\n")[0]);
    await assert.rejects(run(["remove", "2"]), /rule number/);
    await run(["remove", "1"]);
    assert.equal(await list(), "No project rules.");
  },
);

test("folder rules use the real directory and the complete path component", { skip }, async (t) => {
  const { core, run, list, file } = await setup(t);
  const folder = join(core.runtime, PLANTED);
  const alias = folder + "-alias";
  mkdirSync(folder);
  symlinkSync(folder, alias);
  await run(["add", "--folder", alias, "--project", a]);
  assert.ok(readFileSync(file, "utf8").includes(folder + '"'));
  await run(["add", "--tab", tab, "--project", a]);
  core.terminals = [folder, folder + "/child", folder + "c"].map((cwd, i) => ({
    ...agent("t" + (i + 1)),
    labels: { where: i === 1 ? tab : null },
    cwd: folder,
    foreground: { ...foreground(4), cwd },
  }));
  const lines = (await list()).split("\n");
  assert.ok(lines.includes(`folder "${folder}" — rules 1`));
  assert.ok(lines.includes(`tab "${tab}", folder "${folder}/child" — rules 1, 2`));
  assert.ok(lines.includes(`folder "${folder}c" — no match`));
  await run(["remove", "1"]);
  assert.match(await list(), /^1\. tab/);
});

test("only the proposed ID leaves terminal parsing, outside the readings used for the signature", () => {
  const keys = {
    key: new Uint8Array(32),
    coreId: PLANTED,
    owners: new Map(),
    processStart: () => "1",
  };
  const list = { terminals: [{ ...agent("t1"), labels: { where: tab } }], hidden_finished: 0 };
  const without = readCoreTerminals(list, keys);
  const projects = { rules: [{ kind: "tab", value: tab, projectId: a }] as const };
  const { proposals, ...inventory } = readCoreTerminals(list, { ...keys, projects });
  assert.equal(proposals?.get(without.readings[0]!.slot), a);
  assert.deepEqual(inventory, without);
  assert.doesNotMatch(inspect([inventory, proposals, keys.owners], { depth: null }), /PLANTED/);
});

test("matching keeps only one agreed project, ignores internal IDs and never needs a real folder", () => {
  const rules: Rule[] = [
    { kind: "tab", value: tab, projectId: a },
    { kind: "folder", value: "/a/b", projectId: a },
    { kind: "folder", value: "/a/b/c", projectId: b },
  ];
  const match = (where: unknown, cwd: unknown, start?: unknown) =>
    matchProject(
      { rules },
      { labels: { where, "herdr.tab": tab, "herdr.space": tab }, foreground: { cwd }, cwd: start },
      true,
    );
  assert.equal(match(tab, "/a/b/child"), a);
  assert.equal(match(tab + " ", "/a/bc"), undefined);
  assert.equal(match(undefined, undefined, "/a/b"), a);
  assert.equal(match(undefined, "/a/b/" + "long/".repeat(300)), a);
  assert.equal(match(null, "/a/b/c/d"), undefined);
  assert.equal(match(tab, "/a/b/c"), undefined);
  assert.equal(match(undefined, "/else", "/a/b"), undefined);
  for (const invalid of [42, [], {}, "/a/b/../other", "/a/b/\0", "/a/b/" + "x".repeat(5000)]) {
    assert.equal(match(invalid, invalid, "/a/b"), undefined);
  }
  assert.equal(
    matchProject({ rules: [{ kind: "folder", value: "/", projectId: b }] }, { cwd: "/x" }, true),
    b,
  );
});

test(
  "rejects malformed, oversized and unsafe rules without disclosing their text",
  { skip },
  async (t) => {
    const { state, file, run, list } = await setup(t);
    const add = ["add", "--tab", tab, "--project", a];
    for (const args of [
      [...add, "--folder", "/"],
      [...add, "--provider", "herdr"],
      ["remove", "0"],
      ["remove", "1.5"],
      ["add", "--folder", "relative", "--project", a],
      ["add", "--folder", "/" + PLANTED, "--project", a],
      ["add", "--tab", tab, "--project", PLANTED],
    ])
      await assert.rejects(run(args), (error) => !inspect(error).includes(PLANTED));
    await assert.rejects(run(["add", "--tab", "ü".repeat(maxBytes), "--project", a]), /1024 bytes/);
    await run(add);
    const rows = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(Array(maxRules).fill(rows[0])));
    await assert.rejects(run(add), /128 project rules/);
    for (const content of [
      PLANTED,
      JSON.stringify([...rows, { ...rows[0], projectId: PLANTED }]),
      JSON.stringify([...rows, { ...rows[0], extra: PLANTED }]),
    ]) {
      writeFileSync(file, content);
      await assert.rejects(run(add), /Cannot access/);
      assert.equal(readFileSync(file, "utf8"), content);
    }
    writeFileSync(file, JSON.stringify(rows));
    chmodSync(file, 0o644);
    await assert.rejects(list(), /Cannot access/);
    chmodSync(file, 0o600);
    const other = join(state, PLANTED);
    linkSync(file, other);
    await assert.rejects(run(add), /Cannot access/);
    unlinkSync(file);
    symlinkSync(other, file);
    await assert.rejects(run(["remove", "1"]), /Cannot access/);
    assert.deepEqual(JSON.parse(readFileSync(other, "utf8")), rows);
    new HerdrLocalState(state, Date.now).approve({
      endpoint: join(state, "fake.sock"),
      scope: "session",
    });
    await assert.rejects(list(), /another provider/);
  },
);

test("two processes that add rules keep both changes", { skip }, async (t) => {
  const { state, file } = await setup(t);
  const command = `
    import { PassThrough } from "node:stream";
    import { runHerdrCommand } from "./herdr-command.ts";
    const input = Object.assign(new PassThrough(), {isTTY:true});
    const stderr = Object.assign(new PassThrough(), {isTTY:true});
    input.end("yes\\n");
    await runHerdrCommand(["map","add","--state",process.argv[1],"--tab",process.argv[2],"--project",process.argv[3]], () => {}, {input,stderr,stdout:stderr});
  `;
  await Promise.all(
    [a, b].map((project) =>
      promisify(execFile)(
        process.execPath,
        ["--input-type=module", "-e", command, state, tab, project],
        { cwd: import.meta.dirname },
      ),
    ),
  );
  assert.deepEqual(
    JSON.parse(readFileSync(file, "utf8"))
      .map((row: Rule) => row.projectId)
      .sort(),
    [a, b].sort(),
  );
});

test(
  "list and remove report a missing state directory without creating it",
  { skip },
  async (t) => {
    const { state, run, list } = await setup(t);
    await assert.rejects(list(), /state directory does not exist/);
    assert.ok(!existsSync(state));
    await assert.rejects(run(["remove", "1"]), /state directory does not exist/);
    assert.ok(!existsSync(state));
  },
);

test("list and remove report an access error for EACCES", { skip }, async (t) => {
  const { core, state, run, list } = await setup(t);
  mkdirSync(state, { mode: 0o700 });
  chmodSync(core.runtime, 0o600);
  try {
    assert.throws(() => statSync(state), { code: "EACCES" });
    await assert.rejects(list(), /Cannot access/);
    await assert.rejects(run(["remove", "1"]), /Cannot access/);
  } finally {
    chmodSync(core.runtime, 0o700);
  }
});

test(
  "a map writer leaves first approval and journal creation independent and checks the private lock",
  { skip },
  async (t) => {
    const { state, core, run } = await setup(t);
    const local = new HerdrLocalState(state, Date.now, {}, "herdr-core");
    local.updateProjectRules(() => {
      local.approve({ endpoint: core.endpoint, scope: "session" });
      local.writeSessions({});
      local.pinSessions(a);
      return [];
    });
    const lock = join(state, "project-map.lock");
    assert.equal(statSync(lock).mode & 0o777, 0o600);
    assert.equal(statSync(lock).uid, process.geteuid!());
    const add = ["add", "--tab", tab, "--project", a];
    chmodSync(lock, 0o644);
    await assert.rejects(run(add), /Cannot access/);
    chmodSync(lock, 0o600);
    const other = join(state, PLANTED);
    linkSync(lock, other);
    await assert.rejects(run(add), /Cannot access/);
    unlinkSync(lock);
    symlinkSync(other, lock);
    await assert.rejects(run(add), /Cannot access/);
  },
);

test("a concurrent rule replacement retries once and checks the new file", { skip }, async (t) => {
  const { state, file } = await setup(t);
  const local = new HerdrLocalState(state, Date.now, {}, "herdr-core");
  writeFileSync(file, "[]", { mode: 0o600 });
  const original = fs.fstatSync;
  let changes = 0;
  let limit = 1;
  let mode = 0o600;
  const mock = t.mock.method(fs, "fstatSync", (fd: number) => {
    if (changes < limit) {
      writeFileSync(file + ".new", JSON.stringify([++changes]), { mode });
      fs.renameSync(file + ".new", file);
    }
    return original(fd);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(local.readProjectRules(), [1]);
    limit = 4;
    assert.throws(() => local.readProjectRules(), /HERDR_LOCAL_STATE_UNAVAILABLE/);
    assert.equal(changes, 3);
    mode = 0o644;
    assert.throws(() => local.readProjectRules(), /HERDR_LOCAL_STATE_UNAVAILABLE/);
    assert.equal(changes, 4);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});
