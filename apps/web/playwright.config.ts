import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, E2E_PORT, serverEnv } from "./tests/e2e/support/env";

/**
 * E2E tests (docs/testing.md). The server is a production build (`next build`, `next start`)
 * against the test database, with synthetic secrets and a synthetic signup allowlist.
 *
 * One worker, no parallel tests: the auth rate limits use one shared counter for each path, and
 * the tests share the test database. Do not run the E2E tests and the integration tests at the
 * same time.
 */
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results/e2e",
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
    command: `pnpm exec next build && pnpm exec next start --port ${E2E_PORT}`,
    url: `${BASE_URL}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: serverEnv(),
  },
});
