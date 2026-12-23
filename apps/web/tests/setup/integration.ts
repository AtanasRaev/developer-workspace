import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Socket } from "node:net";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, vi } from "vitest";
import { assertTestDatabaseUrl } from "../../prisma/db-target-guard";

// Load apps/web/.env for local runs. Values that are already set (CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

// Keep the original targets for checks on the address of an open connection.
const otherUrls = [process.env.DATABASE_URL, process.env.DIRECT_URL];
const testUrl = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL, otherUrls);

export function loopbackTestUrl(client: Client) {
  const { stream } = client.connection;
  const address = stream instanceof Socket && stream.remoteAddress;
  if (address !== "127.0.0.1" && address !== "::1")
    throw new Error("The test connection must use IPv4 or IPv6 loopback.");
  const url = new URL(testUrl);
  url.hostname = address === "::1" ? "[::1]" : address;
  url.port = String(client.port);
  return assertTestDatabaseUrl(url.href, otherUrls);
}

// Application code reads DATABASE_URL. During integration tests it must be the test database.
process.env.DATABASE_URL = testUrl;
delete process.env.DIRECT_URL;

// Synthetic authentication values for tests. They are not secrets and are used only here.
// The developer's .env does not need authentication values to run the tests.
process.env.BETTER_AUTH_SECRET = randomBytes(24).toString("base64url");
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.SIGNUP_ALLOWED_EMAILS = "owner@example.com, Second@Example.COM ";
// Most tests need one rate-limit counter per client IP, so the default instance trusts the
// single-value X-Forwarded-For header as on Vercel. auth-client-ip.test.ts covers both modes.
process.env.AUTH_TRUSTED_PROXY = "vercel";
process.env.TRUSTED_PROXY_HOPS = "0";
// App tests must supply their own synthetic credentials.
for (const name of ["ID", "CLIENT_ID", "CLIENT_SECRET", "PRIVATE_KEY", "SLUG"])
  delete process.env["GITHUB_APP_" + name];
// Each billing test enables the feature with synthetic values and injects its own client.
process.env.STRIPE_SECRET_KEY = "";
process.env.STRIPE_WEBHOOK_SECRET = "";
process.env.STRIPE_PRO_PRICE_ID = "";
vi.mock("@/modules/billing/stripe-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/billing/stripe-client")>()),
  createStripeBillingClient: vi.fn(() => {
    throw new Error("Inject a fake Stripe client for billing tests.");
  }),
}));

const capture = mkdtempSync(join(tmpdir(), "devws-integration-mail-"));
process.env.DEVWS_TEST_MAIL_DIR = capture;
// Keep real mail settings and delivery out of the database suites.
vi.mock("@/modules/identity/verification-mail", async () => {
  const { captureMail } = await import("@/modules/identity/mail-capture");
  return {
    sendAuthLink: (email: string, kind: "verify" | "reset", link: string) =>
      captureMail(process.env.DEVWS_TEST_MAIL_DIR!, kind, email, link),
    getVerificationMailer:
      () =>
      ({ to, code }: { to: string; code: string }) =>
        captureMail(process.env.DEVWS_TEST_MAIL_DIR!, "invitation", to, code),
  };
});
afterAll(() => rmSync(capture, { recursive: true, force: true }));
