import { NextRequest } from "next/server";
import { getRedirectUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import { config, isAppPath, proxy } from "@/proxy";

const BASE = "http://localhost:3000";
const PUBLIC_ORIGIN = "https://workspace.example.invalid";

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
  it.each(["/app", "/app/settings"])("redirects %s without a session cookie", (path) => {
    const response = proxy(request(path));
    expect(response.status).toBe(307);
    expect(getRedirectUrl(response)).toBe(`${PUBLIC_ORIGIN}/sign-in`);
  });

  it("uses the configured origin regardless of the incoming host and protocol", () => {
    const response = proxy(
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
  ])("lets /app through with the cookie %s", (cookie) => {
    const response = proxy(request("/app", cookie));
    expect(getRedirectUrl(response)).toBeNull();
    expect(response.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-/);
  });

  it("does not accept another cookie as a session", () => {
    const response = proxy(request("/app", "__Secure-better-auth.session_token=abc"));
    expect(getRedirectUrl(response)).toBe(`${PUBLIC_ORIGIN}/sign-in`);
  });

  it.each(["/sign-in", "/sign-up", "/"])(
    "never redirects %s, also with a session cookie",
    (path) => {
      for (const cookie of [undefined, "better-auth.session_token=abc.def"]) {
        expect(getRedirectUrl(proxy(request(path, cookie)))).toBeNull();
      }
    },
  );

  it("does not treat /application as an app path", () => {
    expect(isAppPath("/application")).toBe(false);
    expect(getRedirectUrl(proxy(request("/application")))).toBeNull();
  });
});

describe("proxy: Content Security Policy", () => {
  it("sets the policy on the response and passes the same nonce to Next.js", () => {
    const response = proxy(request("/"));
    const policy = response.headers.get("content-security-policy");
    const nonce = nonceOf(policy);
    expect(nonce).toBeDefined();
    // NextResponse.next({ request: { headers } }) forwards request headers as x-middleware-request-*.
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
  });

  it("uses a new nonce for each request", () => {
    const a = nonceOf(proxy(request("/")).headers.get("content-security-policy"));
    const b = nonceOf(proxy(request("/")).headers.get("content-security-policy"));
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
    "/api/auth/get-session",
    "/_next/static/chunks/app.js",
    "/_next/image?url=x",
    "/favicon.ico",
  ])("does not run for %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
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

it("redirects a trailing slash before route handling and keeps the query", () => {
  const response = proxy(request("/api/v1/health/?format=json"));
  expect(response.status).toBe(308);
  expect(getRedirectUrl(response)).toBe(`${BASE}/api/v1/health?format=json`);
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
});
