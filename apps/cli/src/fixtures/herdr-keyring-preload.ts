import childProcess, { type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const spawn = childProcess.spawn;
Object.defineProperty(childProcess, "spawn", {
  value(file: string, args: string[], options: SpawnOptions) {
    if (file !== "/usr/bin/secret-tool") return spawn(file, args, options);
    return spawn(
      process.execPath,
      ["-e", "process.stdout.write(process.argv[1])", process.env.HERDR_TEST_CREDENTIAL!],
      options,
    );
  },
});
syncBuiltinESMExports();

let pending = false;
const check = setInterval(() => {
  const writing = process.stdout.writableLength > 0;
  if (writing && pending) {
    clearInterval(check);
    process.send?.("stdout stalled", () => process.disconnect?.());
  }
  pending = writing;
}, 50);
check.unref();
