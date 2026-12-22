import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getGitHubPilot, verifyGitHubAttachment } from "@/modules/github-repositories/provider";
import {
  attachmentProvider,
  branchInstallationPermissions,
  branchTokenPermissions,
  configureGitHubPilot,
  installation,
  issueTokenPermissions,
  repository,
  token,
} from "../setup/github-pilot";

const issue = { kind: "ISSUE", number: 7 } as const;
const branch = { kind: "BRANCH", name: "Fix/Δ/🚀#%+" } as const;
const sha = "a".repeat(40);
const commit = { kind: "COMMIT", sha } as const;
const repositoryName = "TestOwner/TestRepo";
const base = `https://api.github.com/repos/${repositoryName}`;
const issueBody = { number: 7, state: "closed", node_id: "opaque", repository_url: base };
const ref = { ref: `refs/heads/${branch.name}`, object: { type: "commit", sha } };
let workspaceId: string;
beforeEach(() => {
  workspaceId = randomUUID();
  configureGitHubPilot(workspaceId);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const verify = (target: Parameters<typeof verifyGitHubAttachment>[1]) =>
  verifyGitHubAttachment(getGitHubPilot(workspaceId)!, target);

it.each([
  [issue, issueTokenPermissions, "issues/7", issueBody, { ...issue, nodeId: "opaque" }],
  [
    branch,
    branchTokenPermissions,
    "git/ref/heads/Fix/%CE%94/%F0%9F%9A%80%23%25%2B",
    ref,
    { ...branch, initialTipSha: sha },
  ],
  [commit, branchTokenPermissions, `git/commits/${sha}`, { sha }, commit],
] as const)(
  "verifies only the requested target and revokes its exact token (%#)",
  async (target, permissions, path, body, expected) => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetch = attachmentProvider(
      () => Response.json(body),
      permissions,
      target.kind === "ISSUE"
        ? {}
        : {
            installation: () =>
              Response.json({ ...installation, permissions: branchInstallationPermissions }),
          },
    );
    expect(await verify(target)).toEqual({ status: "verified", repositoryName, target: expected });
    const calls = fetch.mock.calls;
    expect(calls).toHaveLength(5);
    expect(timeout).toHaveBeenCalledWith(6000);
    expect(new Set(calls.slice(0, 4).map(([, init]) => init?.signal)).size).toBe(1);
    expect(JSON.parse(String(calls[1]![1]?.body))).toEqual({ repository_ids: [44], permissions });
    expect(calls[3]![0]).toBe(`${base}/${path}`);
    expect(calls[3]![1]).toMatchObject({
      method: "GET",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    expect(new Headers(calls[3]![1]?.headers).get("authorization") === `Bearer ${token}`).toBe(
      true,
    );
    expect(calls[4]![0]).toBe("https://api.github.com/installation/token");
    expect(calls[4]![1]?.method).toBe("DELETE");
  },
);

it.each([
  [issue, issueTokenPermissions, "access_lost"],
  [issue, branchInstallationPermissions, "permission_missing"],
  [branch, installation.permissions, "permission_missing"],
  [commit, branchTokenPermissions, "access_lost"],
] as const)(
  "enforces the ordered installation grants (%#)",
  async (target, permissions, status) => {
    const fetch = attachmentProvider(
      () => Response.json({}),
      {},
      {
        installation: () => Response.json({ ...installation, permissions }),
      },
    );
    expect(await verify(target)).toEqual({ status });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [issue, { ...issueBody, pull_request: null }, "unavailable"],
  [issue, { ...issueBody, pull_request: {} }, "unavailable"],
  [issue, { ...issueBody, number: 8 }, "temporary_failure"],
  [issue, { ...issueBody, node_id: "" }, "temporary_failure"],
  [issue, { ...issueBody, repository_url: base + "2" }, "temporary_failure"],
  [issue, { ...issueBody, repository: { id: 45 } }, "temporary_failure"],
  [issue, { ...issueBody, html_url: "https://example.com/issues/7" }, "temporary_failure"],
  [branch, { ...ref, ref: ref.ref.toLowerCase() }, "unavailable"],
  [branch, { ...ref, ref: ref.ref.replace("heads", "tags") }, "unavailable"],
  [branch, { ...ref, object: { type: "tag", sha } }, "unavailable"],
  [branch, { ...ref, object: { type: "commit", sha: sha.slice(1) } }, "temporary_failure"],
  [commit, { sha: sha.slice(1) }, "temporary_failure"],
  [commit, { sha: sha.toUpperCase() }, "temporary_failure"],
  [commit, { sha: "b".repeat(40) }, "temporary_failure"],
] as const)("rejects an incorrect target (%#)", async (target, body, status) => {
  attachmentProvider(
    () => Response.json(body),
    target.kind === "ISSUE" ? issueTokenPermissions : branchTokenPermissions,
  );
  expect(await verify(target)).toEqual({ status });
});

it.each([301, 302, 401, 403, 404, 410, 422, 429, 500])(
  "does not follow or retry HTTP %i",
  async (status) => {
    const fetch = attachmentProvider(
      () => new Response(null, { status, headers: { location: "https://example.com" } }),
      branchTokenPermissions,
    );
    expect(await verify(branch)).toEqual({
      status: [404, 410].includes(status) ? "unavailable" : "temporary_failure",
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch.mock.calls[4]![1]?.method).toBe("DELETE");
  },
);

it.each([
  () => Response.json({ ...ref, body: "x".repeat(65536) }),
  () => new Response("invalid"),
  () => Promise.reject(new DOMException("deadline", "TimeoutError")),
])("rejects oversized, malformed or timed out responses (%#)", async (reply) => {
  const fetch = attachmentProvider(reply, branchTokenPermissions);
  expect(await verify(branch)).toEqual({ status: "temporary_failure" });
  expect(fetch).toHaveBeenCalledTimes(5);
});

it.each([
  { id: 45 },
  { owner: { id: 34, type: "User" } },
  { owner: { id: 33, type: "Organization" } },
])("rejects transfers and reused paths (%#)", async (extra) => {
  const lookup = vi.fn(() => Response.json({ sha }));
  const fetch = attachmentProvider(lookup, branchTokenPermissions, {
    repositories: () =>
      Response.json({ total_count: 1, repositories: [repository(repositoryName, extra)] }),
  });
  expect(await verify(commit)).toEqual({ status: "access_lost" });
  expect(lookup).not.toHaveBeenCalled();
  expect(fetch.mock.calls.at(-1)![1]?.method).toBe("DELETE");
});

it("revokes an over-scoped token before any repository lookup", async () => {
  const fetch = attachmentProvider(() => Response.json(issueBody), {
    ...issueTokenPermissions,
    contents: "read",
  });
  expect(await verify(issue)).toEqual({ status: "access_lost" });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls.at(-1)![1]?.method).toBe("DELETE");
});

const now = Date.UTC(2026, 0, 1);
const retryDate = new Date(now + 90_000).toUTCString();
const reset = {
  "x-ratelimit-remaining": "0",
  "x-ratelimit-reset": String(now / 1000 + 90),
};

it.each([
  { status: 403, retryAfter: "90" },
  { status: 503, retryAfter: retryDate },
  { status: 503, retryAfter: "Thursday, 01-Jan-26 00:01:30 GMT" },
  { status: 503, retryAfter: "Thu Jan  1 00:01:30 2026" },
  { status: 503, retryAfter: retryDate, cleanup: { status: 429, headers: { "retry-after": "5" } } },
  {
    status: 503,
    retryAfter: "5",
    cleanup: { status: 403, headers: { ...reset, "retry-after": "10" } },
  },
  { status: 403, retryAfter: "5", cleanup: { status: 503, headers: { "retry-after": retryDate } } },
])(
  "observes the latest provider deadline across kinds (%#)",
  async ({ status, retryAfter, cleanup }) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const fetch = attachmentProvider(
      () => new Response(null, { status, headers: { "retry-after": retryAfter } }),
      branchTokenPermissions,
      { cleanup: () => new Response(null, cleanup ?? { status: 204 }) },
    );
    expect(await verify(commit)).toEqual({ status: "temporary_failure" });
    expect(fetch.mock.calls.at(-1)![1]?.method).toBe("DELETE");
    const next = attachmentProvider(() => Response.json(issueBody), issueTokenPermissions);
    clock.mockReturnValue(now + 89_999);
    expect(await verify(issue)).toEqual({ status: "temporary_failure" });
    expect(next).not.toHaveBeenCalled();
    clock.mockReturnValue(now + 90_000);
    expect(await verify(issue)).toMatchObject({ status: "verified" });
  },
);

it.each([
  "invalid",
  "-1",
  "1.5",
  "1e3",
  "9007199254740991",
  "2027-01-01",
  "Thu, 31 Feb 2028 00:00:00 GMT",
  "Wednesday, 01-Jan-76 00:01:30 GMT",
  new Date(now - 1000).toUTCString(),
])("ignores an invalid or expired Retry-After value (%s)", async (retryAfter) => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  attachmentProvider(
    () => new Response(null, { status: 503, headers: { "retry-after": retryAfter } }),
    branchTokenPermissions,
  );
  expect(await verify(commit)).toEqual({ status: "temporary_failure" });
  attachmentProvider(() => Response.json({ sha }), branchTokenPermissions);
  expect(await verify(commit)).toMatchObject({ status: "verified" });
});
