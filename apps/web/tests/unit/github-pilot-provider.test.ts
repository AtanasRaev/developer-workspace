import { afterEach, describe, expect, it } from "vitest";
import { getGitHubPilot, verifyGitHubRepository } from "@/modules/github-repositories/provider";
import {
  configureGitHubPilot,
  installation,
  mockGitHub,
  repository,
  repositoryUrl,
  token,
} from "../setup/github-pilot";
import { vi } from "vitest";

const workspaceId = "e94f86a3-b94b-40cb-99a2-302b8f5b0d64";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
