import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithRequestContext } from "@/lib/request-context";
import { getGitHubPilot, verifyGitHubRepository } from "@/modules/github-repositories/provider";
import {
  configureGitHubPilot,
  installation,
  mockGitHub,
  repository,
  repositoryUrl,
  token,
} from "../setup/github-pilot";

const workspaceId = "e94f86a3-b94b-40cb-99a2-302b8f5b0d64";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GitHub pilot diagnostics", () => {
  const marker = "synthetic-provider-data-never-log-this";
  const userId = "3b9491d3-6725-4eab-9f8c-bb4d7ceb2129";

  function capture() {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    return () => {
      const output = lines.join("");
      for (const secret of [marker, token, userId, "BEGIN PRIVATE KEY", repositoryUrl]) {
        expect(output).not.toContain(secret);
      }
      return lines.map((line) => JSON.parse(line));
    };
  }

  function assertFailure(entry: unknown, stage: string, outcome: string, httpStatus?: number) {
    expect(entry).toEqual({
      level: "warn",
      time: expect.any(String),
      event: "github.pilot_verification_failure",
      correlationId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      stage,
      outcome,
      ...(httpStatus !== undefined && { httpStatus }),
      msg: "GitHub pilot verification stage failed",
    });
  }

  it("reports invalid PEM before any request and omits the request context", async () => {
    const read = capture();
    const fetch = mockGitHub();
    configureGitHubPilot(workspaceId);
    vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", marker);
    const outcome = await runWithRequestContext({ requestId: marker, userId }, () =>
      verifyGitHubRepository(getGitHubPilot(workspaceId)!),
    );
    expect(outcome).toEqual({ status: "temporary_failure" });
    expect(fetch).not.toHaveBeenCalled();
    const entries = read();
    expect(entries).toHaveLength(1);
    assertFailure(entries[0], "pem_signing", "signing_error");
  });

  it.each([
    [
      "installation_lookup",
      "unexpected_http_status",
      401,
      { installation: () => new Response(marker, { status: 401 }) },
      "temporary_failure",
    ],
    [
      "installation_validation",
      "invalid_response",
      200,
      { installation: () => Response.json({ id: marker }) },
      "temporary_failure",
    ],
    [
      "installation_validation",
      "scope_mismatch",
      200,
      {
        installation: () =>
          Response.json({ ...installation, permissions: { metadata: "read", contents: marker } }),
      },
      "access_lost",
    ],
    [
      "token_issuance",
      "unexpected_http_status",
      403,
      { issue: () => new Response(marker, { status: 403 }) },
      "temporary_failure",
    ],
    [
      "token_issuance",
      "invalid_response",
      201,
      { issue: () => Response.json({ token, expires_at: marker }, { status: 201 }) },
      "temporary_failure",
    ],
    [
      "repository_lookup",
      "request_error",
      undefined,
      {
        repositories: () => {
          throw new Error(marker);
        },
      },
      "temporary_failure",
    ],
    [
      "repository_validation",
      "invalid_repository_url",
      200,
      {
        repositories: () =>
          Response.json({
            total_count: 1,
            repositories: [repository(undefined, { html_url: marker })],
          }),
      },
      "temporary_failure",
    ],
  ] as const)(
    "reports %s %s with only safe fields",
    async (stage, outcome, status, overrides, result) => {
      const read = capture();
      mockGitHub(overrides);
      expect(await verify()).toEqual({ status: result });
      const entries = read();
      expect(entries).toHaveLength(1);
      assertFailure(entries[0], stage, outcome, status);
    },
  );

  it("reports cleanup HTTP failure without changing a verified result", async () => {
    const read = capture();
    mockGitHub({ cleanup: () => new Response(marker, { status: 503 }) });
    expect(await verify()).toEqual({
      status: "verified",
      name: "TestOwner/TestRepo",
      url: repositoryUrl,
    });
    const entries = read();
    expect(entries).toHaveLength(1);
    assertFailure(entries[0], "token_cleanup", "unexpected_http_status", 503);
  });

  it("correlates verification and cleanup failures without logging exceptions", async () => {
    const read = capture();
    mockGitHub({
      repositories: () => new Response(marker, { status: 404 }),
      cleanup: () => {
        throw new Error(marker);
      },
    });
    expect(await verify()).toEqual({ status: "access_lost" });
    const entries = read();
    expect(entries).toHaveLength(2);
    assertFailure(entries[0], "repository_lookup", "unexpected_http_status", 404);
    assertFailure(entries[1], "token_cleanup", "cleanup_error");
    expect(entries[0].correlationId).toBe(entries[1].correlationId);
  });
});

function verify() {
  configureGitHubPilot(workspaceId);
  return verifyGitHubRepository(getGitHubPilot(workspaceId)!);
}

describe("GitHub pilot provider", () => {
  it("uses separate credentials and one repository scope on fixed, bounded requests", async () => {
    const fetch = mockGitHub();
    expect(await verify()).toEqual({
      status: "verified",
      name: "TestOwner/TestRepo",
      url: repositoryUrl,
    });
    const [lookup, mint, list, revoke] = fetch.mock.calls;
    expect(lookup?.[0]).toBe("https://api.github.com/app/installations/22");
    expect(mint?.[0]).toBe("https://api.github.com/app/installations/22/access_tokens");
    const appAuthorization = new Headers(lookup?.[1]?.headers).get("authorization");
    expect(appAuthorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(new Headers(mint?.[1]?.headers).get("authorization")).toBe(appAuthorization);
    expect(JSON.parse(String(mint?.[1]?.body))).toEqual({
      repository_ids: [44],
      permissions: { metadata: "read" },
    });
    expect(list?.[0]).toBe("https://api.github.com/installation/repositories?per_page=2");
    expect(revoke?.[0]).toBe("https://api.github.com/installation/token");
    expect(revoke?.[1]?.method).toBe("DELETE");
    for (const call of [list, revoke]) {
      expect(new Headers(call?.[1]?.headers).get("authorization")).toBe(`Bearer ${token}`);
    }
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: expect.any(AbortSignal),
      });
    }
  });

  it.each([
    { id: 23 },
    { app_id: 999 },
    { account: { id: 34, type: "User" } },
    { account: { id: 33, type: "Organization" } },
    { repository_selection: "all" },
    { suspended_at: "2026-01-01" },
    { permissions: { metadata: "read", contents: "read" } },
  ])("rejects mismatched installation %j before minting", async (changes) => {
    const fetch = mockGitHub({
      installation: () => Response.json({ ...installation, ...changes }),
    });
    expect(await verify()).toEqual({ status: "access_lost" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [0, []],
    [2, [repository(), repository("TestOwner/Other", { id: 45 })]],
    [1, [repository("TestOwner/Recreated", { id: 45 })]],
    [1, [repository("Other/Transferred", { owner: { id: 34, type: "User" } })]],
  ])("rejects missing, broader or replaced repository scope", async (totalCount, repositories) => {
    const fetch = mockGitHub({
      repositories: () => Response.json({ total_count: totalCount, repositories }),
    });
    expect(await verify()).toEqual({ status: "access_lost" });
    expect(fetch.mock.calls.at(-1)?.[0]).toBe("https://api.github.com/installation/token");
  });

  it.each([401, 403, 422, 429, 500, 301])(
    "treats ambiguous or temporary status %s as unverified",
    async (status) => {
      mockGitHub({ issue: () => new Response(token, { status }) });
      expect(await verify()).toEqual({ status: "temporary_failure" });
    },
  );

  it.each([
    "https://github.com.evil.example/TestOwner/TestRepo",
    "https://user@github.com/TestOwner/TestRepo",
    "https://github.com/TestOwner/Other",
    "javascript:alert(1)",
    "https://github.com/TestOwner/TestRepo?extra=1",
    "https://github.com/TestOwner/TestRepo\n",
  ])("rejects mismatched repository URL %s", async (url) => {
    mockGitHub({
      repositories: () =>
        Response.json({
          total_count: 1,
          repositories: [repository(undefined, { html_url: url })],
        }),
    });
    expect(await verify()).toEqual({ status: "temporary_failure" });
  });

  it("revokes a minted token even when its expiry is malformed", async () => {
    const fetch = mockGitHub({
      issue: () =>
        Response.json(
          {
            token,
            expires_at: "invalid",
            permissions: { metadata: "read" },
          },
          { status: 201 },
        ),
    });
    expect(await verify()).toEqual({ status: "temporary_failure" });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/app/installations/22",
      "/app/installations/22/access_tokens",
      "/installation/token",
    ]);
  });

  it("bounds and discards malformed responses and never propagates provider errors", async () => {
    mockGitHub({ repositories: () => new Response(token.repeat(4000)) });
    expect(await verify()).toEqual({ status: "temporary_failure" });
    mockGitHub({
      repositories: () => {
        throw new Error(`Rejected provider request using ${token}`);
      },
    });
    expect(await verify()).toEqual({ status: "temporary_failure" });
  });
});
