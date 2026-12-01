import { clearRateLimits, deleteE2eUsers } from "./test-db";

/** Removes the E2E users and the rate-limit counters after the run. */
export default async function globalTeardown(): Promise<void> {
  await deleteE2eUsers();
  await clearRateLimits();
}
