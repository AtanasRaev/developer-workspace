import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { test } from "node:test";
import { createHerdrCredentialStore, createSecretToolStore } from "./credential-store.ts";
import { CliError } from "./error.ts";
import type { Target } from "./state.ts";

const target: Target = {
  server: "https://local.example.invalid",
  workspace: "11111111-1111-4111-8111-111111111111",
  project: "22222222-2222-4222-8222-222222222222",
};
const syntheticToken = ["dwst", target.workspace, "A".repeat(43)].join("_");
const sessionAddress = "unix:path=/tmp/devws-synthetic-keyring";

function fixture(source: string, timeoutMs = 3_000, address = sessionAddress) {
  const calls: { file: string; args: readonly string[]; options: SpawnOptions }[] = [];
  const spawnProcess = ((file: string, args: readonly string[], options: SpawnOptions) => {
    calls.push({ file, args, options });
    // Run a substitute process with the real pipes and environment options.
    // It never connects to a Secret Service session.
    return spawn(
      process.execPath,
      ["--input-type=module", "--eval", source, "--", args[0]!],
      options,
    );
  }) as typeof spawn;
  const env = {
    DBUS_SESSION_BUS_ADDRESS: address,
    PATH: "/tmp/untrusted-worktree",
    NODE_OPTIONS: "--require=/tmp/untrusted-worktree/debug.cjs",
    G_MESSAGES_DEBUG: "all",
    SYNTHETIC_SECRET: syntheticToken,
  };
  const store = createSecretToolStore({ platform: "linux", env, spawnProcess, timeoutMs });
  return { calls, env, store };
}

function expectedBytes() {
  return `const expected = ["dwst", ${JSON.stringify(target.workspace)}, "A".repeat(43)].join("_");`;
}

function safeError(pattern: RegExp) {
  return (error: unknown) =>
    error instanceof CliError &&
    pattern.test(error.message) &&
    !error.message.includes(syntheticToken);
}

test(
  "sends a credential only through private pipes to the fixed Linux helper",
  { timeout: 30_000 },
  async () => {
    const { calls, store } = fixture(`
    ${expectedBytes()}
    let input = "";
    for await (const chunk of process.stdin) input += chunk.toString();
    const operation = process.argv[1];
    if (input !== (operation === "store" ? expected : "")) process.exit(2);
    if (operation === "lookup") process.stdout.write(expected);
  `);

    await store.save(target, "timer", syntheticToken);
    assert.ok((await store.read(target, "timer")) === syntheticToken);
    await store.remove(target, "timer");

    assert.deepEqual(
      calls.map(({ args }) => args[0]),
      ["store", "lookup", "clear"],
    );
    assert.deepEqual(calls[0]?.args.slice(-4), calls[1]?.args.slice(1));
    assert.deepEqual(calls[1]?.args.slice(1), calls[2]?.args.slice(1));
    assert.deepEqual(calls[0]?.options.stdio, ["pipe", "pipe", "ignore"]);
    assert.deepEqual(calls[1]?.options.stdio, ["ignore", "pipe", "ignore"]);
    assert.deepEqual(calls[2]?.options.stdio, ["ignore", "pipe", "ignore"]);
    for (const { file, args, options } of calls) {
      assert.equal(file, "/usr/bin/secret-tool");
      assert.ok(!options.shell);
      assert.equal(options.cwd, "/");
      assert.equal(options.env?.DBUS_SESSION_BUS_ADDRESS, sessionAddress);
      assert.ok(
        !args.some((arg) => arg.includes(syntheticToken)) &&
          !Object.values(options.env ?? {}).includes(syntheticToken),
      );
      assert.notEqual(options.env?.PATH, "/tmp/untrusted-worktree");
      assert.equal(options.env?.NODE_OPTIONS, undefined);
      assert.equal(options.env?.G_MESSAGES_DEBUG, undefined);
    }
  },
);

test(
  "uses distinct exact keys for origin, workspace, project, and purpose",
  { timeout: 30_000 },
  async () => {
    const { calls, store } = fixture(`
    ${expectedBytes()}
    if (process.argv[1] === "lookup") process.stdout.write(expected);
  `);
    const storeVariants: [Target, "timer" | "tasks"][] = [
      [target, "timer"],
      [{ ...target, server: "https://local.example.invalid:8443" }, "timer"],
      [{ ...target, workspace: "33333333-3333-4333-8333-333333333333" }, "timer"],
      [{ ...target, project: "44444444-4444-4444-8444-444444444444" }, "timer"],
      [target, "tasks"],
    ];

    for (const [location, purpose] of storeVariants) await store.remove(location, purpose);
    // The key used for read must match the one used for deletion.
    await store.read(target, "timer");
    assert.equal(new Set(calls.slice(0, 5).map(({ args }) => JSON.stringify(args))).size, 5);
    assert.deepEqual(calls[0]?.args.slice(1), calls[5]?.args.slice(1));
  },
);

test("rejects unsupported platforms and non-local D-Bus addresses before spawning", async () => {
  const addresses = [
    undefined,
    "tcp:host=127.0.0.1,port=1234",
    "unix:path=relative",
    "autolaunch:",
    `${sessionAddress};tcp:host=127.0.0.1,port=1234`,
  ];
  let calls = 0;
  const spawnProcess = (() => {
    calls++;
    throw new Error("The helper must not run.");
  }) as typeof spawn;

  for (const platform of ["darwin", "win32"] as const) {
    await assert.rejects(
      async () => {
        await createSecretToolStore({ platform, spawnProcess }).read(target, "timer");
      },
      safeError(/Linux|unsupported/i),
    );
  }
  for (const address of addresses) {
    await assert.rejects(
      async () => {
        const env = { DBUS_SESSION_BUS_ADDRESS: address };
        await createSecretToolStore({ platform: "linux", env, spawnProcess }).read(target, "timer");
      },
      safeError(/keyring|secret service|D-Bus/i),
    );
  }
  assert.equal(calls, 0);
});

test("accepts a single abstract Unix session address", { timeout: 30_000 }, async () => {
  const address = "unix:abstract=/tmp/dbus-devws,guid=0123456789abcdef0123456789abcdef";
  const { calls, store } = fixture("", 3_000, address);
  await store.remove(target, "timer");
  assert.equal(calls[0]?.options.env?.DBUS_SESSION_BUS_ADDRESS, address);
});

test(
  "keeps helper errors private and does not report uncertain deletion as success",
  { timeout: 30_000 },
  async () => {
    const { store } = fixture(`
    ${expectedBytes()}
    process.stdout.write(expected);
    process.stderr.write(expected);
    process.exitCode = 1;
  `);
    await assert.rejects(store.read(target, "timer"), safeError(/keyring|credential/i));
    await assert.rejects(store.save(target, "timer", syntheticToken), safeError(/confirm/i));
    await assert.rejects(store.remove(target, "timer"), safeError(/confirm/i));
  },
);

test("fails safely when the system helper is missing", { timeout: 30_000 }, async () => {
  const spawnProcess = ((_file: string, args: readonly string[], options: SpawnOptions) =>
    spawn(`${process.execPath}.does-not-exist`, args, options)) as typeof spawn;
  const store = createSecretToolStore({
    platform: "linux",
    env: { DBUS_SESSION_BUS_ADDRESS: sessionAddress },
    spawnProcess,
  });
  await assert.rejects(store.read(target, "timer"), safeError(/keyring|secret-tool/i));
});

test(
  "rejects oversized helper output and times out an unresponsive helper",
  { timeout: 30_000 },
  async () => {
    const loud = fixture('process.stdout.write("x".repeat(64 * 1024));');
    await assert.rejects(loud.store.read(target, "timer"), safeError(/keyring|credential/i));

    const slow = fixture("setTimeout(() => {}, 1_500);", 50);
    await assert.rejects(slow.store.remove(target, "timer"), safeError(/confirm/i));
  },
);

test("search, silent unlock and lookup share one deadline", async (t) => {
  const device = {
    provider: "herdr-core",
    server: target.server,
    deviceId: target.workspace,
  } as const;
  const env = { DBUS_SESSION_BUS_ADDRESS: sessionAddress };
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 10_000);
    return deadline.signal;
  });
  const calls: SpawnOptions[] = [];
  const spawnProcess = ((_file: string, args: string[], options: SpawnOptions) => {
    calls.push(options);
    const value = args.includes("SearchItems") ? 'aoao 0 1 "/item"' : 'aoo 1 "/item" "/"';
    const child = spawn(process.execPath, ["-e", "process.stdout.write(process.env.VALUE)"], {
      ...options,
      env: { VALUE: value },
    });
    if (args[0] === "lookup") queueMicrotask(() => deadline.abort());
    return child;
  }) as typeof spawn;
  const store = createHerdrCredentialStore({ env, spawnProcess, platform: "linux" });
  await assert.rejects(
    store.read(device, new AbortController().signal, true),
    safeError(/keyring/),
  );
  assert.ok(calls.every(({ signal }) => signal === calls[0]!.signal && signal?.aborted));
  assert.ok(deadline.signal.aborted);
  calls.length = 0;
  await assert.rejects(store.read(device, undefined, true));
  assert.deepEqual(calls, []);
});
