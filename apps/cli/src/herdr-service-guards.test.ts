import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fakeHerdrCore } from "./fixtures/herdr-core-server.ts";
import { userManager, withRunSignals } from "./herdr-service.ts";
import { runHerdrCommand } from "./herdr-command.ts";

const skip = process.platform !== "linux" || process.geteuid?.() === 0;
test(
  "service commands reject invalid targets and untrusted unit metadata before control",
  { skip },
  async (t) => {
    const { runtime } = await fakeHerdrCore(t);
    const config = join(runtime, "config");
    const unit = join(config, "systemd", "user", "devws-herdr-core.service");
    const id = randomUUID();
    const server = "https://127.0.0.1";
    const args = ["--server", server, "--device", id, "--state", join(runtime, "state")];
    const env = { ...process.env };
    const platform = process.platform;
    const uid = process.geteuid!();
    const exit = process.exitCode;
    Object.assign(process.env, {
      NODE_ENV: "test",
      HOME: runtime,
      XDG_CONFIG_HOME: config,
      XDG_RUNTIME_DIR: runtime,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
    });
    t.after(() => {
      for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
      Object.assign(process.env, env);
      process.exitCode = exit;
      Object.defineProperty(process, "platform", { value: platform });
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const control = t.mock.method(userManager, "run", () => `FragmentPath=${unit}\n`);
    const spawn = childProcess.spawn;
    const keyring = t.mock.method(childProcess, "spawn", () =>
      spawn(process.execPath, ["-e", "process.stdout.write(process.env.TEST_VALUE)"], {
        env: { TEST_VALUE: `herdr1.${id}.${"A".repeat(43)}` },
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const open = fs.openSync;
    const opened = t.mock.method(fs, "openSync", (path: string, flags: number, mode: number) =>
      open(path, flags, mode),
    );
    const sync = t.mock.method(fs, "fsyncSync");
    const rename = t.mock.method(fs, "renameSync");
    const fstat = fs.fstatSync;
    const lstat = fs.lstatSync;
    let metadata: Partial<fs.Stats> = {};
    let parent: Partial<fs.Stats> = {};
    let inspected = config;
    t.mock.method(fs, "fstatSync", (fd: number) => Object.assign(fstat(fd), metadata));
    t.mock.method(fs, "lstatSync", (path: string, options: fs.StatSyncOptions) => {
      const stat = lstat(path, options);
      return path === inspected && stat ? Object.assign(stat, parent) : stat;
    });
    syncBuiltinESMExports();
    const call = (...command: string[]) => {
      const input = Object.assign(new PassThrough(), { isTTY: true });
      input.end("yes\n");
      return runHerdrCommand(command, () => {}, {
        input,
        stdout: new PassThrough(),
        stderr: Object.assign(new PassThrough(), { isTTY: true }),
      });
    };
    await assert.rejects(
      call("login", "install", "--provider", "herdr-core", ...args),
      /Use workspace/,
    );
    await assert.rejects(
      call(
        "service",
        "install",
        ...args,
        "--endpoint",
        join(runtime, "dummy"),
        "--scope",
        "session",
      ),
      /Use workspace/,
    );
    assert.equal(keyring.mock.callCount(), 0);
    await call("service", "install", "--provider", "herdr-core", ...args);
    const original = fs.readFileSync(unit, "utf8");
    control.mock.resetCalls();
    process.env.DEVWS_HERDR_SERVICE = "invalid";
    await assert.rejects(call("service", "unknown"), /Use workspace/);
    await assert.rejects(call("service", "remove", "extra"), /Use workspace/);
    delete process.env.DEVWS_HERDR_SERVICE;
    assert.equal(fs.readFileSync(unit, "utf8"), original);
    assert.ok(rename.mock.calls.some(({ arguments: [, target] }) => target === unit));
    assert.ok(sync.mock.calls.length);
    await call("service", "status");
    const flags = opened.mock.calls.find(({ arguments: [path] }) => path === unit)!
      .arguments[1] as number;
    assert.ok(flags & fs.constants.O_NOFOLLOW);
    assert.ok(flags & fs.constants.O_NONBLOCK);
    control.mock.resetCalls();
    const rejected = () => assert.rejects(call("service", "start"), /unsafe/);
    const encoded = /^Environment=DEVWS_HERDR_SERVICE=(.+)$/m.exec(original)![1]!;
    for (const [index, value] of [
      [0, "relative"],
      [1, "/bad%name"],
      [2, server + "/"],
      [3, "invalid"],
      [4, "relative"],
      [5, "relative"],
    ] as const) {
      const changed = JSON.parse(Buffer.from(encoded, "base64url").toString());
      changed[index] = value;
      fs.writeFileSync(
        unit,
        original.replace(encoded, Buffer.from(JSON.stringify(changed)).toString("base64url")),
      );
      await rejected();
    }
    fs.writeFileSync(unit, original);
    for (metadata of [{ isFile: () => false }, { uid: uid + 1 }, { size: 32769 }]) await rejected();
    metadata = {};
    for (parent of [
      { isDirectory: () => false },
      { uid: uid + 1 },
      { uid: 0, mode: fs.constants.S_IFDIR | 0o777 },
      { uid, mode: fs.constants.S_IFDIR | 0o1777 },
    ])
      await rejected();
    const linked = join(runtime, "linked");
    fs.symlinkSync(config, linked);
    process.env.XDG_CONFIG_HOME = linked;
    inspected = linked;
    parent = { uid: 0 };
    await call("service", "start");
    parent = { uid: uid + 1 };
    await rejected();
    const chain = join(runtime, "chain");
    fs.symlinkSync("linked", chain);
    process.env.XDG_CONFIG_HOME = chain;
    await rejected();
    parent = {};
    await call("service", "start");
    inspected = join(config, "systemd");
    parent = { uid, mode: fs.constants.S_IFDIR | 0o777 };
    await rejected();
    inspected = config;
    process.env.XDG_CONFIG_HOME = config;
    parent = { uid: 0, mode: fs.constants.S_IFDIR | 0o1777 };
    await call("service", "start");
    control.mock.resetCalls();
    parent = {};
    fs.unlinkSync(unit);
    const refusedAccount = async () => {
      await assert.rejects(
        call("service", "install", "--provider", "herdr-core", ...args),
        /Linux user account/,
      );
      await rejected();
    };
    const getuid = t.mock.method(process as { geteuid: () => number }, "geteuid", () => 0);
    await refusedAccount();
    getuid.mock.restore();
    Object.defineProperty(process, "platform", { value: "darwin" });
    await refusedAccount();
    assert.equal(control.mock.callCount(), 0);
    assert.deepEqual(fs.readdirSync(dirname(unit)), []);
  },
);

test("the signal handlers remain until stop completes", async () => {
  await withRunSignals(async (signal) => {
    for (const name of ["SIGINT", "SIGTERM"] as const) {
      const handlers = process.listeners(name);
      process.emit(name, name);
      assert.ok(signal.aborted);
      assert.deepEqual(process.listeners(name), handlers);
    }
  });
});
test("the keyring instructions cover KeePassXC search prompts", () => {
  assert.match(
    fs.readFileSync(new URL("../../../docs/herdr-core.md", import.meta.url), "utf8"),
    /KeePassXC.*UnlockBeforeSearch/,
  );
});
