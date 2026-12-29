import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  address,
  agent,
  fakeHerdrCore,
  PLANTED,
  sinceText,
  temporaryRuntime,
  terminal,
} from "./fixtures/herdr-core-server.ts";
import { runHerdrCommand } from "./herdr-command.ts";
import { runHerdrCoreCheck } from "./herdr-core-check.ts";
import { runWorkspace } from "./workspace.ts";

const skip = process.platform === "win32" || process.geteuid?.() === 0;
const cli = fileURLToPath(new URL("./workspace.ts", import.meta.url));
const notice =
  "Nothing is sent to a server. Of these columns, run sends agent type and state. Slot, session label, state change time (since) and counts stay local.";

/** Starts the CLI in an empty folder with only the given runtime folder. */
const check = (t: TestContext, runtime: string, ...args: string[]) => start(t, runtime, args);

function start(t: TestContext, runtime: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(
    process.execPath,
    [cli, "herdr", "check", "--provider", "herdr-core", ...args],
    {
      cwd: runtime,
      env: { XDG_RUNTIME_DIR: runtime, HOME: runtime, PATH: "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => child.kill("SIGKILL"));
  const result = { child, stdout: "", stderr: "" };
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (result.stdout += chunk));
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (result.stderr += chunk));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  return Object.assign(result, {
    ended,
    /** Waits for the number of complete output lines. */
    async lines(count: number) {
      const end = Date.now() + 10_000;
      while (result.stdout.split("\n").length <= count) {
        assert.ok(Date.now() < end, "TEST_CONDITION_TIMEOUT");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return result.stdout.trimEnd().split("\n");
    },
  });
}

test("the default socket gives one text snapshot without private data", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [
    agent("t7k", "working", "claude-code", process.pid),
    agent("t1b", "error", `${PLANTED}_app`, 2 ** 30),
    agent("rohan/t1c"),
    terminal("t9z"),
    terminal("t100", { reported: true }),
  ];
  const run = check(t, core.runtime);
  assert.equal(await run.ended, 0);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.split("\n")[0], notice);
  const lines = run.stdout.trimEnd().split("\n").slice(1);
  assert.equal(
    lines.pop(),
    "Terminals left out: 1 never reported a status, 1 without a current status, 0 finished, 1 on other machines.",
  );
  // The random key sets the order of the slots.
  assert.deepEqual(lines.map((line) => line.replace(/^slot [12], /, "")).sort(), [
    `session 1: claude, working, since ${sinceText}`,
    `session not proven: unknown, unknown, since ${sinceText}`,
  ]);
  for (const secret of [PLANTED, core.endpoint, "t7k", "t1b", "rohan", String(process.pid)]) {
    const output = secret === "t7k" ? run.stdout.replaceAll(core.runtime, "/") : run.stdout;
    assert.ok(!output.includes(secret), secret);
  }
  // No file or folder was made.
  assert.deepEqual(await readdir(core.runtime, { recursive: true }), [
    "herdr-core",
    "herdr-core/default.sock",
  ]);
});

test("the JSON output has the same fields and no more", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t7k", "done", "codex", process.pid)];
  const run = check(t, core.runtime, "--json", "--endpoint", core.endpoint);
  assert.equal(await run.ended, 0);
  assert.deepEqual(
    run.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
    [
      { type: "notice", message: notice },
      {
        type: "snapshot",
        readings: [{ slot: 1, session: 1, agent: "codex", state: "done", since: sinceText }],
        leftOut: { otherMachine: 0, finished: 0, neverReported: 0, noCurrentStatus: 0 },
      },
    ],
  );
});

test("a watch shows changes, a gap and the end of the time limit", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b", "working", "codex", process.pid)];
  const run = check(t, core.runtime, "--watch", "9");
  await run.lines(3);
  // A reading without a change has no output.
  core.event("status");
  while (core.count("terminal.list") < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  core.terminals = [agent("t1b", "idle", "codex", process.pid), terminal("t20")];
  core.event("status");
  const changed = await run.lines(5);
  assert.deepEqual(changed.slice(3), [
    `slot 1, session 1: codex, idle, since ${sinceText}`,
    "Terminals left out: 1 never reported a status, 0 without a current status, 0 finished, 0 on other machines.",
  ]);
  core.terminals = [terminal("t20")];
  core.event("status");
  assert.equal((await run.lines(6))[5], "slot 1: no agent status now");
  core.dropConnections();
  assert.match((await run.lines(7))[6]!, /^Gap: /);
  assert.equal(await run.ended, 0);
  assert.equal(run.stderr, "The time limit ended the check.\n");
  assert.equal(run.stdout.split("\n")[7], "No terminal has an agent status.");
  assert.ok(!run.stdout.includes(PLANTED));
});

test("Ctrl+C ends a watch", { skip }, async (t) => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const core = await fakeHerdrCore(t);
    const run = check(t, core.runtime, "--watch", "600");
    await run.lines(3);
    run.child.kill(signal);
    assert.equal(await run.ended, 0);
    assert.equal(run.stderr, "The check stopped.\n");
  }
});

test("a closed output pipe ends a watch", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b", "working")];
  const run = check(t, core.runtime, "--watch", "600");
  await run.lines(3);
  run.child.stdout!.destroy();
  core.terminals = [agent("t1b", "idle")];
  core.event("status");
  assert.equal(await run.ended, 0);
  assert.equal(run.stderr, "The local Herdr output ended.\n");
});

test("the check CLI exits with a stalled stdout pipe", { skip, timeout: 30_000 }, async (t) => {
  const core = await fakeHerdrCore(t);
  // Change every reading on each request until the unread pipe fills.
  core.answer = ({ method }) => {
    if (method === "terminal.list") {
      const state = core.count(method) % 2 ? "working" : "idle";
      core.terminals = Array.from({ length: 512 }, (_, index) => agent(address(index + 1), state));
      core.event("status");
    }
    return false;
  };
  const run = check(t, core.runtime, "--json", "--watch", "10");
  run.child.stdout!.pause();
  assert.equal(await run.ended, 0);
  assert.equal(run.stderr, "The time limit ended the check.\n");
  assert.ok(core.count("terminal.list") < 10, "stdout did not stall");
});

for (const [cause, expected] of [
  ["Ctrl+C", "The check stopped.\n"],
  ["the time limit", "The time limit ended the check.\n"],
] as const) {
  test(`${cause} ends a blocked output`, { skip, timeout: 15_000 }, async (t) => {
    const core = await fakeHerdrCore(t);
    const stderr = new PassThrough();
    const writes: string[] = [];
    const stdout = new Writable({
      highWaterMark: 1,
      write(chunk, _encoding, done) {
        writes.push(chunk.toString());
        if (writes.length === 1) return done();
        // Keep the snapshot pending. Send Ctrl+C only after the write has started.
        if (cause === "Ctrl+C") setImmediate(() => process.emit("SIGINT", "SIGINT"));
      },
    });
    await runHerdrCommand(
      [
        "check",
        "--provider",
        "herdr-core",
        "--endpoint",
        core.endpoint,
        "--watch",
        cause === "Ctrl+C" ? "5" : "2",
      ],
      assert.fail,
      { input: new PassThrough(), stdout, stderr },
    );
    assert.equal(writes[0], notice + "\n");
    assert.match(writes[1]!, /Terminals left out/);
    assert.ok(stdout.destroyed);
    assert.equal(stderr.read().toString(), expected);
  });
}

test("the help text has the check command", async () => {
  const output: string[] = [];
  await runWorkspace(["herdr", "--help"], { output: (message) => output.push(message) });
  assert.match(
    output.join("\n"),
    /workspace herdr check --provider herdr-core \[--endpoint <socket>\] \[--watch <seconds>\] \[--json\]/,
  );
});

test("an error has a fixed message and no private data", { skip }, async (t) => {
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t1b", `${PLANTED}_state`)];
  for (const args of [[], ["--json"], ["--watch", "5"]]) {
    const run = check(t, core.runtime, ...args);
    assert.equal(await run.ended, 1);
    assert.equal(run.stderr, "herdr-core reported an unknown state. The reading stopped.\n");
    assert.equal(run.stdout.trimEnd().split("\n").length, 1);
    assert.ok(!run.stdout.includes(PLANTED));
  }
  // Node diagnostics can print the data of the socket.
  const debug = start(t, core.runtime, [], { NODE_DEBUG: "net" });
  assert.equal(await debug.ended, 1);
  assert.equal(debug.stdout, "");
  assert.match(debug.stderr, /Disable Node diagnostics before running workspace/);
  const { runtime } = await temporaryRuntime(t);
  const missing = check(t, runtime);
  assert.equal(await missing.ended, 1);
  assert.match(missing.stderr, /^There is no herdr-core socket at this path/);
});

test("the command refuses other options before it reads", async (t) => {
  const { runtime } = await temporaryRuntime(t);
  const previous = process.env.XDG_RUNTIME_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = previous;
  });
  process.env.XDG_RUNTIME_DIR = runtime;
  const provider = ["--provider", "herdr-core"];
  const refused = (args: string[], message: RegExp) =>
    assert.rejects(
      runHerdrCoreCheck(
        args,
        () => Promise.reject(new Error("Unexpected output")),
        () => {},
      ),
      message,
    );
  for (const args of [
    [],
    ["--provider"],
    ["--provider", "herdr"],
    [...provider, ...provider],
    [...provider, "--json", "--json"],
    [...provider, "--endpoint"],
    [...provider, "--server", "https://example.test"],
    ...["0", "601", "-1", "1.5", "1e2", "05", "x", ""].map((value) => [
      ...provider,
      "--watch",
      value,
    ]),
  ]) {
    await refused(args, /^Error: Use workspace herdr check --provider herdr-core/);
  }
  const path = /absolute herdr-core socket path/;
  await refused([...provider, "--endpoint", "relative.sock"], path);
  await refused([...provider, "--endpoint", join("/", "x".repeat(103))], path);
  delete process.env.XDG_RUNTIME_DIR;
  await refused(provider, /Set XDG_RUNTIME_DIR or specify --endpoint/);
});

test("watch withholds proof from a shell and an editor", { skip, timeout: 20_000 }, async (t) => {
  const core = await fakeHerdrCore(t);
  const report = agent("t1", "working", "codex", process.pid);
  core.terminals = [{ ...report, foreground: { pid: process.pid, name: "sh", argv: ["sh"] } }];
  const run = check(t, core.runtime, "--watch", "60");
  assert.match((await run.lines(3))[1]!, /session not proven/);
  const change = async (value: unknown, count: number) => {
    core.terminals = [value];
    core.event("foreground");
    return (await run.lines(count)).at(-1)!;
  };
  assert.match(await change(report, 4), /session 1:/);
  assert.match(
    await change(agent("t1", "working", "codex", run.child.pid!), 5),
    /session not proven/,
  );
  assert.match(await change(report, 6), /session 1:/);
  run.child.kill("SIGINT");
  assert.equal(await run.ended, 0);
  assert.ok(!run.stdout.includes(PLANTED));
});
