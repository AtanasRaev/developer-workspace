import { GitHubRepositoryName } from "@devws/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configuredApp, requireApp } from "@/modules/github-repositories/app";
import { discover, verifyAccess } from "@/modules/github-repositories/app-provider";
import { authorization, code, fakeApp, lookup, repo } from "../setup/github-app";
import { installation } from "../setup/github-pilot";

vi.mock("@/lib/env/server", () => ({
  getAuthEnv: () => ({ BETTER_AUTH_URL: "http://localhost:3000" }),
}));
let server: ReturnType<typeof fakeApp>;
const target = {
  installationId: 22,
  accountId: 33,
  accountType: "User",
  repositoryId: 44,
  visibility: "private",
  githubUserId: 55,
} as const;
beforeEach(() => {
  server = fakeApp();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["ID", "SLUG", "CLIENT_ID", "CLIENT_SECRET", "PRIVATE_KEY"])(
  "disables invalid or missing %s",
  (key) => {
    vi.stubEnv("GITHUB_APP_" + key, "");
    expect(configuredApp()).toBeNull();
    vi.stubEnv("GITHUB_APP_" + key, "../bad");
    expect(configuredApp()).toBeNull();
  },
);
it("accepts a legacy client ID with a version prefix", () => {
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1." + "a".repeat(16));
  expect(configuredApp()).not.toBeNull();
});
it("keeps production off", () => {
  vi.stubEnv("DEVWS_DEPLOYMENT", "production");
  expect(configuredApp()).toBeNull();
});
it("permits managed users and rejects unsafe owner and repository paths", () => {
  expect(GitHubRepositoryName.safeParse("owner_org/repo").success).toBe(true);
  for (const name of ["x/..", "owner_org/../x", "x/y%2fz", "a_b/foo#", "_a/x", "x/y\n", "x/y?"])
    expect(GitHubRepositoryName.safeParse(name).success).toBe(false);
});
it.each([...authorization, ...lookup])(
  "fails closed at %s without provider error details",
  async (path) => {
    const app = requireApp();
    for (const respond of [
      () => new Response("bad json"),
      () => Response.json({}),
      () => new Response(" ".repeat(2 * 1024 * 1024 + 1)),
      () => {
        throw new DOMException("timeout", "TimeoutError");
      },
      () => new Response(null, { status: 401 }),
      () =>
        new Response(null, {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-accepted-github-permissions": "metadata=read",
          },
        }),
      () => new Response(null, { status: 429 }),
      () => new Response(null, { status: 502 }),
      () => new Response(null, { status: 302, headers: { location: "https://example.com" } }),
    ]) {
      server.handlers[path] = respond;
      if (authorization.includes(path))
        expect(await discover(app, "state", code)).toEqual({
          status: "failed",
          reason: "provider",
        });
      else expect(await verifyAccess(app, target)).toEqual({ status: "unavailable" });
    }
    server.handlers[path] = () => new Response(null, { status: 404 });
    if (authorization.includes(path))
      expect(await discover(app, "state", code)).toEqual({ status: "failed", reason: "provider" });
    else expect((await verifyAccess(app, target)).status).toBe("lost");
  },
);
it("bounds installations, pages and candidate count", async () => {
  const app = requireApp();
  server.handlers["/user/installations"] = () =>
    Response.json({ total_count: 500, installations: Array(10).fill(installation) });
  server.handlers["/user/installations/22/repositories"] = () =>
    Response.json({ total_count: 0, repositories: [] });
  expect(await discover(app, "state", code)).toEqual({
    status: "install_required",
    incomplete: true,
  });
  expect(server.calls.mock.calls.filter(([url]) => url.includes("/repositories?"))).toHaveLength(8);
  server.handlers["/user/installations/22/repositories"] = (url) =>
    Response.json({
      total_count: 300,
      repositories: Array.from({ length: 25 }, (_, i) => ({
        ...repo,
        id: Number(url.searchParams.get("page")) * 25 + i,
      })),
    });
  const result = await discover(app, "state", code);
  expect(result).toMatchObject({ status: "choose", incomplete: true });
  if (result.status === "choose") expect(result.candidates).toHaveLength(100);
});
it("accepts only approved repository read permissions", async () => {
  const permissions = {
    metadata: "read",
    pull_requests: "read",
    contents: "read",
    issues: "read",
    checks: "read",
    statuses: "read",
  };
  const app = requireApp();
  server.handlers[lookup[0]!] = () => Response.json({ ...installation, permissions });
  expect((await verifyAccess(app, target)).status).toBe("verified");
  for (const extra of [
    { members: "read" },
    { organization_administration: "read" },
    { issues: "write" },
    { actions: "read" },
    { metadata: "write" },
  ]) {
    server.handlers[lookup[0]!] = () =>
      Response.json({ ...installation, permissions: { ...permissions, ...extra } });
    expect(await verifyAccess(app, target)).toEqual({ status: "lost", reason: "access_denied" });
  }
});

it("distinguishes a secondary limit from a clear denial", async () => {
  for (const [message, status] of [
    ["secondary rate limit", "unavailable"],
    ["Resource not accessible by integration", "lost"],
  ]) {
    server.handlers[lookup[4]!] = () =>
      Response.json(
        { message },
        { status: 403, headers: { "x-accepted-github-permissions": "metadata=read" } },
      );
    expect((await verifyAccess(requireApp(), target)).status).toBe(status);
  }
});
