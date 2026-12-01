import { clearRateLimits, deleteE2eUsers } from "./test-db";

/** Removes the E2E users of an earlier run that stopped, and the rate-limit counters. */
export default async function globalSetup(): Promise<void> {
  await deleteE2eUsers();
  await clearRateLimits();
}
