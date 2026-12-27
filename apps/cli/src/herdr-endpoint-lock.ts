import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { isObject } from "./herdr-discovery-contract.ts";
import { checkPrivateDirectory } from "./herdr-ipc.ts";

export function lockHerdrEndpoint(endpoint: string): () => void {
  try {
    if (process.platform !== "linux") throw new Error();
    // Use one directory for the user, independent of the process environment.
    const directory = `/tmp/devws-herdr-locks-${process.geteuid!()}`;
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (!isObject(error) || error.code !== "EEXIST") throw error;
    }
    checkPrivateDirectory(directory);
    // Endpoint validation only permits canonical paths. Keep one inode across server replacements.
    const key = createHash("sha256").update(endpoint).digest("hex");
    return lockHerdrFile(join(directory, key));
  } catch (error) {
    if (error instanceof Error && error.message === "HERDR_CONNECTOR_ACTIVE") throw error;
    throw new Error("HERDR_ENDPOINT_LOCK_UNAVAILABLE");
  }
}

export function lockHerdrFile(path: string, wait = false) {
  const handle = openSync(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = fstatSync(handle);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid!() ||
      (stat.mode & 0o7777) !== 0o600
    ) {
      throw new Error();
    }
    lockHerdrHandle(handle, wait);
    // Keep the file in place. The kernel releases the lock on close or process exit.
    return () => closeSync(handle);
  } catch (error) {
    closeSync(handle);
    throw error;
  }
}

export function lockHerdrHandle(handle: number, wait = false) {
  // The child locks the inherited open file description. This process keeps it open.
  const lock = spawnSync("/usr/bin/flock", [...(wait ? ["-w", "5"] : ["-n"]), "-E", "75", "3"], {
    stdio: ["ignore", "ignore", "ignore", handle],
    env: {},
  });
  if (lock.status === 75) throw new Error("HERDR_CONNECTOR_ACTIVE");
  if (lock.status !== 0) throw new Error();
}
