import { generateKeyPairSync, sign, verify as verifySignature } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithRequestContext } from "@/lib/request-context";
import {
  getGitHubPilot,
  listGitHubBranches,
  listGitHubCommits,
  listGitHubIssues,
  listGitHubPullRequests,
  verifyGitHubRepository,
  verifyGitHubPullRequest,
} from "@/modules/github-repositories/provider";
import {
  branchInstallationPermissions,
  branchTokenPermissions,
  configureGitHubPilot,
  installation,
  issueInstallationPermissions,
  issueTokenPermissions,
  mockGitHub,
  repository,
  repositoryUrl,
  token,
} from "../setup/github-pilot";

const workspaceId = "e94f86a3-b94b-40cb-99a2-302b8f5b0d64";

vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, sign: vi.fn(crypto.sign) };
});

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
    assertFailure(entries[0], "pem_signing", "pem_parse_error");
  });

  it.each([undefined, ""])("reports a missing key only for an attempted verification", (input) => {
    const read = capture();
    const fetch = mockGitHub();
    configureGitHubPilot(workspaceId);
    vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", input);
    expect(getGitHubPilot(workspaceId)).toBeNull();
    expect(getGitHubPilot(userId, { diagnoseMissingKey: true })).toBeNull();
    expect(read()).toHaveLength(0);
    expect(getGitHubPilot(workspaceId, { diagnoseMissingKey: true })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    const entries = read();
    expect(entries).toHaveLength(1);
    assertFailure(entries[0], "pem_signing", "missing_input");
  });

  it("reports an unsupported key type without naming or using the key", async () => {
    const read = capture();
    const fetch = mockGitHub();
    configureGitHubPilot(workspaceId);
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", key.export({ type: "pkcs8", format: "pem" }).toString());
    expect(await verifyGitHubRepository(getGitHubPilot(workspaceId)!)).toEqual({
      status: "temporary_failure",
    });
    expect(fetch).not.toHaveBeenCalled();
    const entries = read();
    expect(entries).toHaveLength(1);
    assertFailure(entries[0], "pem_signing", "unsupported_key_type");
  });

  it("reports a signing exception after parsing an RSA key", async () => {
    const read = capture();
    const fetch = mockGitHub();
    vi.mocked(sign).mockImplementationOnce(() => {
      throw new Error(marker);
    });
    expect(await verify()).toEqual({ status: "temporary_failure" });
    expect(fetch).not.toHaveBeenCalled();
    const entries = read();
    expect(entries).toHaveLength(1);
    assertFailure(entries[0], "pem_signing", "signing_error");
  });

  it.each(["pkcs1", "pkcs8"] as const)(
    "distinguishes real and escaped newlines in %s RSA PEM",
    async (type) => {
      const read = capture();
      const fetch = mockGitHub();
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const pem = privateKey.export({ type, format: "pem" }).toString();
      configureGitHubPilot(workspaceId);
      vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", pem.replaceAll("\n", "\\n"));
      expect(await verifyGitHubRepository(getGitHubPilot(workspaceId)!)).toEqual({
        status: "temporary_failure",
      });
      expect(fetch).not.toHaveBeenCalled();
      const entries = read();
      expect(entries).toHaveLength(1);
      assertFailure(entries[0], "pem_signing", "pem_parse_error");

      vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", pem);
      expect(await verifyGitHubRepository(getGitHubPilot(workspaceId)!)).toEqual({
        status: "verified",
        name: "TestOwner/TestRepo",
        url: repositoryUrl,
      });
      const authorization = new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization");
      const [header, payload, signature] = authorization!.slice(7).split(".");
      expect(
        verifySignature(
          "RSA-SHA256",
          Buffer.from(`${header}.${payload}`),
          publicKey,
          Buffer.from(signature!, "base64url"),
        ),
      ).toBe(true);
      expect(read()).toHaveLength(1);
    },
  );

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
      "invalid_response",
      200,
      {
        installation: () =>
          Response.json({ ...installation, permissions: { metadata: "read", contents: marker } }),
      },
      "temporary_failure",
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

  it.each([{ id: 23 }, { app_id: 999 }])(
    "treats a wrong installation identity as unavailable",
    async (changes) => {
      mockGitHub({ installation: () => Response.json({ ...installation, ...changes }) });
      expect(await verify()).toEqual({ status: "temporary_failure" });
    },
  );

  it.each([
    { account: { id: 34, type: "User" } },
    { account: { id: 33, type: "Organization" } },
    { repository_selection: "all" },
    { suspended_at: "2026-01-01T00:00:00Z" },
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

describe("GitHub pilot pull-request reads", () => {
  const permissions = { metadata: "read", pull_requests: "read" };
  const details = {
    headSha: "b".repeat(40),
    createdAt: null,
    updatedAt: null,
    headBranch: "feature/topic",
    baseBranch: null,
    isFork: null,
    state: "open",
    author: null,
    mergedAt: null,
    closedAt: null,
    labels: [],
    labelCount: 0,
    reviewers: [],
    reviewerCount: 0,
    review: null,
  };
  const openPullRequest = {
    number: 7,
    title: "<script>unsafeMarkup()</script>",
    state: "open",
    draft: true,
    base: { repo: { id: 44 } },
    html_url: "https://evil.example/ignored",
    head: { sha: "b".repeat(40), ref: "feature/topic", repo: null },
    body: "synthetic-pr-body-never-return-this",
  };
  const next = '<https://api.github.com/repositories/44/pulls?per_page=20&page=2>; rel="next"';

  function mockPullRequests(
    listResponse = () => Response.json([openPullRequest], { headers: { link: next } }),
    overrides: Parameters<typeof mockGitHub>[0] = {},
    selectionResponse?: () => Response,
  ) {
    const fetchRepository = mockGitHub({
      installation: () => Response.json({ ...installation, permissions }),
      issue: () =>
        Response.json(
          { token, expires_at: new Date(Date.now() + 60_000).toISOString(), permissions },
          { status: 201 },
        ),
      ...overrides,
    });
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const expected = new URL(url);
      if (expected.pathname.endsWith("/pulls")) return listResponse();
      if (expected.pathname === "/repos/TestOwner/TestRepo/pulls/7" && selectionResponse) {
        expect(expected.origin).toBe("https://api.github.com");
        expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error" });
        return selectionResponse();
      }
      return fetchRepository(url, init);
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  function list(page = 1) {
    configureGitHubPilot(workspaceId);
    return listGitHubPullRequests(getGitHubPilot(workspaceId)!, page);
  }

  it("derives the selected link and sanitizes oversized or unsafe responses", async () => {
    configureGitHubPilot(workspaceId);
    const pilot = getGitHubPilot(workspaceId)!;
    const valid = { ...openPullRequest, html_url: `${repositoryUrl}/pull/7` };
    mockPullRequests(undefined, {}, () => Response.json(valid));
    expect(await verifyGitHubPullRequest(pilot, 7)).toEqual({
      status: "selected",
      repositoryName: "TestOwner/TestRepo",
      url: valid.html_url.toLowerCase(),
    });

    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((entry) => {
      lines.push(String(entry));
      return true;
    });
    const fetch = mockPullRequests(undefined, {}, () =>
      Response.json({ ...valid, body: "x".repeat(2 * 1024 * 1024) + token }),
    );
    expect(await verifyGitHubPullRequest(pilot, 7)).toEqual({ status: "temporary_failure" });
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
    mockPullRequests(undefined, {}, () =>
      Response.json({
        ...valid,
        html_url: `https://${token}@github.com/TestOwner/TestRepo/pull/7`,
      }),
    );
    expect(await verifyGitHubPullRequest(pilot, 7)).toEqual({ status: "temporary_failure" });
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { stage: "pull_request_validation", outcome: "invalid_response", httpStatus: 200 },
      { stage: "pull_request_validation", outcome: "scope_mismatch", httpStatus: 200 },
    ]);
    for (const secret of [token, repositoryUrl, openPullRequest.title]) {
      expect(lines.join("")).not.toContain(secret);
    }
  });

  it("rejects a provider repository name that cannot produce a stored link", async () => {
    configureGitHubPilot(workspaceId);
    const fetch = mockPullRequests(undefined, {
      repositories: () =>
        Response.json({
          total_count: 1,
          repositories: [repository("invalid--owner/TestRepo")],
        }),
    });
    expect(await verifyGitHubPullRequest(getGitHubPilot(workspaceId)!, 7)).toEqual({
      status: "temporary_failure",
    });
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/app/installations/22",
      "/app/installations/22/access_tokens",
      "/installation/repositories",
      "/installation/token",
    ]);
  });

  it("keeps repository verification tokens Metadata-only with PR permission installed", async () => {
    const fetch = mockPullRequests(undefined, {
      issue: () =>
        Response.json(
          {
            token,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            permissions: { metadata: "read" },
          },
          { status: 201 },
        ),
    });
    expect(await verify()).toEqual({
      status: "verified",
      name: "TestOwner/TestRepo",
      url: repositoryUrl,
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      repository_ids: [44],
      permissions: { metadata: "read" },
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("mints PR read access only for the verified repository and returns bounded fields", async () => {
    const fetch = mockPullRequests();
    expect(await list()).toEqual({
      status: "listed",
      reviews: "unavailable",
      limitReached: false,
      items: [
        {
          ...details,
          number: 7,
          title: openPullRequest.title,
          draft: true,
          url: `${repositoryUrl}/pull/7`,
        },
      ],
      hasNext: true,
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      repository_ids: [44],
      permissions,
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/app/installations/22",
      "https://api.github.com/app/installations/22/access_tokens",
      "https://api.github.com/installation/repositories?per_page=2",
      "https://api.github.com/repos/TestOwner/TestRepo/pulls?state=open&sort=created&direction=desc&per_page=20&page=1",
      "https://api.github.com/installation/token",
    ]);
    expect(fetch.mock.calls[3]?.[1]).toMatchObject({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ authorization: `Bearer ${token}` }),
    });
  });

  it("builds links and the list request from a freshly verified repository rename", async () => {
    const fetch = mockPullRequests(
      () => Response.json([{ ...openPullRequest, draft: undefined }]),
      {
        repositories: () =>
          Response.json({ total_count: 1, repositories: [repository("TestOwner/Renamed")] }),
      },
    );
    expect(await list()).toEqual({
      status: "listed",
      reviews: "unavailable",
      limitReached: false,
      items: [
        {
          ...details,
          number: 7,
          title: openPullRequest.title,
          draft: false,
          url: "https://github.com/TestOwner/Renamed/pull/7",
        },
      ],
      hasNext: false,
    });
    expect(new URL(fetch.mock.calls[3]![0]).pathname).toBe("/repos/TestOwner/Renamed/pulls");
  });

  it("returns an explicit missing permission before minting a token", async () => {
    const fetch = mockGitHub();
    expect(await list()).toEqual({ status: "permission_missing" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { metadata: "read", pull_requests: "write" },
    { ...branchInstallationPermissions, contents: "write" },
  ])("rejects broader installation permissions %j", async (granted) => {
    const fetch = mockPullRequests(undefined, {
      installation: () => Response.json({ ...installation, permissions: granted }),
    });
    expect(await list()).toEqual({ status: "access_lost" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([{ metadata: "read" }, { ...permissions, contents: "read" }])(
    "rejects a token with unexpected permissions %j and revokes it",
    async (issued) => {
      const fetch = mockPullRequests(undefined, {
        issue: () =>
          Response.json(
            { token, expires_at: new Date(Date.now() + 60_000).toISOString(), permissions: issued },
            { status: 201 },
          ),
      });
      expect(await list()).toEqual({ status: "access_lost" });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
    },
  );

  it("returns an empty later page without a next page", async () => {
    const fetch = mockPullRequests(() => Response.json([]));
    expect(await list(2)).toEqual({
      status: "listed",
      reviews: "unavailable",
      limitReached: false,
      items: [],
      hasNext: false,
    });
    expect(new URL(fetch.mock.calls[3]![0]).searchParams.get("page")).toBe("2");
  });

  it.each([
    '<https://evil.example/repositories/44/pulls?per_page=20&page=2>; rel="next"',
    '<https://user@api.github.com/repositories/44/pulls?page=2>; rel="next"',
    '<https://api.github.com/repositories/45/pulls?page=2>; rel="next"',
    '<https://api.github.com/repositories/44/pulls?page=3>; rel="next"',
    '<https://api.github.com/repositories/44/pulls?page=2&page=3>; rel="next"',
    '<https://api.github.com/repos/TestOwner/TestRepo/pulls?state=all&page=2>; rel="next"',
    '<https://api.github.com/repos/TestOwner/TestRepo/pulls?page=2&extra=unsafe>; rel="next"',
  ])("ignores an invalid next-page link", async (link) => {
    const fetch = mockPullRequests(() => Response.json([openPullRequest], { headers: { link } }));
    expect(await list()).toMatchObject({ status: "listed", hasNext: false });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("does not offer a page beyond the limit", async () => {
    const link = '<https://api.github.com/repositories/44/pulls?page=51>; rel="next"';
    const fetch = mockPullRequests(() => Response.json([openPullRequest], { headers: { link } }));
    expect(await list(50)).toMatchObject({ status: "listed", hasNext: false, limitReached: true });
    fetch.mockClear();
    expect(await list(51)).toEqual({ status: "temporary_failure" });
    expect(fetch).not.toHaveBeenCalled();
    mockPullRequests(() => Response.json([openPullRequest]));
    expect(await list(50)).toMatchObject({ hasNext: false, limitReached: false });
  });

  it.each(
    [
      [{ ...openPullRequest, base: { repo: { id: 45 } } }],
      [{ ...openPullRequest, title: "x".repeat(257) }],
      [{ ...openPullRequest, state: "closed" }],
      [openPullRequest, openPullRequest],
      Array.from({ length: 21 }, (_, index) => ({ ...openPullRequest, number: index + 1 })),
    ].map((rows) => ({ rows })),
  )("rejects malformed, oversized or wrong-repository result sets", async ({ rows }) => {
    const fetch = mockPullRequests(() => Response.json(rows));
    expect(await list()).toEqual({ status: "temporary_failure" });
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it.each([301, 401, 403, 404, 429, 503])(
    "treats a list response with status %s as temporary",
    async (status) => {
      mockPullRequests(() => new Response(token, { status }));
      expect(await list()).toEqual({ status: "temporary_failure" });
    },
  );

  it("separates a confirmed installation loss from a failed list", async () => {
    const fetch = mockPullRequests(undefined, {
      installation: () => new Response(null, { status: 404 }),
    });
    expect(await list()).toEqual({ status: "access_lost" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("bounds the provider body, logs no raw provider data, and revokes after a transport failure", async () => {
    const logs: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      logs.push(String(line));
      return true;
    });
    mockPullRequests(() =>
      Response.json([{ ...openPullRequest, body: "x".repeat(2 * 1024 * 1024) }]),
    );
    expect(await list()).toEqual({ status: "temporary_failure" });
    const fetch = mockPullRequests(() => {
      throw new DOMException(`Timed out with credential ${token}`, "TimeoutError");
    });
    expect(await list()).toEqual({ status: "temporary_failure" });
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
    mockPullRequests(undefined, { cleanup: () => new Response(token, { status: 503 }) });
    expect(await list()).toMatchObject({ status: "listed" });
    const entries = logs.map((line) => JSON.parse(line));
    expect(entries).toMatchObject([
      { stage: "pull_request_validation", outcome: "invalid_response", httpStatus: 200 },
      { stage: "pull_request_lookup", outcome: "request_error" },
      { stage: "token_cleanup", outcome: "unexpected_http_status", httpStatus: 503 },
    ]);
    expect(logs.join("")).not.toContain(token);
    expect(logs.join("")).not.toContain(openPullRequest.body);
    expect(logs.join("")).not.toContain(openPullRequest.title);
    expect(logs.join("")).not.toContain(repositoryUrl);
  });
});

describe("GitHub pilot branch reads", () => {
  function pilot() {
    configureGitHubPilot(workspaceId);
    return getGitHubPilot(workspaceId)!;
  }

  function mockBranches(
    branches: NonNullable<Parameters<typeof mockGitHub>[0]>["branches"] = () => Response.json([]),
    overrides: Parameters<typeof mockGitHub>[0] = {},
  ) {
    return mockGitHub({
      installation: () =>
        Response.json({ ...installation, permissions: branchInstallationPermissions }),
      issue: () =>
        Response.json(
          {
            token,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            permissions: branchTokenPermissions,
          },
          { status: 201 },
        ),
      branches,
      ...overrides,
    });
  }

  it.each([
    [{ metadata: "read" }, "permission_missing"],
    [{ metadata: "read", pull_requests: "read" }, "permission_missing"],
    [branchTokenPermissions, "access_lost"],
    [issueTokenPermissions, "access_lost"],
    [{ ...branchInstallationPermissions, pull_requests: "write" }, "access_lost"],
    [{ ...branchInstallationPermissions, contents: "write" }, "access_lost"],
    [{ ...branchInstallationPermissions, metadata: "write" }, "access_lost"],
  ])(
    "checks the exact installed permissions %j before token issuance",
    async (permissions, status) => {
      const fetch = mockBranches(undefined, {
        installation: () => Response.json({ ...installation, permissions }),
      });
      expect(await listGitHubBranches(pilot(), 1)).toEqual({ status });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["verify", "PR list"] as const)(
    "keeps %s token scope with Contents installed",
    async (operation) => {
      const prPermissions = { metadata: "read", pull_requests: "read" };
      const permissions = operation === "verify" ? installation.permissions : prPermissions;
      const providerFetch = mockBranches(undefined, {
        issue: () =>
          Response.json(
            {
              token,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              permissions,
            },
            { status: 201 },
          ),
      });
      const fetch = vi.fn((url: string, init?: RequestInit) =>
        new URL(url).pathname === "/repos/TestOwner/TestRepo/pulls"
          ? Promise.resolve(Response.json([]))
          : providerFetch(url, init),
      );
      vi.stubGlobal("fetch", fetch);
      const config = pilot();
      const result =
        operation === "verify"
          ? await verifyGitHubRepository(config)
          : await listGitHubPullRequests(config, 1);
      expect(result.status).toBe(operation === "verify" ? "verified" : "listed");
      expect(JSON.parse(String(providerFetch.mock.calls[1]?.[1]?.body))).toEqual({
        repository_ids: [44],
        permissions,
      });
    },
  );

  it("uses the current repository name, the bounded page, and the narrow token", async () => {
    const names = [
      "feature/scoped",
      "<img/onerror=alert(1)>",
      ...Array.from({ length: 18 }, (_, i) => `feature/${i}`),
    ];
    const fetch = mockBranches(
      (url) => {
        expect(url.href).toBe(
          "https://api.github.com/repos/TestOwner/Renamed/branches?per_page=20&page=1",
        );
        return Response.json(
          names.map((name) => ({ name, commit: { sha: token }, protected: false })),
          {
            headers: {
              link: '<https://api.github.com/repositories/44/branches?page=2>; rel="next"',
            },
          },
        );
      },
      {
        repositories: () =>
          Response.json({ total_count: 1, repositories: [repository("TestOwner/Renamed")] }),
      },
    );
    expect(await listGitHubBranches(pilot(), 1)).toEqual({
      status: "listed",
      names,
      items: names.map((name) => ({ name, isDefault: null, lastCommit: null, comparison: null })),
      details: "unavailable",
      hasNext: true,
      limitReached: false,
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      repository_ids: [44],
      permissions: branchTokenPermissions,
    });
    expect(fetch.mock.calls[3]?.[1]).toMatchObject({
      method: "GET",
      signal: expect.any(AbortSignal),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(fetch.mock.calls[4]?.[1]?.method).toBe("DELETE");
  });

  it("rejects a broadened token and revokes it without reading repositories", async () => {
    const fetch = mockBranches(undefined, {
      issue: () =>
        Response.json(
          {
            token,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            permissions: branchInstallationPermissions,
          },
          { status: 201 },
        ),
    });
    expect(await listGitHubBranches(pilot(), 1)).toEqual({ status: "access_lost" });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it.each([
    '<https://api.github.com/repositories/44/branches?page=51>; rel="next"',
    '<https://wrong.example/repositories/44/branches?page=51>; rel="next"',
    '<https://api.github.com/repositories/45/branches?page=51>; rel="next"',
    '<https://api.github.com/repositories/44/branches?page=51&page=51>; rel="next"',
    '<https://api.github.com/repositories/44/branches?page=51&per_page=100>; rel="next"',
  ])("caps pagination and validates the next page indication (%#)", async (link) => {
    const fetch = mockBranches(() => Response.json([], { headers: { link } }));
    const config = pilot();
    expect(await listGitHubBranches(config, 50)).toEqual({
      status: "listed",
      names: [],
      items: [],
      details: "unavailable",
      hasNext: false,
      limitReached:
        link === '<https://api.github.com/repositories/44/branches?page=51>; rel="next"',
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(await listGitHubBranches(config, 51)).toEqual({ status: "temporary_failure" });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    () => Response.json([{ name: "broken\nname" }]),
    () => Response.json([{ name: "same" }, { name: "same" }]),
    () => Response.json(Array.from({ length: 21 }, (_, i) => ({ name: `branch-${i}` }))),
    () => Response.json([{ name: "release/1", body: "A".repeat(65536) }]),
    () => new Response(null, { status: 302, headers: { location: "https://wrong.example" } }),
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 429 }),
  ])(
    "discards malformed, oversized, redirected or unavailable branch results (%#)",
    async (response) => {
      const fetch = mockBranches(response);
      expect(await listGitHubBranches(pilot(), 1)).toEqual({ status: "temporary_failure" });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
    },
  );
});

describe("GitHub pilot default branch commit reads", () => {
  const sha = "a".repeat(40);
  const date = "2026-09-11T12:34:56Z";
  const rawCommit = {
    sha,
    html_url: "https://wrong.example/untrusted",
    commit: {
      message: "<img>\u202e\u0000Subject\nprivate commit body",
      committer: { date, email: "private@example.com" },
    },
  };

  function pilot() {
    configureGitHubPilot(workspaceId);
    return getGitHubPilot(workspaceId)!;
  }

  function mockCommits(
    commits: NonNullable<Parameters<typeof mockGitHub>[0]>["commits"],
    overrides: Parameters<typeof mockGitHub>[0] = {},
  ) {
    return mockGitHub({
      installation: () =>
        Response.json({ ...installation, permissions: branchInstallationPermissions }),
      issue: () =>
        Response.json(
          {
            token,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            permissions: branchTokenPermissions,
          },
          { status: 201 },
        ),
      commits,
      ...overrides,
    });
  }

  it("uses the verified repository name and only the default history query", async () => {
    const fetch = mockCommits(
      (url) => {
        expect(url.href).toBe(
          "https://api.github.com/repos/TestOwner/Renamed/commits?per_page=20&page=1",
        );
        return Response.json([{ ...rawCommit, author: { login: "check[bot]", type: "Bot" } }], {
          headers: { link: '<https://api.github.com/repositories/44/commits?page=2>; rel="next"' },
        });
      },
      {
        repositories: () =>
          Response.json({ total_count: 1, repositories: [repository("TestOwner/Renamed")] }),
      },
    );
    expect(await listGitHubCommits(pilot(), 1)).toEqual({
      status: "listed",
      items: [
        {
          sha,
          subject: "<img>��Subject",
          committedAt: date,
          author: { login: "check[bot]", type: "bot" },
          url: `https://github.com/TestOwner/Renamed/commit/${sha}`,
        },
      ],
      hasNext: true,
      limitReached: false,
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      repository_ids: [44],
      permissions: branchTokenPermissions,
    });
    expect(fetch.mock.calls[3]?.[1]).toMatchObject({
      method: "GET",
      signal: expect.any(AbortSignal),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    });
    expect(fetch.mock.calls[4]?.[1]?.method).toBe("DELETE");
  });

  it("bounds the subject without splitting Unicode characters", async () => {
    mockCommits(() =>
      Response.json([{ sha, commit: { message: "😀".repeat(300), committer: { date } } }]),
    );
    expect(await listGitHubCommits(pilot(), 1)).toMatchObject({
      status: "listed",
      items: [{ subject: "😀".repeat(255) + "…" }],
    });
  });

  it("returns an empty result only for the known empty repository conflict", async () => {
    mockCommits(() => Response.json({ message: "Git Repository is empty." }, { status: 409 }));
    expect(await listGitHubCommits(pilot(), 1)).toEqual({
      status: "listed",
      items: [],
      hasNext: false,
      limitReached: false,
    });
  });

  it.each([
    ['<https://api.github.com/repositories/44/commits?per_page=20&page=51>; rel="next"', true],
    ['<https://api.github.com/repositories/45/commits?page=51>; rel="next"', false],
    ['<https://wrong.example/repositories/44/commits?page=51>; rel="next"', false],
    ['<https://api.github.com/repositories/44/commits?page=51&sha=release%2Fa>; rel="next"', false],
    ['<https://api.github.com/repositories/44/commits?page=51&page=51>; rel="next"', false],
  ])("enforces the cap and validates pagination hints (%#)", async (link, limitReached) => {
    const fetch = mockCommits(() => Response.json([rawCommit], { headers: { link } }));
    const config = pilot();
    expect(await listGitHubCommits(config, 50)).toMatchObject({
      status: "listed",
      hasNext: false,
      limitReached,
    });
    expect(await listGitHubCommits(config, 51)).toEqual({ status: "temporary_failure" });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    [200, "listed"],
    [404, "unavailable"],
    [410, "unavailable"],
    [401, "temporary_failure"],
    [403, "temporary_failure"],
    [409, "temporary_failure"],
    [422, "temporary_failure"],
  ])("reads a selected branch and maps %i without an access loss", async (status, expected) => {
    const branch = "release/ü#&50%+,a";
    const link = new URL("https://api.github.com/repositories/44/commits?per_page=20&page=2");
    link.searchParams.set("sha", branch);
    // GitHub can leave a comma in the address.
    const next = `<${link.href.replaceAll("%2C", ",")}>; rel="next", <${link.href}>; rel="last"`;
    const fetch = mockCommits((url) => {
      expect(url.search).toMatch(/^\?sha=release%2F%C3%BC%23%2650%25%2B%2Ca&per_page=20&page=1$/);
      expect(url.searchParams.get("sha")).toBe(branch);
      return status === 200
        ? Response.json([rawCommit], { headers: { link: next } })
        : new Response(null, { status });
    });
    const result = await listGitHubCommits(pilot(), 1, branch);
    expect(result.status).toBe(expected);
    if (status === 200) expect(result).toMatchObject({ hasNext: true, items: [{ author: null }] });
    // The pilot sends no request in addition to the present ones.
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    "?page=2",
    "?page=2&sha=release%2Fb",
    "?page=2&sha=release%2Fa&sha=release%2Fa",
    "?page=2&sha=release%252Fa",
    "?page=2&sha=",
  ])("ignores a next page of another branch (%s)", async (search) => {
    const link = `<https://api.github.com/repositories/44/commits${search}>; rel="next"`;
    mockCommits(() => Response.json([rawCommit], { headers: { link } }));
    expect(await listGitHubCommits(pilot(), 1, "release/a")).toMatchObject({ hasNext: false });
  });

  it.each([
    [{ login: "reader", type: "User", email: "private@example.com" }, "reader"],
    [null, undefined],
    [undefined, undefined],
    [{}, undefined],
    [{ login: "private@example.com", type: "User" }, undefined],
    [{ login: 5, type: "User" }, undefined],
  ])("gives only the linked account of a commit (%#)", async (author, login) => {
    const person = { name: "Private private@example.com", email: "private@example.com", date };
    mockCommits(() =>
      Response.json([
        {
          ...rawCommit,
          author,
          commit: { ...rawCommit.commit, author: person, committer: person },
        },
      ]),
    );
    const result = await listGitHubCommits(pilot(), 1);
    expect(result).toMatchObject({ items: [{ author: login ? { login, type: "user" } : null }] });
    expect(JSON.stringify(result)).not.toMatch(/private/i);
  });

  it.each([
    () => Response.json({ message: "Conflict" }, { status: 409 }),
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 429 }),
    () => new Response(null, { status: 302, headers: { location: "https://wrong.example" } }),
    () => Response.json([{ ...rawCommit, sha: "short" }]),
    () => Response.json([{ ...rawCommit, sha: "a".repeat(39) + "\n" }]),
    () => Response.json([{ sha, commit: { message: "Subject", committer: { date: "invalid" } } }]),
    () => Response.json([rawCommit, rawCommit]),
    () => Response.json(Array.from({ length: 21 }, () => rawCommit)),
    () => Response.json([{ ...rawCommit, ignored: "x".repeat(2 * 1024 * 1024) }]),
    () => Promise.reject(new DOMException("synthetic response timeout", "TimeoutError")),
  ])("fails safely and revokes the token on a rejected history response (%#)", async (commits) => {
    const fetch = mockCommits(commits);
    expect(await listGitHubCommits(pilot(), 1)).toEqual({ status: "temporary_failure" });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });
});

describe("GitHub pilot issue reads", () => {
  const raw = {
    number: 42,
    title: "<img>\u202e\u0000 Issue",
    state: "open",
    html_url: "https://wrong.example/issue",
    body: token,
    labels: [{ name: "Sample", color: "a1B2c3", description: token }],
    assignee: { login: "single", type: "User" },
    assignees: [{ login: "reader", type: "User", avatar_url: token }, null],
  };

  function pilot() {
    configureGitHubPilot(workspaceId);
    return getGitHubPilot(workspaceId)!;
  }

  function mockIssues(
    issues: NonNullable<Parameters<typeof mockGitHub>[0]>["issues"] = () => Response.json([]),
    overrides: Parameters<typeof mockGitHub>[0] = {},
  ) {
    return mockGitHub({
      installation: () =>
        Response.json({ ...installation, permissions: issueInstallationPermissions }),
      issue: () =>
        Response.json(
          {
            token,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            permissions: issueTokenPermissions,
          },
          { status: 201 },
        ),
      issues,
      ...overrides,
    });
  }

  it.each([
    [installation.permissions, "permission_missing"],
    [{ metadata: "read", pull_requests: "read" }, "permission_missing"],
    [branchInstallationPermissions, "permission_missing"],
    [issueTokenPermissions, "access_lost"],
    [{ ...issueInstallationPermissions, issues: "write" }, "access_lost"],
    [{ ...issueInstallationPermissions, actions: "read" }, "access_lost"],
  ])("checks the exact issue installation grant %j", async (permissions, status) => {
    const fetch = mockIssues(undefined, {
      installation: () => Response.json({ ...installation, permissions }),
    });
    expect(await listGitHubIssues(pilot(), 1)).toEqual({ status });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["verify", installation.permissions],
    ["pulls", { metadata: "read", pull_requests: "read" }],
    ["branches", branchTokenPermissions],
    ["commits", branchTokenPermissions],
    ["issues", issueTokenPermissions],
  ] as const)(
    "keeps %s tokens narrow with the four-read installation",
    async (resource, permissions) => {
      const providerFetch = mockIssues(undefined, {
        issue: () =>
          Response.json(
            {
              token,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              permissions,
            },
            { status: 201 },
          ),
        branches: () => Response.json([]),
        commits: () => Response.json([]),
      });
      if (resource === "pulls") {
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
          new URL(url).pathname === "/repos/TestOwner/TestRepo/pulls"
            ? Promise.resolve(Response.json([]))
            : providerFetch(url, init),
        );
      }
      const config = pilot();
      const result = await {
        verify: () => verifyGitHubRepository(config),
        pulls: () => listGitHubPullRequests(config, 1),
        branches: () => listGitHubBranches(config, 1),
        commits: () => listGitHubCommits(config, 1),
        issues: () => listGitHubIssues(config, 1),
      }[resource]();
      expect(result.status).toBe(resource === "verify" ? "verified" : "listed");
      expect(JSON.parse(String(providerFetch.mock.calls[1]?.[1]?.body))).toEqual({
        repository_ids: [44],
        permissions,
      });
    },
  );

  it("uses the verified repository name and emits only safe issue fields", async () => {
    mockIssues(() => Response.json([raw, { ...raw, number: 43, pull_request: null }]), {
      repositories: () =>
        Response.json({
          total_count: 1,
          repositories: [repository("TestOwner/Renamed")],
        }),
    });
    expect(await listGitHubIssues(pilot(), 1)).toEqual({
      status: "listed",
      items: [
        {
          number: 42,
          title: "<img>�� Issue",
          state: "open",
          labels: [{ name: "Sample", color: "a1B2c3" }],
          labelCount: 1,
          assignees: [{ login: "reader", type: "user" }],
          assigneeCount: 2,
          author: null,
          createdAt: null,
          updatedAt: null,
          url: "https://github.com/TestOwner/Renamed/issues/42",
        },
      ],
      filteredPullRequests: 1,
      hasNext: false,
      limitReached: false,
    });
  });

  it.each([
    '<https://api.github.com/repositories/45/issues?page=2>; rel="next"',
    '<https://wrong.example/repositories/44/issues?page=2>; rel="next"',
    '<https://api.github.com/repositories/44/issues?state=closed&page=2>; rel="next"',
    '<https://api.github.com/repositories/44/issues?page=2&page=2>; rel="next"',
  ])("ignores an unsafe or inconsistent pagination hint (%#)", async (link) => {
    const fetch = mockIssues(() => Response.json([raw], { headers: { link } }));
    expect(await listGitHubIssues(pilot(), 1)).toMatchObject({ status: "listed", hasNext: false });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 302, headers: { location: "https://wrong.example" } }),
    () => Response.json([{ ...raw, state: "unknown" }]),
    () => Response.json([{ ...raw, labels: "Sample" }]),
    () => Response.json([{ ...raw, assignees: { login: "reader", type: "User" } }]),
    () => Response.json([raw, raw]),
    () => Response.json(Array.from({ length: 21 }, (_, i) => ({ ...raw, number: i + 1 }))),
    () => Response.json([{ ...raw, body: "x".repeat(2 * 1024 * 1024) }]),
  ])("rejects invalid provider results and revokes the token (%#)", async (response) => {
    const fetch = mockIssues(response);
    expect(await listGitHubIssues(pilot(), 1)).toEqual({ status: "temporary_failure" });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });
});

it.each([
  ["/app/installations/22", "GET", "a.b.c"],
  ["/app/installations/22/access_tokens", "POST", "a.b.c"],
  ["/installation/repositories", "GET", token],
  ["/installation/token", "DELETE", token],
  ["/repos/TestOwner/TestRepo/issues", "GET", token],
  ["/repos/TestOwner/TestRepo/git/ref/heads/access_tokens", "GET", token],
])(
  "rejects the wrong method or credential before pilot overrides for %s",
  async (path, method, credential) => {
    const override = vi.fn(() => Response.json({}));
    const request = mockGitHub({
      installation: override,
      issue: override,
      repositories: override,
      cleanup: override,
      attachment: override,
    });
    for (const [verb, authorization] of [
      [method === "GET" ? "DELETE" : "GET", "Bearer " + credential],
      [method === "GET" ? "POST" : "GET", "Bearer " + credential],
      [method, "Basic " + credential],
      [method, "Bearer invalid"],
    ]) {
      await expect(
        request("https://api.github.com" + path, {
          method: verb,
          redirect: "error",
          headers: { authorization: authorization! },
        }),
      ).rejects.toThrow("Unexpected GitHub request");
    }
    expect(override).not.toHaveBeenCalled();
    await request("https://api.github.com" + path, {
      method,
      redirect: "error",
      headers: { authorization: "Bearer " + credential },
    });
    expect(override).toHaveBeenCalledTimes(1);
  },
);
