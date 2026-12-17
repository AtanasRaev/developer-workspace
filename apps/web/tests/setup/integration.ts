import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { assertTestDatabaseUrl } from "../../prisma/db-target-guard";

// Load apps/web/.env for local runs. Values that are already set (CI) are not overwritten.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const testUrl = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL, [
  process.env.DATABASE_URL,
  process.env.DIRECT_URL,
]);

// Application code reads DATABASE_URL. During integration tests it must be the test database.
process.env.DATABASE_URL = testUrl;
delete process.env.DIRECT_URL;

// Synthetic authentication values for tests. They are not secrets and are used only here.
// The developer's .env does not need authentication values to run the tests.
process.env.BETTER_AUTH_SECRET = "test-only-secret-not-for-production-use-0001";
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.SIGNUP_ALLOWED_EMAILS = "owner@example.com, Second@Example.COM ";
// Most tests need one rate-limit counter per client IP, so the default instance trusts the
// single-value X-Forwarded-For header as on Vercel. auth-client-ip.test.ts covers both modes.
process.env.AUTH_TRUSTED_PROXY = "vercel";
process.env.TRUSTED_PROXY_HOPS = "0";

const capture = mkdtempSync(join(tmpdir(), "devws-integration-mail-"));
process.env.EMAIL_CAPTURE_DIR = capture;
for (const name of [
  "EMAIL_VERIFICATION_TRANSPORT",
  "RESEND_API_KEY",
  "VERCEL",
  "VERCEL_ENV",
  "DEVWS_DEPLOYMENT",
]) {
  delete process.env[name];
}
afterAll(() => rmSync(capture, { recursive: true, force: true }));
