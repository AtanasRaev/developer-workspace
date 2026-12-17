import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createAuth,
  DISABLED_AUTH_PATHS,
  ENABLED_AUTH_PATHS,
  ENABLED_AUTH_ROUTES,
  rejectUnlistedAuthRequest,
} from "@/lib/auth";

// The instance is not used for requests. A client object is not necessary to read the endpoints.
const auth = createAuth(
  {
    BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-0001",
    BETTER_AUTH_URL: "http://localhost:3000",
    SIGNUP_ALLOWED_EMAILS: "",
    AUTH_TRUSTED_PROXY: "none",
    TRUSTED_PROXY_HOPS: 0,
  },
  {} as PrismaClient,
);

interface EndpointShape {
  path?: string;
  options?: { method?: string | string[]; metadata?: { SERVER_ONLY?: boolean } };
}

/** The paths that the Better Auth router serves (better-call skips SERVER_ONLY endpoints). */
function routedPaths(): string[] {
  return Object.values(auth.api as Record<string, EndpointShape>)
    .filter((endpoint) => endpoint.path && !endpoint.options?.metadata?.SERVER_ONLY)
    .map((endpoint) => endpoint.path!)
    .sort();
}

describe("Better Auth endpoints", () => {
  it("are all enabled or disabled explicitly (fails when an upgrade adds an endpoint)", () => {
    const known = [...ENABLED_AUTH_PATHS, ...DISABLED_AUTH_PATHS].sort();
    expect(routedPaths()).toEqual(known);
  });

  it("are not both enabled and disabled", () => {
    const overlap = ENABLED_AUTH_PATHS.filter((path) => DISABLED_AUTH_PATHS.includes(path));
    expect(overlap).toEqual([]);
    expect(new Set(DISABLED_AUTH_PATHS).size).toBe(DISABLED_AUTH_PATHS.length);
  });

  it("enable only the account and session endpoints", () => {
    expect([...ENABLED_AUTH_PATHS].sort()).toEqual([
      "/get-session",
      "/request-password-reset",
      "/reset-password",
      "/send-verification-email",
      "/sign-in/email",
      "/sign-out",
      "/sign-up/email",
      "/verify-email",
    ]);
  });

  it("put every static disabled path into disabledPaths", () => {
    const staticPaths = DISABLED_AUTH_PATHS.filter((path) => !path.includes("/:"));
    expect([...(auth.options.disabledPaths ?? [])].sort()).toEqual([...staticPaths].sort());
  });
});

describe("ENABLED_AUTH_ROUTES", () => {
  it("use only HTTP methods of the Better Auth endpoints", () => {
    const endpoints = Object.values(auth.api as Record<string, EndpointShape>);
    for (const [path, methods] of Object.entries(ENABLED_AUTH_ROUTES)) {
      const method = endpoints.find((candidate) => candidate.path === path)?.options?.method;
      const allowed = Array.isArray(method) ? method : [method];
      for (const enabled of methods) {
        expect({ path, enabled, allowed }).toEqual({
          path,
          enabled,
          allowed: expect.arrayContaining([path === "/verify-email" ? "GET" : enabled]),
        });
      }
    }
  });

  it("enable these methods", () => {
    expect(ENABLED_AUTH_ROUTES).toEqual({
      "/sign-up/email": ["POST"],
      "/sign-in/email": ["POST"],
      "/sign-out": ["POST"],
      "/get-session": ["GET"],
      "/send-verification-email": ["POST"],
      "/verify-email": ["POST"],
      "/request-password-reset": ["POST"],
      "/reset-password": ["POST"],
    });
  });
});

describe("rejectUnlistedAuthRequest", () => {
  const request = (method: string, path: string) =>
    new Request(`http://localhost:3000${path}`, { method });

  it.each([
    ["POST", "/api/auth/sign-up/email"],
    ["POST", "/api/auth/sign-in/email"],
    ["POST", "/api/auth/sign-in/email?callbackURL=/"],
    ["POST", "/api/auth/sign-out"],
    ["GET", "/api/auth/get-session"],
    ["GET", "/api/auth/get-session?disableCookieCache=true"],
  ])("lets %s %s through", (method, path) => {
    expect(rejectUnlistedAuthRequest(request(method, path))).toBeNull();
  });

  it.each([
    "/api/auth/unknown",
    "/api/auth/sign-in/x",
    "/api/auth/sign-in/email/",
    "/api/auth/sign-in/email//",
    "/api/auth//sign-in/email",
    "/api/auth/SIGN-IN/EMAIL",
    "/api/auth/sign%2Din/email",
    "/api/auth/x/../sign-in/email/x",
    "/api/auth/",
    "/api/auth",
    "/api/authsign-in/email",
    "/other/sign-in/email",
    "/api/auth/constructor",
    "/api/auth/__proto__",
    "/api/auth/list-sessions",
    "/api/auth/callback/google",
    "/api/auth/reset-password/some-token",
  ])("returns 404 for %s", async (path) => {
    const res = rejectUnlistedAuthRequest(request("POST", path));
    expect(res?.status).toBe(404);
    expect(await res?.text()).toBe("Not Found");
  });

  it.each([
    ["GET", "/api/auth/sign-in/email", "POST"],
    ["GET", "/api/auth/sign-up/email", "POST"],
    ["GET", "/api/auth/sign-out", "POST"],
    ["POST", "/api/auth/get-session", "GET"],
    ["HEAD", "/api/auth/get-session", "GET"],
    ["PUT", "/api/auth/get-session", "GET"],
    ["DELETE", "/api/auth/sign-out", "POST"],
  ])("returns 405 for %s %s with Allow: %s", (method, path, allow) => {
    const res = rejectUnlistedAuthRequest(request(method, path));
    expect(res?.status).toBe(405);
    expect(res?.headers.get("Allow")).toBe(allow);
  });
});
