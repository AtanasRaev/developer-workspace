import { describe, it, expect } from "vitest";
import {
  GitHubCommitQuery,
  GitHubPullRequestQuery,
  GitHubBranchQuery,
  GitHubIssueQuery,
} from "@devws/contracts";
import {
  readView,
  query,
  commitBranch,
  checkList,
  shas,
  type Row,
} from "@/components/app/github/model";
import { loss, reason } from "@/components/app/github/status";
import { Failure, message } from "@/components/app/github/request";

describe("GitHub navigation", () => {
  it.each([
    "view=constructor&page=01&state=merged",
    "page=51&view=a",
    "page=2&page=3&state=all&state=closed",
    "view=issues&view=commits&page=-1",
  ])("ignores invalid URL values %s", (input) => {
    expect(readView(new URLSearchParams(input))).toEqual({
      view: "pull-requests",
      page: 1,
      state: "open",
      branch: "",
    });
  });
  it.each([
    "view=commits&branch=topic%2Fשלום&page=50",
    "view=commits&branch=refs/main",
    "view=pull-requests&state=closed&page=7",
    "view=branches&branch=bad",
    "view=issues&state=closed",
  ])("round trips only valid server parameters %s", (input) => {
    const view = readView(new URLSearchParams(input));
    expect(readView(new URLSearchParams(query(view)))).toEqual(view);
    const schema = {
      commits: GitHubCommitQuery,
      branches: GitHubBranchQuery,
      issues: GitHubIssueQuery,
      "pull-requests": GitHubPullRequestQuery,
    }[view.view];
    expect(schema.safeParse(Object.fromEntries(new URLSearchParams(query(view, 3)))).success).toBe(
      true,
    );
  });
  it.each([
    "",
    "refs/heads/topic",
    "a".repeat(40),
    "a\\b",
    "bad\nname",
    "a..b",
    "a~",
    "a?",
    "a@{",
    "a".repeat(1025),
  ])("drops invalid commit branches %s", (value) => expect(commitBranch(value)).toBe(""));
  it("batches distinct commit IDs", () => {
    const rows = Array.from(
      { length: 24 },
      (_, n) => ({ sha: n.toString(16).padStart(40, "0") }) as Row,
    );
    expect(shas([rows[0]!, ...rows])).toEqual(
      rows.slice(0, 20).map((row) => ("sha" in row ? row.sha : null)),
    );
  });
  it.each(["javascript:alert(1)", "https://example.test/a/b/commit/abc"])(
    "rejects unsafe commit links %s",
    (url) => {
      const bad = {
        url,
        sha: "a".repeat(40),
        committedAt: new Date().toISOString(),
        linkedWork: { tasks: [], sessions: [] },
      } as unknown as Row;
      expect(() =>
        checkList({ hasNext: false, limitReached: false, items: [bad] }, "commits"),
      ).toThrow();
    },
  );
});
it("distinguishes all discovery and access failures", () => {
  expect(new Set(Object.values(loss)).size).toBe(9);
  expect(new Set(Object.values(reason)).size).toBe(7);
  for (const [code, notice] of Object.entries({
    attachment_limit: "Limit reached",
    link_limit: "Limit reached",
    attachment_exists: "Already linked",
    link_duplicate: "Already linked",
    github_attachment_unavailable: "no longer available",
    github_pr_unavailable: "no longer available",
    github_binding_unavailable: "not configured",
  }))
    expect(message(new Failure(409, code), "")).toContain(notice);
  expect(message(new Failure(403), "")).toContain("no longer allowed");
  expect(message(new Failure(429), "")).toContain("limit reached");
  expect(message(new Failure(503), "Temporary")).toBe("Temporary");
});
