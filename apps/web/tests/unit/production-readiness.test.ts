import { afterEach, expect, it, vi } from "vitest";
import { apiRequest } from "../setup/api-request";
import { captureLogs } from "../setup/logs";

const { query } = vi.hoisted(() => ({ query: vi.fn(async () => [{ utc: true }]) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ $queryRaw: query }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([
  {
    allowlist: "invalid-allowlist",
    status: 503,
    result: { error: { code: "SERVICE_UNAVAILABLE" } },
    queries: 0,
  },
  {
    allowlist: "owner@example.com",
    status: 200,
    result: { data: { status: "ready" } },
    queries: 1,
  },
])(
  "returns $status for a production allowlist of $allowlist",
  async ({ allowlist, status, result, queries }) => {
    vi.resetModules();
    query.mockClear();
    vi.stubEnv("DEVWS_DEPLOYMENT", "production");
    vi.stubEnv("BETTER_AUTH_URL", "https://stable.example.com");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("AUTH_TRUSTED_PROXY", "vercel");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", allowlist);
    vi.stubEnv("ALLOW_OPEN_REGISTRATION", undefined);
    vi.stubEnv("EMAIL_CAPTURE_DIR", undefined);
    vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", "resend");
    vi.stubEnv("EMAIL_VERIFICATION_FROM", "sender@example.invalid");
    vi.stubEnv("RESEND_API_KEY", "re_synthetic");
    vi.stubEnv("BETTER_AUTH_TRUSTED_ORIGINS", undefined);
    vi.stubEnv("BETTER_AUTH_SECRETS", undefined);
    vi.stubEnv("BETTER_AUTH_TELEMETRY", undefined);
    vi.stubEnv("BETTER_AUTH_TELEMETRY_ENDPOINT", undefined);
    const logs = captureLogs();
    try {
      const { GET } = await import("@/app/api/v1/ready/route");
      const response = await apiRequest(GET, "/ready");
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject(result);
      expect(query).toHaveBeenCalledTimes(queries);
    } finally {
      logs.restore();
    }
  },
);
