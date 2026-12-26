// Preload only in a test child. Supply a synthetic credential for one keyring key.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

const spawn = childProcess.spawn;
mock.method(childProcess, "spawn", (file: string, args: string[]) => {
  if (
    file !== "/usr/bin/secret-tool" ||
    args[0] !== "lookup" ||
    args.at(-1) !== process.env.TEST_KEY
  ) {
    throw new Error("Unexpected credential lookup");
  }
  return spawn(process.execPath, ["-e", "process.stdout.write(process.env.TEST_VALUE)"], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { TEST_VALUE: process.env.TEST_VALUE },
  });
});
syncBuiltinESMExports();
