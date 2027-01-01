import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBillingEnv } from "@/lib/env/billing";
import { createStripeBillingClient } from "@/modules/billing/stripe-client";
import { serverEnv } from "../e2e/support/env";
import {
  childEnv,
  lockWorktree,
  PASSTHROUGH_KEYS,
  SERVER_ENV_KEY,
  SERVER_LOG_KEY,
  startFailureMessage,
} from "../e2e/support/start-server";

// Synthetic values only. The "dev" values stand for a developer shell that exports real settings.
const TEST_URL = "postgresql://e2e_user:e2e-pw@db.example.test:5432/devws_test";
const SHELL = {
  PATH: "/usr/bin",
  HOME: "/home/someone",
  DATABASE_URL: "postgresql://dev_user:dev-pw@db.example.test:5432/devws_dev",
  DIRECT_URL: "postgresql://dev_user:dev-pw@db.example.test:5432/devws_dev",
  TEST_DATABASE_URL: TEST_URL,
  BETTER_AUTH_SECRET: randomBytes(24).toString("base64url"),
  BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_TRUSTED_ORIGINS: "https://dev-shell.example.test",
  BETTER_AUTH_SECRETS: "dev-shell-secrets",
  SIGNUP_ALLOWED_EMAILS: "dev-shell@example.test",
  AUTH_TRUSTED_PROXY: "vercel",
  TRUSTED_PROXY_HOPS: "2",
  NODE_ENV: "development",
  NODE_OPTIONS: "--require /tmp/dev-shell.js",
  __NEXT_PROCESSED_ENV: "",
};

it("protects the build until the first run releases its worktree", () => {
  const parent = mkdtempSync(join(tmpdir(), "devws-build-"));
  const lock = join(parent, "lock");
  try {
    const release = lockWorktree(lock);
    expect(() => lockWorktree(lock)).toThrow("Use a separate worktree");
    release();
    lockWorktree(lock)();
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

describe("E2E server port", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    [undefined, 3100],
    ["1024", 1024],
    ["3200", 3200],
    ["65535", 65535],
  ] as const)("uses E2E_PORT %s for the server and the base URL", async (value, port) => {
    vi.stubEnv("E2E_PORT", value);
    vi.resetModules();
    const env = await import("../e2e/support/env");
    expect(env.E2E_PORT).toBe(port);
    expect(env.BASE_URL).toBe("http://localhost:" + port);
    expect(env.serverEnv(TEST_URL).BETTER_AUTH_URL).toBe(env.BASE_URL);
    vi.stubEnv("SERVER_LOG_KEY", "/tmp/synthetic-e2e/server.log");
    const { default: config } = await import("../../playwright.config");
    expect(config.outputDir).toBe(`test-results/e2e-${port}`);
  });

  it.each(["", "1023", "65536", "3200.5", "3e3", "0xc1c", " 3200", "abc"])(
    "rejects E2E_PORT %j",
    async (value) => {
      vi.stubEnv("E2E_PORT", value);
      vi.resetModules();
      await expect(import("../e2e/support/env")).rejects.toThrow(
        "E2E_PORT must be a whole number from 1024 to 65535.",
      );
    },
  );
});

describe("E2E server environment", () => {
  beforeEach(() => vi.stubEnv(SERVER_LOG_KEY, "/tmp/synthetic-e2e/server.log"));
  afterEach(() => vi.unstubAllEnvs());
  it("gives the server the guarded test URL as DATABASE_URL and DIRECT_URL", () => {
    const env = serverEnv(TEST_URL);
    expect(env.DATABASE_URL).toBe(TEST_URL);
    expect(env.DIRECT_URL).toBe(TEST_URL);
    expect(env.__NEXT_PROCESSED_ENV).toBe("true");
    expect(env.AUTH_TRUSTED_PROXY).toBe("none");
    expect(env.TRUSTED_PROXY_HOPS).toBe("0");
    expect(env.MAIL_TRANSPORT).toBe("capture");
  });

  it("does not pass other variables of the shell to the server", () => {
    const expected = serverEnv(TEST_URL);
    const env = childEnv({ ...SHELL, [SERVER_ENV_KEY]: JSON.stringify(expected) });

    expect(Object.keys(env).sort()).toEqual(
      [...Object.keys(expected), ...PASSTHROUGH_KEYS.filter((key) => key in SHELL)].sort(),
    );
    for (const [key, value] of Object.entries(expected)) expect(env[key]).toBe(value);
    expect(env.PATH).toBe(SHELL.PATH);
    // No value of the shell reaches the server, except the passed system variables.
    const shellValues = Object.entries(SHELL)
      .filter(
        ([key, value]) => value !== "" && !(PASSTHROUGH_KEYS as readonly string[]).includes(key),
      )
      .map(([, value]) => value)
      .filter((value) => value !== TEST_URL);
    for (const value of Object.values(env)) expect(shellValues).not.toContain(value);
    expect(env).not.toHaveProperty(SERVER_ENV_KEY);
    expect(env).not.toHaveProperty("TEST_DATABASE_URL");
    expect(env).not.toHaveProperty("NODE_OPTIONS");
    expect(env).not.toHaveProperty("NODE_ENV");
  });

  it("stops when the server values are missing or the database URLs differ", () => {
    expect(() => childEnv({ PATH: "/usr/bin" })).toThrow(/is not set/);
    const differ = { ...serverEnv(TEST_URL), DIRECT_URL: SHELL.DIRECT_URL };
    expect(() => childEnv({ [SERVER_ENV_KEY]: JSON.stringify(differ) })).toThrow(
      /must be the same test database URL/,
    );
    expect(() => childEnv({ [SERVER_ENV_KEY]: "[]" })).toThrow(/not a JSON object/);
  });

  it("keeps Stripe keys out of the default browser run and prevents SDK access when billing is enabled", () => {
    const shell = {
      ...SHELL,
      STRIPE_SECRET_KEY: "sk_test_shell",
      STRIPE_WEBHOOK_SECRET: "whsec_shell",
      STRIPE_PRO_PRICE_ID: "price_shell",
    };
    vi.stubEnv("DEVWS_E2E_BILLING_ENABLED", "0");
    const disabled = childEnv({ ...shell, [SERVER_ENV_KEY]: JSON.stringify(serverEnv(TEST_URL)) });
    expect(parseBillingEnv(disabled)).toEqual({ enabled: false });
    expect(disabled).not.toHaveProperty("STRIPE_SECRET_KEY");

    vi.stubEnv("DEVWS_E2E_BILLING_ENABLED", "1");
    const enabled = childEnv({ ...shell, [SERVER_ENV_KEY]: JSON.stringify(serverEnv(TEST_URL)) });
    expect(enabled.STRIPE_SECRET_KEY).not.toBe(shell.STRIPE_SECRET_KEY);
    expect(enabled.STRIPE_WEBHOOK_SECRET).not.toBe(shell.STRIPE_WEBHOOK_SECRET);
    expect(enabled.STRIPE_PRO_PRICE_ID).not.toBe(shell.STRIPE_PRO_PRICE_ID);
    const config = parseBillingEnv(enabled);
    if (!config.enabled) throw new Error("Expected synthetic billing configuration.");
    expect(() => createStripeBillingClient(config)).toThrow(
      "A Stripe test-mode API key is required.",
    );
  });
});

describe("startFailureMessage", () => {
  it("gives the exit code and the path of the server output, and the recovery section", () => {
    const message = startFailureMessage(1, "/tmp/devws-e2e-abc/server.log");
    expect(message).toContain("exit code 1");
    expect(message).toContain("/tmp/devws-e2e-abc/server.log");
    expect(message).toContain('docs/testing.md, "The E2E server does not start"');
  });
});
