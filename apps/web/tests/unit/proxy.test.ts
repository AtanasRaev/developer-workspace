import { NextRequest } from "next/server";
import { getRedirectUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, isAppPath, proxy } from "@/proxy";
import { ADMIN_DENIAL_HEADER } from "@/lib/security/admin-routing";

const BASE = "http://localhost:3000";
const PUBLIC_ORIGIN = "https://workspace.example.invalid";
const readPageSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/page-session", () => ({ readPageSession }));
const { readPlatformAdmin } = vi.hoisted(() => ({ readPlatformAdmin: vi.fn() }));

vi.mock("@/modules/plans/authorization", () => ({ readPlatformAdmin }));

vi.mock("@/lib/env/server", () => ({
  getAuthEnv: () => ({ BETTER_AUTH_URL: PUBLIC_ORIGIN }),
}));

function request(path: string, cookie?: string): NextRequest {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}${path}`, { headers });
}

function nonceOf(policy: string | null): string | undefined {
  return policy?.match(/'nonce-([^']+)'/)?.[1];
}

describe("proxy: optimistic session check", () => {
  it.each(["/app", "/app/settings"])("redirects %s without a session cookie", async (path) => {
    const response = await proxy(request(path));
    expect(response.status).toBe(307);
    expect(getRedirectUrl(response)).toBe(`${PUBLIC_ORIGIN}/sign-in`);
  });

  it("uses the configured origin regardless of the incoming host and protocol", async () => {
    const response = await proxy(
      new NextRequest(`${BASE}/app`, {
        headers: {
          host: "other.example.invalid",
          "x-forwarded-host": "other.example.invalid",
          "x-forwarded-proto": "http",
          forwarded: "host=other.example.invalid;proto=http",
        },
      }),
    );
    expect(getRedirectUrl(response)).toBe(`${PUBLIC_ORIGIN}/sign-in`);
  });

  it.each([
    "__Host-better-auth.session_token=abc.def",
    "other=1; __Host-better-auth.session_token=abc.def",
  ])("lets /app through with the cookie %s", async (cookie) => {
    const response = await proxy(request("/app", cookie));
    expect(getRedirectUrl(response)).toBeNull();
    expect(response.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-/);
  });

  it("does not accept another cookie as a session", async () => {
    const response = await proxy(request("/app", "__Secure-better-auth.session_token=abc"));
    expect(getRedirectUrl(response)).toBe(`${PUBLIC_ORIGIN}/sign-in`);
  });

  it.each(["/sign-in", "/sign-up", "/"])(
    "never redirects %s, also with a session cookie",
    async (path) => {
      for (const cookie of [undefined, "better-auth.session_token=abc.def"]) {
        expect(getRedirectUrl(await proxy(request(path, cookie)))).toBeNull();
      }
    },
  );

  it("does not treat /application as an app path", async () => {
    expect(isAppPath("/application")).toBe(false);
    expect(getRedirectUrl(await proxy(request("/application")))).toBeNull();
  });
});

describe("proxy: platform access", () => {
  it.each(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"])(
    "redirects %s before it checks platform access",
    async (method) => {
      readPlatformAdmin.mockReset().mockResolvedValue(null);
      for (const path of ["/admin", "/admin/users/invalid"]) {
        const response = await proxy(
          new NextRequest(`${BASE}${path}/`, { method, headers: { cookie: "session=fixture" } }),
        );
        expect(response.status).toBe(308);
        expect(getRedirectUrl(response)).toBe(`${BASE}${path}`);
      }
      expect(readPlatformAdmin).not.toHaveBeenCalled();
    },
  );

  it.each(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"])(
    "checks platform access once before routing %s in the admin pages",
    async (method) => {
      readPlatformAdmin.mockReset().mockResolvedValue(null);
      const paths = ["/admin?limit=0", "/admin/users/invalid", "/admin/missing"];
      for (const path of paths) {
        const input = new NextRequest(`${BASE}${path}`, {
          method,
          headers: { cookie: "session=fixture" },
        });
        const response = await proxy(input);
        expect(readPlatformAdmin).toHaveBeenLastCalledWith(input);
        expect(response.headers.get(`x-middleware-request-${ADMIN_DENIAL_HEADER}`)).toBe("1");
      }
      expect(readPlatformAdmin).toHaveBeenCalledTimes(paths.length);
    },
  );

  it("removes a denial header supplied by a caller with platform access", async () => {
    readPlatformAdmin.mockReset().mockResolvedValue({ userId: "admin" });
    const input = new NextRequest(`${BASE}/admin/users/fixture`, {
      headers: { cookie: "session=fixture", [ADMIN_DENIAL_HEADER]: "1" },
    });
    const response = await proxy(input);
    expect(response.headers.has(`x-middleware-request-${ADMIN_DENIAL_HEADER}`)).toBe(false);
  });

  it("uses the same denial for an anonymous request without a database check", async () => {
    readPlatformAdmin.mockClear();
    const response = await proxy(request("/admin/users/invalid"));
    expect(readPlatformAdmin).not.toHaveBeenCalled();
    expect(response.headers.get(`x-middleware-request-${ADMIN_DENIAL_HEADER}`)).toBe("1");
  });
});

describe("proxy: Content Security Policy", () => {
  it("sets the policy on the response and passes the same nonce to Next.js", async () => {
    const response = await proxy(request("/"));
    const policy = response.headers.get("content-security-policy");
    const nonce = nonceOf(policy);
    expect(nonce).toBeDefined();
    // NextResponse.next({ request: { headers } }) forwards request headers as x-middleware-request-*.
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
  });

  it("uses a new nonce for each request", async () => {
    const a = nonceOf((await proxy(request("/"))).headers.get("content-security-policy"));
    const b = nonceOf((await proxy(request("/"))).headers.get("content-security-policy"));
    expect(a).not.toBe(b);
  });
});

describe("proxy: matcher", () => {
  it.each([
    "/",
    "/sign-in",
    "/sign-up",
    "/app",
    "/app/x",
    "/api-docs",
    "/apple",
    "/does-not-exist",
  ])("runs for the page %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  it.each([
    "/api",
    "/api/v1/me",
    "/_next/static/chunks/app.js",
    "/_next/image?url=x",
    "/favicon.ico",
  ])("runs for %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });

  it("leaves auth handlers to the forwarding header rewrite", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/auth/get-session" })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/auth/get-session/" })).toBe(true);
  });

  it.each(["/app", "/sign-in"])(
    "runs for next/link prefetch requests (next-router-prefetch) on %s",
    (url) => {
      expect(
        unstable_doesMiddlewareMatch({
          config,
          url,
          headers: { "next-router-prefetch": "1", rsc: "1" },
        }),
      ).toBe(true);
    },
  );

  it("has no header conditions in the matcher", () => {
    expect(config.matcher.every((entry) => typeof entry === "string")).toBe(true);
  });

  it("runs for a document request with a purpose: prefetch header", () => {
    expect(
      unstable_doesMiddlewareMatch({ config, url: "/sign-in", headers: { purpose: "prefetch" } }),
    ).toBe(true);
  });
});

it("redirects a trailing slash before route handling and keeps the query", async () => {
  const response = await proxy(request("/api/v1/health/?format=json"));
  expect(response.status).toBe(308);
  expect(getRedirectUrl(response)).toBe(`${BASE}/api/v1/health?format=json`);
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
});

describe("proxy: HSTS", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { vercel: "1", hops: "0", scheme: "https", enabled: true },
    { vercel: "1", hops: "0", scheme: "http", enabled: false },
    { vercel: "0", hops: "1", scheme: "https", enabled: true },
    { vercel: "0", hops: "1", scheme: "http", enabled: false },
    { vercel: "0", hops: "1", scheme: "https, http", enabled: false },
    { vercel: "0", hops: "0", scheme: "https", enabled: false },
  ])(
    "uses the trusted public scheme ($vercel, $hops, $scheme)",
    async ({ vercel, hops, scheme, enabled }) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("VERCEL", vercel);
      vi.stubEnv("TRUSTED_PROXY_HOPS", hops);
      for (const path of ["/", "/api/v1/health", "/app", "/api/unknown/"]) {
        const response = await proxy(
          new NextRequest(`${BASE}${path}`, { headers: { "x-forwarded-proto": scheme } }),
        );
        expect(response.headers.get("strict-transport-security")).toBe(
          enabled ? "max-age=31536000" : null,
        );
      }
    },
  );
});

it.each(["/app/tasks", "/admin/users/invalid"])(
  "marks a different account even when access to %s is denied",
  async (path) => {
    readPlatformAdmin.mockResolvedValue(null);
    const input = request(path, "__Host-better-auth.session_token=abc.def");
    input.headers.set("rsc", "1");
    input.headers.set("x-expected-user-id", "original");
    for (const userId of ["original", "other"]) {
      readPageSession.mockResolvedValue({ userId });
      const response = await proxy(input);
      expect(readPageSession).toHaveBeenCalledWith(input.headers, { readOnly: true });
      expect(response.headers.get("x-account-changed")).toBe(userId === "original" ? null : "1");
      if (path.startsWith("/admin"))
        expect(response.headers.get("x-middleware-request-" + ADMIN_DENIAL_HEADER)).toBe("1");
    }
  },
);
