import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, E2E_PORT, serverEnv } from "./tests/e2e/support/env";
import { SERVER_ENV_KEY, SERVER_LOG_KEY } from "./tests/e2e/support/start-server";

// The main Playwright process makes a new temporary directory for the server output. The worker
// processes load this file again. They get the path from the environment of the main process.
// The global teardown deletes the directory.
process.env[SERVER_LOG_KEY] ??= join(mkdtempSync(join(tmpdir(), "devws-e2e-")), "server.log");

/**
 * E2E tests (docs/testing.md). The server is a production build (`next build`, `next start`)
 * against the test database, with synthetic secrets and a synthetic signup allowlist.
 *
 * One worker, no parallel tests: the tests share the test database. Do not run the E2E tests and the integration tests at the
 * same time.
 */
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: `test-results/e2e-${E2E_PORT}`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/support/global-setup.ts",
  globalTeardown: "./tests/e2e/support/global-teardown.ts",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // start-server.ts gives Next.js only the values of serverEnv() and a few system variables.
    // Playwright merges `env` with its own environment, so the launcher filters it again.
    command: `node tests/e2e/support/start-server.ts ${E2E_PORT}`,
    url: `${BASE_URL}/api/v1/health`,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    timeout: 300_000,
    env: { [SERVER_ENV_KEY]: JSON.stringify(serverEnv()) },
  },
});
