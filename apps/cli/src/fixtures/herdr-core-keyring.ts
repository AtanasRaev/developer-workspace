// Preload only in a test child. Supply a synthetic credential for one keyring key.
import childProcess, { type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";

const spawn = childProcess.spawn;
mock.method(childProcess, "spawn", (file: string, args: string[], options: SpawnOptions) => {
  const { TEST_KEY, TEST_PROBE, TEST_UNLOCK, TEST_VALUE, TEST_WAIT } = process.env;
  const key = ["service", "developer-workspace-cli-v1", "target", TEST_KEY];
  const bus = [
    "--user",
    "--allow-interactive-authorization=no",
    "call",
    "org.freedesktop.secrets",
    "/org/freedesktop/secrets",
    "org.freedesktop.Secret.Service",
  ];
  const matches = (expected: (string | undefined)[]) =>
    JSON.stringify(args) === JSON.stringify(expected);
  let action: string;
  let value: string | undefined;
  if (file === "/usr/bin/busctl" && matches([...bus, "SearchItems", "a{ss}", "2", ...key])) {
    action = "probe";
    value = TEST_PROBE ?? 'aoao 1 "/unlocked" 0';
  } else if (
    file === "/usr/bin/busctl" &&
    matches([...bus, "Unlock", "ao", ...(process.env.TEST_PATHS ?? "1 /locked").split(" ")])
  ) {
    action = "unlock";
    value = TEST_UNLOCK;
  } else if (file === "/usr/bin/secret-tool" && matches(["lookup", ...key])) {
    action = "lookup";
    value = TEST_VALUE;
  } else {
    process.send?.("unsafe");
    throw new Error("Unexpected credential command");
  }
  const code =
    TEST_WAIT === action
      ? "setInterval(() => {}, 60000)"
      : "process.stdout.write(process.env.TEST_VALUE)";
  const child = spawn(process.execPath, ["-e", code], {
    ...options,
    env: { TEST_VALUE: value === "unavailable" ? undefined : value },
  });
  options.signal?.addEventListener("abort", () => process.send?.("cancelled"), { once: true });
  process.send?.(action);
  if (action === "lookup" && TEST_WAIT === "exited") {
    // Keep the output pipe open after exit. A signal can no longer kill the helper.
    const stdout = new PassThrough();
    const helper = Object.assign(new EventEmitter(), { stdout, kill: () => false });
    child.stdout!.pipe(stdout, { end: false });
    options.signal!.addEventListener("abort", () => {
      process.channel!.unref();
      stdout.end();
      helper.emit("close", child.exitCode);
    });
    child.once("close", (code) => {
      process.channel!.ref();
      helper.emit("exit", code);
      process.send!("exited");
    });
    return helper;
  }
  return child;
});
syncBuiltinESMExports();
