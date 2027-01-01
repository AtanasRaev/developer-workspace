import "../setup/page-account";
import { describe, it, expect, vi } from "vitest";
import {
  GitHubCommitQuery,
  GitHubPullRequestQuery,
  GitHubBranchQuery,
  GitHubIssueQuery,
} from "@devws/contracts";
import {
  byTitle,
  linkable,
  target,
  readView,
  query,
  commitBranch,
  checkList,
  shas,
  type Row,
} from "@/components/app/github/model";
import { loss, reason } from "@/components/app/github/status";
import { visible, visibleBranch } from "@/components/app/github/display";
import { changeMessage, refreshAfterChange } from "@/components/app/github/request";
import {
  invalidatesConnection,
  Failure,
  message,
  readFailure,
} from "@/components/app/github/request";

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
    github_binding_unavailable: "connection is unavailable",
  }))
    expect(message(new Failure(409, code), "")).toContain(notice);
  expect(message(new Failure(403), "")).toContain("no longer allowed");
  expect(message(new Failure(429), "")).toContain("limit reached");
  expect(message(new Failure(503), "Temporary")).toBe("Temporary");
});

it("sorts numbered rows by title and uses the number only for ties", () => {
  const rows = [
    { number: 1, title: "Zulu" },
    { number: 10, title: "Alpha" },
    { number: 2, title: "Alpha" },
  ] as Row[];
  expect(rows.sort(byTitle)).toEqual([
    { number: 2, title: "Alpha" },
    { number: 10, title: "Alpha" },
    { number: 1, title: "Zulu" },
  ]);
});
it("keeps the original branch for history and linking", () => {
  const name = "\u200Bשלום\u202E/👩🏽‍💻";
  const row = { name } as Row;
  expect(visible(name)).toBe("\\u{200B}שלום\\u{202E}/👩🏽‍💻");
  expect(visible("topic\u200d\u2066\ufeff")).toBe("topic\\u{200D}\\u{2066}\\u{FEFF}");
  expect(visible("مرحبا👨‍👩‍👧‍👦🏴\u{e0067}\u{e0062}\u{e007f}")).toBe(
    "مرحبا👨‍👩‍👧‍👦🏴\u{e0067}\u{e0062}\u{e007f}",
  );
  expect(visibleBranch(name)).toBe("\\u{200B}שלום\\u{202E}/👩🏽\\u{200D}💻");
  expect(target(row)).toEqual({ kind: "BRANCH", name });
  expect(commitBranch(name)).toBe(name);
});
it.each([
  "github_binding_unavailable",
  "github_revision",
  "github_connection_changed",
  "github_issue_access_lost",
  "github_pr_access_lost",
])("invalidates the repository after %s", (code) => {
  expect(invalidatesConnection(new Failure(409, code))).toBe(true);
});
it("keeps list errors separate from repository changes", () => {
  for (const error of [
    new Failure(503),
    new Failure(409, "github_branch_permission"),
    new Failure(409, "link_stale"),
    new Error(),
  ])
    expect(invalidatesConnection(error)).toBeFalsy();
});
it("refreshes after lost rights and confirmed conflicts", () => {
  for (const status of [401, 403, 404, 409])
    expect(refreshAfterChange(new Failure(status))).toBe(true);
  for (const status of [400, 429, 503]) expect(refreshAfterChange(new Failure(status))).toBe(false);
});
it.each([
  { name: "main" },
  { sha: "a".repeat(40) },
  { number: 1 },
  { number: 1, draft: true, state: "open" },
])("checks the current owner for %o", (input) => {
  const row = input as Row;
  expect(linkable(row, "dev_owner/atlas")).toBe(false);
  expect(linkable(row, null)).toBe(false);
  expect(linkable(row, "dev/atlas_repo")).toBe(true);
});

it("checks a rename in the current GitHub result before linking", () => {
  const url = "https://github.com/dev_owner/atlas/issues/39";
  expect(linkable({ url, number: 39 } as Row, "dev/atlas")).toBe(false);
  expect(linkable({ name: "main", lastCommit: { url } } as Row, "dev/atlas")).toBe(false);
});
it("distinguishes hidden marks, format characters and literal escapes", () => {
  for (const show of [visible, visibleBranch]) {
    expect(show("topic\u034f\ufe0f\u{e0100}\u115f\u0085\u0600")).toBe(
      "topic\\u{34F}\\u{FE0F}\\u{E0100}\\u{115F}\\u{85}\\u{600}",
    );
    expect(show("\\u{200B}topic")).toBe("\\\\u{200B}topic");
    expect(show("\\\u200b")).toBe("\\\\\\u{200B}");
  }
  const emoji = "שלום مرحبا e\u0301 ☀️ 1️⃣ ❤️‍🔥 👨‍👨‍👧‍👦 ©︎";
  expect(visible(emoji)).toBe(emoji);
});

it("explains a missing link only after an unconfirmed removal", () => {
  const missing = new Failure(404);
  expect(changeMessage(missing, "DELETE", true)).toBe(
    "This link is no longer available. The first removal may have succeeded.",
  );
  for (const [status, method, retry] of [
    [404, "DELETE", false],
    [404, "POST", true],
    [403, "DELETE", true],
  ] as const)
    expect(changeMessage(new Failure(status), method, retry)).toBe(
      "This action is no longer allowed. Reload the page.",
    );
});

it("escapes all branch selectors, joiners and tags even inside emoji", () => {
  for (const [raw, shown] of [
    ["😀\ufe0f", "😀\\u{FE0F}"],
    ["😀‍😀", "😀\\u{200D}😀"],
    ["🏴\u{e0061}\u{e007f}", "🏴\\u{E0061}\\u{E007F}"],
    ["❤️‍🔥", "❤\\u{FE0F}\\u{200D}🔥"],
    ["1️⃣", "1\\u{FE0F}⃣"],
    ["©︎", "©\\u{FE0E}"],
    ["👨‍👨‍👧‍👦", "👨\\u{200D}👨\\u{200D}👧\\u{200D}👦"],
  ] as const) {
    expect(visibleBranch("topic/" + raw)).toBe("topic/" + shown);
    expect(visible("topic/" + raw)).toBe("topic/" + raw);
  }
  expect(visibleBranch("topic/😀😀")).toBe("topic/😀😀");
  expect(visibleBranch("topic/🏴")).toBe("topic/🏴");
  expect(visibleBranch("❤️\ufe0f")).toBe("❤\\u{FE0F}\\u{FE0F}");
  expect(visibleBranch("a\u00a0\u2800b")).toBe("a\\u{A0}\\u{2800}b");
  expect(visible("a\u200d😀\u200db\u{e0061}")).toBe("a\\u{200D}😀\\u{200D}b\\u{E0061}");
  expect(visible("❤️\ufe0f")).toBe("❤️\\u{FE0F}");
});

describe("GitHub page access", () => {
  async function failure(status: number, code: string, scope: "item" | "project", detail?: string) {
    return readFailure(
      Response.json(
        {
          error: { code, message: "WORKSPACE_NOT_FOUND", details: [{ code: detail }] },
        },
        { status },
      ),
      scope === "item" ? "/project" : undefined,
    );
  }

  it.each(["project", "item"] as const)(
    "checks the envelope before details for %s",
    async (scope) => {
      expect((await failure(404, "WORKSPACE_NOT_FOUND", scope, "link_stale")).denial).toBe(
        "Checking access…",
      );
      expect((await failure(401, "UNAUTHENTICATED", scope)).denial).toBe(
        "You are signed out. Sign in again.",
      );
      expect(
        (
          await readFailure(
            new Response(null, { status: 401 }),
            scope === "item" ? "/project" : undefined,
          )
        ).denial,
      ).toBe("You are signed out. Sign in again.");
      for (const [status, code, detail] of [
        [403, "FORBIDDEN", undefined],
        [409, "CONFLICT", "github_archived"],
        [409, "CONFLICT", "github_pr_unavailable"],
        [409, "CONFLICT", "github_pr_access_lost"],
        [409, "CONFLICT", "github_binding_unavailable"],
        [429, "RATE_LIMITED", undefined],
        [503, "SERVICE_UNAVAILABLE", undefined],
      ] as const) {
        const result = await failure(status, code, scope, detail);
        expect(result.denial).toBeUndefined();
        expect(result.code).toBe(detail);
      }
    },
  );

  it("distinguishes a missing project from a missing task, session, cursor or link", async () => {
    expect((await failure(404, "NOT_FOUND", "project")).denial).toBe("Checking access…");
    const check = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ data: {} }))
      .mockResolvedValueOnce(Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429 }))
      .mockRejectedValueOnce(new Error());
    vi.stubGlobal("fetch", check);
    try {
      expect((await failure(404, "NOT_FOUND", "item")).denial).toBe("Checking access…");
      expect((await failure(404, "NOT_FOUND", "item")).denial).toBeUndefined();
      expect(
        (await failure(404, "NOT_FOUND", "item", "WORKSPACE_NOT_FOUND")).denial,
      ).toBeUndefined();
      expect((await failure(404, "NOT_FOUND", "item")).denial).toBeUndefined();
      expect((await failure(404, "OTHER", "project", "project_not_found")).denial).toBeUndefined();
      expect(check).toHaveBeenCalledTimes(4);
      expect(check).toHaveBeenCalledWith(
        "/project",
        expect.objectContaining({ cache: "no-store" }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
