import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  createAuth,
  DISABLED_AUTH_PATHS,
  ENABLED_AUTH_PATHS,
  isDisabledParameterizedRequest,
} from "@/lib/auth";

// The instance is not used for requests. A client object is not necessary to read the endpoints.
const auth = createAuth(
  {
    BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-0001",
    BETTER_AUTH_URL: "http://localhost:3000",
    SIGNUP_ALLOWED_EMAILS: "",
    AUTH_TRUSTED_PROXY: "none",
  },
  {} as PrismaClient,
);

interface EndpointShape {
  path?: string;
  options?: { metadata?: { SERVER_ONLY?: boolean } };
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

  it("enable only the four endpoints of v0.0.3", () => {
    expect([...ENABLED_AUTH_PATHS].sort()).toEqual([
      "/get-session",
      "/sign-in/email",
      "/sign-out",
      "/sign-up/email",
    ]);
  });

  it("put every static disabled path into disabledPaths", () => {
    const staticPaths = DISABLED_AUTH_PATHS.filter((path) => !path.includes("/:"));
    expect([...(auth.options.disabledPaths ?? [])].sort()).toEqual([...staticPaths].sort());
  });
});

describe("isDisabledParameterizedRequest", () => {
  it.each([
    "http://localhost:3000/api/auth/callback/google",
    "http://localhost:3000/api/auth/callback/google/",
    "http://localhost:3000/api/auth/callback/google?code=x&state=y",
    "http://localhost:3000/api/auth/reset-password/some-token",
    "http://localhost:3000/api/auth/reset-password/some-token?callbackURL=/",
  ])("matches %s", (url) => {
    expect(isDisabledParameterizedRequest(url)).toBe(true);
  });

  it.each([
    "http://localhost:3000/api/auth/sign-in/email",
    "http://localhost:3000/api/auth/get-session",
    "http://localhost:3000/api/auth/reset-password",
    "http://localhost:3000/api/auth/callback",
    "http://localhost:3000/other/callback/google",
    "not a url",
  ])("does not match %s", (url) => {
    expect(isDisabledParameterizedRequest(url)).toBe(false);
  });
});
