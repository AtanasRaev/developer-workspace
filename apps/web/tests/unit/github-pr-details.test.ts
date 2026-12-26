import { expect, it, vi } from "vitest";
import {
  listGitHubPullRequests,
  type VerifiedRepository,
} from "@/modules/github-repositories/provider";
import { GitHubPullRequestQuery } from "@devws/contracts";
import { graphqlRequest } from "@/modules/github-repositories/installation-limit";

const base = { number: 1, title: "Test", state: "open", base: { repo: { id: 44 } } };
const author = { login: "check", type: "Bot" };
const node = { state: "APPROVED", author };
const pr = {
  number: 1,
  reviewDecision: null,
  latestOpinionatedReviews: { totalCount: 1, nodes: [node] },
};
const query = vi.fn();
function read(row: object, result: object = pr) {
  const details: NonNullable<VerifiedRepository["details"]> = async (stage, body, parse) => {
    query(stage, body);
    return parse({ data: { repository: { databaseId: 44, pr0: result } } });
  };
  const source = {
    repositoryId: 44,
    name: "Sample/Project",
    get: async () => Response.json([row]),
    details,
  };
  return listGitHubPullRequests(source, 1);
}

it("omits unsafe names, counts withheld teams and combines bot logins", async () => {
  const result = await read({
    ...base,
    user: { ...author, login: "a\nb" },
    requested_reviewers: [{ ...author, login: "check[bot]" }],
    requested_teams: [
      { slug: "check", privacy: "closed" },
      { slug: "hidden-group", name: "Hidden group", privacy: "secret" },
      { name: "a\rb" },
      { slug: "x".repeat(101) },
      {},
      null,
    ],
    labels: [
      { name: " ", color: 123456 },
      { name: "  title\n", color: "aabbcc" },
    ],
  });
  expect(result).toMatchObject({
    reviews: "available",
    items: [
      {
        author: null,
        reviewerCount: 7,
        reviewers: [
          { login: "check[bot]", type: "bot", requested: true, result: "APPROVED" },
          { login: "check", type: "team", requested: true, result: null },
        ],
        labels: [
          { name: "Untitled label", color: null },
          { name: "title�", color: "aabbcc" },
        ],
      },
    ],
  });
});

it("rejects a merged row in the open list and a merged-only filter", async () => {
  expect(GitHubPullRequestQuery.safeParse({ revision: "1", state: "merged" }).success).toBe(false);
  await expect(read({ ...base, merged_at: "2026-01-01T00:00:00Z" })).rejects.toThrow();
});

it.each([
  { totalCount: 101, nodes: Array(101).fill(node) },
  { totalCount: 2, nodes: [node] },
  { totalCount: 1, nodes: [{ ...node, state: "READ" }] },
])("withholds incomplete or invalid opinions", async (latestOpinionatedReviews) => {
  expect(await read(base, { ...pr, latestOpinionatedReviews })).toMatchObject({
    reviews: "unavailable",
    items: [{ review: null }],
  });
});

it.each([
  { login: "bad\nlogin", type: "User" },
  { login: "a.b", type: "User" },
  { login: "group", type: "Organization" },
  { login: "group", type: "EnterpriseUserAccount" },
])("counts the opinion of an unusual author without a name", async (unusual) => {
  const nodes = [node, { state: "CHANGES_REQUESTED", author: unusual }];
  const result = await read(base, {
    ...pr,
    latestOpinionatedReviews: { totalCount: 2, nodes },
  });
  expect(result).toMatchObject({
    reviews: "available",
    items: [{ reviewerCount: 2, review: { approvals: 1, changesRequested: 1, totalCount: 2 } }],
  });
  expect(result).toHaveProperty("items.0.reviewers", [
    { login: "check", type: "bot", requested: false, result: "APPROVED" },
  ]);
});

it("sends every declared variable for a short page", async () => {
  query.mockClear();
  await read(base);
  const [stage, { query: text, variables }] = query.mock.calls[0]!;
  expect(stage).toBe("reviews");
  const declared = [...text.slice(0, text.indexOf("{")).matchAll(/\$(\w+):(\w+)!/g)];
  expect(declared).toHaveLength(42);
  expect(Object.keys(variables)).toHaveLength(42);
  const types = { String: "string", Int: "number", Boolean: "boolean" };
  for (const [, name, type] of declared)
    expect(typeof variables[name!]).toBe(types[type as keyof typeof types]);
});

const execute = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ getDb: () => ({ $executeRaw: execute }) }));

it("requires both GraphQL budget headers and bounds the reset delay", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    for (const [resource, remaining, reset, delay] of [
      ["core", "0", "0", null],
      ["graphql", "1", "0", null],
      ["graphql", "0", "0", 60000],
      ["graphql", "0", "1e30", 60000],
      ["graphql", "0", String(Math.floor(now / 1000) + 7200), 3600000],
    ] as const) {
      execute.mockClear();
      vi.stubGlobal("fetch", async () =>
        Response.json(
          { errors: [{ message: "rate limit" }] },
          {
            status: resource === "graphql" && remaining === "0" ? 429 : 200,
            headers: {
              "x-ratelimit-resource": resource,
              "x-ratelimit-remaining": remaining,
              "x-ratelimit-reset": reset,
            },
          },
        ),
      );
      const sent = graphqlRequest("11|22", () => fetch("https://api.github.com/graphql"));
      if (delay === null) await sent;
      else await expect(sent).rejects.toMatchObject({ shared: false });
      if (delay === null) expect(execute).not.toHaveBeenCalled();
      else
        expect(execute).toHaveBeenCalledWith(
          expect.anything(),
          "github|graphql|11|22",
          now + delay,
        );
    }
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it.each([
  [{ sha: "a1".repeat(20) }, "a1".repeat(20)],
  [
    { sha: "a1".repeat(20), ref: "feature/safe", repo: null, label: "synthetic-private-value" },
    "a1".repeat(20),
  ],
  [undefined, null],
  [null, null],
  [{}, null],
  [{ sha: "A1".repeat(20) }, null],
  [{ sha: "a1" }, null],
  ["text", null],
])("reads the last commit ID independently and keeps the page (%#)", async (head, headSha) => {
  const result = await read({ ...base, head });
  expect(result).toMatchObject({ status: "listed", items: [{ number: 1, headSha }] });
  expect(JSON.stringify(result)).not.toContain("synthetic-private-value");
});

const createdAt = "2026-02-01T10:00:00Z";
const updatedAt = "2026-03-02T10:01:02.345Z";
it.each([
  [44, false],
  [45, true],
  [null, null],
  [0, null],
  [-1, null],
  [1.25, null],
  ["45", null],
  [Number.MAX_SAFE_INTEGER + 1, null],
  [{ name: "private" }, null],
] as const)("uses the head repository ID for the fork flag (%#)", async (id, isFork) => {
  const result = await read({
    ...base,
    created_at: createdAt,
    updated_at: updatedAt,
    head: { ref: "topic/測試", sha: "bad", repo: { id, fork: false, name: "private" } },
    base: { ...base.base, ref: "main" },
  });
  expect(result).toMatchObject({
    items: [
      { createdAt, updatedAt, headBranch: "topic/測試", baseBranch: "main", isFork, headSha: null },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("private");
});

it.each([
  null,
  false,
  42,
  {},
  ["main"],
  "a\u0000b",
  "a\u202eb",
  "a..b",
  "bad.lock",
  "x".repeat(1025),
  "\ud800",
])("isolates malformed dates and refs (%#)", async (bad) => {
  const sha = "a".repeat(40);
  expect(
    await read({
      ...base,
      created_at: bad,
      updated_at: bad,
      base: { ...base.base, ref: bad },
      head: { ref: bad, repo: { id: 45 }, sha },
    }),
  ).toMatchObject({
    items: [
      {
        createdAt: null,
        updatedAt: null,
        headBranch: null,
        baseBranch: null,
        isFork: true,
        headSha: sha,
      },
    ],
  });
});
it("preserves each valid field when the head repository has been deleted", async () => {
  const ref = "x".repeat(1024);
  expect(await read({ ...base, updated_at: updatedAt, head: { ref, repo: null } })).toMatchObject({
    items: [
      {
        headBranch: ref,
        baseBranch: null,
        isFork: null,
        createdAt: null,
        updatedAt,
      },
    ],
  });
});
