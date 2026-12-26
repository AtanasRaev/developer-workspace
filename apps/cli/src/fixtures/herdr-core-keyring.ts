// Preload only in a test child. Supply a synthetic credential for one keyring key.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import type { SpawnOptions } from "node:child_process";
import { mock } from "node:test";

const spawn = childProcess.spawn;
mock.method(childProcess, "spawn", (file: string, args: string[], options: SpawnOptions) => {
  const probe = file === "/usr/bin/busctl";
  if (probe) {
    if (
      args.slice(0, 10).join(" ") !==
        "--user --auto-start=no --allow-interactive-authorization=no call org.freedesktop.secrets /org/freedesktop/secrets org.freedesktop.Secret.Service SearchItems a{ss} 2" ||
      args.at(-1) !== process.env.TEST_KEY
    )
      throw new Error("Unexpected bus query");
  } else if (
    file !== "/usr/bin/secret-tool" ||
    args[0] !== "lookup" ||
    args.at(-1) !== process.env.TEST_KEY
  ) {
    throw new Error("Unexpected credential lookup");
  }
  const action = probe ? "probe" : "lookup";
  const value = probe ? (process.env.TEST_PROBE ?? 'aoao 1 "/unlocked" 0') : process.env.TEST_VALUE;
  const code =
    process.env.TEST_WAIT === action
      ? "setInterval(() => {}, 60000)"
      : "process.stdout.write(process.env.TEST_VALUE)";
  const child = spawn(process.execPath, ["-e", code], {
    ...options,
    env: { TEST_VALUE: value === "unavailable" ? undefined : value },
  });
  options.signal?.addEventListener("abort", () => process.send?.("cancelled"), { once: true });
  process.send?.(action);
  return child;
});
syncBuiltinESMExports();
