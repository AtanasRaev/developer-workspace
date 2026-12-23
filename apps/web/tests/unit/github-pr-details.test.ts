import { expect, it, vi } from "vitest";
import { listGitHubPullRequests } from "@/modules/github-repositories/provider";
import { GitHubPullRequestQuery } from "@devws/contracts";

const base = { number: 1, title: "Test", state: "open", base: { repo: { id: 44 } } };
const author = { login: "check", type: "Bot" };
const node = { state: "APPROVED", author };
const pr = {
  number: 1,
  reviewDecision: null,
  latestOpinionatedReviews: { totalCount: 1, nodes: [node] },
};
function read(row: object, result: object = pr) {
  const reviews = vi.fn(async () => ({ data: { repository: { databaseId: 44, pr0: result } } }));
  const source = {
    repositoryId: 44,
    name: "Sample/Project",
    get: async () => Response.json([row]),
    reviews,
  };
  return listGitHubPullRequests(source, 1);
}

it("omits unsafe names, counts withheld teams and combines bot logins", async () => {
  const result = await read({
    ...base,
    user: { ...author, login: "a\nb" },
    requested_reviewers: [{ ...author, login: "check[bot]" }],
    requested_teams: [{ slug: "check" }, { name: "a\rb" }, { slug: "x".repeat(101) }, {}, null],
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
        reviewerCount: 6,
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
  { totalCount: 1, nodes: [{ ...node, author: { ...author, login: "bad\nlogin" } }] },
  { totalCount: 1, nodes: [{ ...node, author: { ...author, type: "Unknown" } }] },
])("withholds incomplete or invalid opinions", async (latestOpinionatedReviews) => {
  expect(await read(base, { ...pr, latestOpinionatedReviews })).toMatchObject({
    reviews: "unavailable",
    items: [{ review: null }],
  });
});
