// Preload in a private CLI process only. Neither external command can fall back to the host.
import "./herdr-core-keyring.ts";
import childProcess from "node:child_process";
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import fs from "node:fs";

const { TEST_CONTROL, TEST_FRAGMENT, TEST_FAIL, TEST_HOLD, TEST_TTY, TEST_INFO } = process.env;

// A wall clock step while monotonic time stands still models suspend on Linux.
let elapsed = 0;
const now = Date.now;
Date.now = () => now() + elapsed;
const { userManager } = await import("../herdr-service.ts");

// Record any attempt to bypass the manager guard without executing a command.
mock.method(childProcess, "execFileSync", () => {
  process.send!("unsafe");
  throw new Error();
});
if (process.env.TEST_NO_MANAGER !== "yes")
  mock.method(userManager, "run", (args: string[]) => {
    if (!TEST_CONTROL) throw new Error("Unexpected command");
    appendFileSync(TEST_CONTROL, JSON.stringify(args) + "\n");
    if (TEST_HOLD) {
      const limit = performance.now() + 15_000;
      while (!existsSync(TEST_HOLD)) {
        if (performance.now() > limit) throw new Error("Test release missing");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    if (process.env.TEST_EDIT === args[1]) appendFileSync(TEST_FRAGMENT!, "# edited\n");
    if (process.env.TEST_REMOVE === args[1]) {
      unlinkSync(TEST_FRAGMENT!);
    }
    if (args[1] === TEST_FAIL) throw new Error("PLANTED_SECRET");
    return `FragmentPath=${TEST_FRAGMENT}\n${TEST_INFO}\n`;
  });
if (process.env.TEST_DISK)
  mock.method(fs, "fsyncSync", () => {
    throw new Error("ENOSPC");
  });
if (process.env.TEST_LOCK) mock.method(childProcess, "spawnSync", () => ({ status: 1 }));
syncBuiltinESMExports();

if (TEST_TTY?.includes("in")) Object.defineProperty(process.stdin, "isTTY", { value: true });
if (TEST_TTY?.includes("err")) Object.defineProperty(process.stderr, "isTTY", { value: true });

process.on("message", () => {
  elapsed += 120_000;
  process.send!("resumed");
});
process.channel!.unref();
const timeout = globalThis.setTimeout;
mock.method(
  globalThis,
  "setTimeout",
  (fn: (...args: unknown[]) => void, ms: number, ...args: unknown[]) => {
    if (ms === 30_000) process.send!("idle");
    return timeout(fn, ms, ...args);
  },
);
