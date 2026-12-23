import { GitHubRepositoryName } from "@devws/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configuredApp, requireApp } from "@/modules/github-repositories/app";
import { discover, verifyAccess } from "@/modules/github-repositories/app-provider";
import {
  authorization,
  code,
  fakeApp,
  lookup,
  repo,
  installation,
  answers,
  listing,
} from "../setup/github-app";

vi.mock("@/lib/db", () => ({
  getDb: () => ({ $queryRaw: async () => [], $executeRaw: async () => 1 }),
}));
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
        expect(await discover(app, "state", code)).toMatchObject({
          status: "failed",
          reason: "provider",
          incomplete: true,
        });
      else expect(await verifyAccess(app, target)).toEqual({ status: "unavailable" });
    }
    server.handlers[path] = () => new Response(null, { status: 404 });
    if (authorization.includes(path))
      expect(await discover(app, "state", code)).toMatchObject({
        status: "failed",
        reason: "provider",
        incomplete: true,
      });
    else
      expect((await verifyAccess(app, target)).status).toBe(
        [lookup[1], lookup[2]].includes(path) ? "unavailable" : "lost",
      );
  },
);
it("bounds installations, pages and candidate count", async () => {
  const app = requireApp();
  server.handlers["/user/installations"] = () =>
    Response.json({
      total_count: 500,
      installations: Array.from({ length: 10 }, (_, i) => ({ ...installation, id: 22 + i })),
    });
  for (let id = 22; id < 32; id++)
    server.handlers[`/user/installations/${id}/repositories`] = () => Response.json(listing);
  expect(await discover(app, "state", code)).toMatchObject({
    status: "choose",
    incomplete: true,
    reason: "limit",
  });
  expect(server.calls.mock.calls.filter(([url]) => url.includes("/repositories?"))).toHaveLength(8);
  server.handlers["/user/installations/22/repositories"] = (url) =>
    Response.json({
      total_count: 301,
      repositories: Array.from({ length: 100 }, (_, i) => ({
        ...repo,
        id: Number(url.searchParams.get("page")) * 100 + i,
      })),
    });
  const result = await discover(app, "state", code);
  expect(result).toMatchObject({ status: "choose", incomplete: true });
  if (result.status === "choose") expect(result.candidates).toHaveLength(300);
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

it("skips individual invalid records, other Apps and repositories below write", async () => {
  server.handlers[authorization[2]!] = () =>
    Response.json({
      total_count: 3,
      installations: [
        { ...installation, account: { id: 123, slug: "enterprise" } },
        { ...installation, id: 23, app_id: 12 },
        installation,
      ],
    });
  server.handlers[authorization[3]!] = () =>
    Response.json({
      total_count: 3,
      repositories: [
        { ...repo, full_name: "bad.owner/Name" },
        { ...repo, permissions: { admin: false, push: false, pull: true } },
        repo,
      ],
    });
  const result = await discover(requireApp(), "state", code);
  expect(result).toMatchObject({
    status: "choose",
    incomplete: true,
    omittedBelowWrite: true,
    candidates: [{ repositoryId: 44 }],
  });
  expect(server.calls.mock.calls.some(([url]) => url.includes("/23/"))).toBe(false);
});

it.each(["timeout", "server", "malformed"])(
  "keeps earlier choices on a later %s",
  async (failure) => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      ...repo,
      id: i + 1,
      full_name: "owner_org/Repo" + i,
    }));
    server.handlers[authorization[3]!] = (url) => {
      if (url.searchParams.get("page") === "1")
        return Response.json({ total_count: 101, repositories: page });
      if (failure === "timeout") throw new DOMException("timeout", "TimeoutError");
      return Response.json({}, { status: failure === "server" ? 502 : 200 });
    };
    const result = await discover(requireApp(), "state", code);
    expect(result).toMatchObject({ status: "choose", incomplete: true, reason: "provider" });
    if (result.status === "choose") expect(result.candidates).toHaveLength(100);
  },
);

it("retains a valid installation when another fails and never suggests installation on failure", async () => {
  const app = requireApp();
  server.handlers[authorization[2]!] = () =>
    Response.json({ total_count: 2, installations: [installation, { ...installation, id: 23 }] });
  server.handlers["/user/installations/23/repositories"] = () =>
    new Response(null, { status: 502 });
  expect(await discover(app, "state", code)).toMatchObject({ status: "choose", incomplete: true });
  server.handlers[authorization[3]!] = () => Response.json({ total_count: 1, repositories: [{}] });
  expect(await discover(app, "state", code)).toMatchObject({
    status: "failed",
    reason: "provider",
    incomplete: true,
  });
  delete server.handlers[authorization[2]!];
  server.handlers[authorization[3]!] = () =>
    Response.json({
      total_count: 1,
      repositories: [{ ...repo, permissions: { admin: false, push: false, pull: true } }],
    });
  expect(await discover(app, "state", code)).toEqual({
    status: "failed",
    reason: "below_write",
    incomplete: false,
    omittedBelowWrite: true,
  });
});

it("rejects unexpected discovery statuses and OAuth errors", async () => {
  const app = requireApp();
  for (const path of authorization) {
    server.handlers[path] = () =>
      Response.json(answers[path as keyof typeof answers], { status: 201 });
    expect(await discover(app, "state", code)).toMatchObject({
      status: "failed",
      reason: "provider",
      incomplete: true,
    });
    if (path === authorization[0])
      expect(server.calls.mock.calls.at(-1)?.[1].method).toBe("DELETE");
    delete server.handlers[path];
  }
  server.handlers[authorization[0]!] = () =>
    Response.json({
      error: "bad_verification_code",
      error_description: "The code passed is incorrect or expired.",
      error_uri: "https://docs.github.com/apps",
    });
  expect(await discover(app, "state", code)).toMatchObject({
    status: "failed",
    reason: "provider",
    incomplete: true,
  });
});

it.each(["installations", "repositories"])(
  "reports a provider error for a short page of %s and keeps valid choices",
  async (field) => {
    const path = field === "installations" ? authorization[2]! : authorization[3]!;
    server.handlers[path] = () => Response.json({ total_count: 1, [field]: [] });
    expect(await discover(requireApp(), "state", code)).toMatchObject({
      status: "failed",
      reason: "provider",
      incomplete: true,
    });
    server.handlers[path] = () =>
      Response.json({ total_count: 2, [field]: [field === "installations" ? installation : repo] });
    expect(await discover(requireApp(), "state", code)).toMatchObject({
      status: "choose",
      candidates: [{ repositoryId: repo.id }],
      reason: "provider",
      incomplete: true,
    });
  },
);

it("reports the installation limit only when a full page has more results", async () => {
  const installations = Array.from({ length: 10 }, (_, i) => ({
    ...installation,
    id: 22 + i,
    suspended_at: "2026-01-01T00:00:00Z",
  }));
  for (const total_count of [10, 11]) {
    server.handlers[authorization[2]!] = () => Response.json({ total_count, installations });
    expect(await discover(requireApp(), "state", code)).toMatchObject({
      status: "failed",
      reason: total_count === 10 ? "suspended" : "limit",
    });
  }
});

it("reports the page limit when only the ninth installation has choices", async () => {
  const installs = Array.from({ length: 9 }, (_, i) => ({ ...installation, id: 22 + i }));
  server.handlers[authorization[2]!] = () =>
    Response.json({ total_count: 9, installations: installs });
  for (const { id } of installs)
    server.handlers[`/user/installations/${id}/repositories`] = () =>
      Response.json(id === 30 ? listing : { total_count: 0, repositories: [] });
  expect(await discover(requireApp(), "state", code)).toMatchObject({
    status: "failed",
    reason: "limit",
    incomplete: true,
  });
  expect(server.calls.mock.calls.some(([url]) => url.includes("/30/"))).toBe(false);
});

it("reports a timeout before the first repository request", async () => {
  const controller = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
  server.handlers[authorization[2]!] = () => {
    controller.abort();
    return Response.json({ total_count: 1, installations: [installation] });
  };
  expect(await discover(requireApp(), "state", code)).toMatchObject({
    status: "failed",
    reason: "provider",
    incomplete: true,
  });
});

it.each([
  ["suspended", { suspended_at: "2026-01-01T00:00:00Z" }],
  ["permissions", { permissions: { metadata: "read", issues: "write" } }],
  [
    "permissions",
    { suspended_at: "2026-01-01T00:00:00Z", permissions: { metadata: "read", issues: "write" } },
  ],
  ["provider", { app_id: 12 }],
] as const)("reports %s on failed and partial discovery for %j", async (reason, change) => {
  const installations = [{ ...installation, id: 23, ...change }];
  server.handlers[authorization[2]!] = () =>
    Response.json({ total_count: installations.length, installations });
  expect(await discover(requireApp(), "state", code)).toMatchObject({
    status: "failed",
    reason,
    incomplete: true,
  });
  server.handlers[authorization[2]!] = () =>
    Response.json({ total_count: 2, installations: [...installations, installation] });
  expect(await discover(requireApp(), "state", code)).toMatchObject({
    status: "choose",
    candidates: [{ repositoryId: repo.id, installationId: installation.id }],
    reason,
    incomplete: true,
  });
});

it.each(["public", "private", "internal"] as const)(
  "applies the same %s role rule to discovery and verification",
  async (visibility) => {
    const app = requireApp();
    for (const team of [true, false]) {
      for (const permission of ["admin", "maintain", "write", "triage", "read", "none"]) {
        const expected = (
          team && visibility !== "public" ? ["admin"] : ["admin", "maintain", "write"]
        ).includes(permission);
        const candidate = {
          ...repo,
          visibility,
          permissions: {
            admin: permission === "admin",
            maintain: permission === "maintain",
            push: permission === "write",
            triage: permission === "triage",
            pull: permission !== "none",
          },
        };
        server.handlers[authorization[3]!] = server.handlers[lookup[2]!] = () =>
          Response.json({ ...listing, repositories: [candidate] });
        server.handlers[lookup[4]!] = () =>
          Response.json({
            ...answers["/repos/owner_org/Example/collaborators/connector_org/permission"],
            permission,
          });
        expect(await discover(app, "state", code, team)).toMatchObject(
          expected
            ? { status: "choose", candidates: [{ role: permission }] }
            : { status: "failed", reason: "below_write" },
        );
        expect(await verifyAccess(app, { ...target, team, visibility })).toMatchObject(
          expected
            ? { status: "verified", repositoryRole: permission }
            : { status: "lost", reason: "role_lost" },
        );
      }
    }
  },
);
