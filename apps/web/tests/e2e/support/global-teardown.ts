import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { rm } from "node:fs/promises";
import { captureDirectory, captureFile } from "../../../src/modules/identity/mail-capture";
import { BASE_URL, E2E_USERS, serverLogFile } from "./env";
import { clearRateLimits, deleteE2eUsers } from "./test-db";

/**
 * Removes the E2E users and the rate-limit counters after the run. Then it deletes the temporary
 * directory of the server output (only a `devws-e2e-*` directory in the temporary directory).
 */
export default async function globalTeardown(): Promise<void> {
  await deleteE2eUsers();
  await clearRateLimits();
  for (const { email } of Object.values(E2E_USERS)) {
    for (const kind of ["verify", "reset", "invitation"] as const) {
      await rm(captureFile(captureDirectory(BASE_URL), kind, email), { force: true });
    }
  }
  const directory = dirname(serverLogFile());
  if (dirname(directory) === tmpdir() && basename(directory).startsWith("devws-e2e-")) {
    rmSync(directory, { recursive: true, force: true });
  }
}
