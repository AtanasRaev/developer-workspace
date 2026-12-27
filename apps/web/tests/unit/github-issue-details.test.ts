import { emptyWork } from "../setup/github-issues";
import { GitHubIssuePage } from "@devws/contracts";
import { expect, it } from "vitest";
import {
  listGitHubIssues,
  listGitHubPullRequests,
  type VerifiedRepository,
} from "@/modules/github-repositories/provider";

const hidden = "synthetic-private-value";
const user = (login: string, type = "User") => ({
  login,
  type,
  name: hidden,
  email: hidden,
  avatar_url: hidden,
  html_url: hidden,
});
const row = (number: number, extra: object = {}) => ({
  number,
  title: "Issue " + number,
  state: "open",
  body: hidden,
  ...extra,
});
const source = (rows: unknown): VerifiedRepository => ({
  repositoryId: 44,
  name: "Sample/Project",
  get: async () => Response.json(rows),
});

async function read(...rows: object[]) {
  const { status, ...remote } = await listGitHubIssues(source(rows), 1);
  expect(status).toBe("listed");
  const page = {
    ...remote,
    items: ("items" in remote ? remote.items : []).map((item) => ({
      ...item,
      linkedWork: emptyWork,
    })),
  };
  expect(JSON.stringify(page)).not.toContain(hidden);
  // The route sends the page through this schema.
  expect(GitHubIssuePage.parse(page)).toEqual(page);
  return GitHubIssuePage.parse(page);
}

const label = (i: number) => ({ name: "label-" + i, color: "a1B2c3", description: hidden });
const shown = (i: number) => ({ name: "label-" + i, color: "a1B2c3" });
const fifteen = Array.from({ length: 15 }, (_, i) => i);
const long = "ü".repeat(300);
const common = [
  ["no label", [], []],
  ["one label", [label(0)], [shown(0)]],
  ["15 labels", fifteen.map(label), fifteen.slice(0, 10).map(shown)],
  ["an empty name", [{ name: "", color: "000000" }], [{ name: "Untitled label", color: "000000" }]],
  ["a blank name", [{ name: " \t", color: null }], [{ name: "\uFFFD", color: null }]],
  [
    "control characters",
    [{ name: "a\u0000b\u202ec\u2028", color: "ffffff" }],
    [{ name: "a\uFFFDb\uFFFDc\uFFFD", color: "ffffff" }],
  ],
  ["a long name", [{ name: long, color: null }], [{ name: "ü".repeat(255) + "…", color: null }]],
  [
    "wrong colors",
    ["#aabbcc", "abc", "gggggg", "aabbcc\n", 123456].map((color) => ({ name: "one", color })),
    Array(5).fill({ name: "one", color: null }),
  ],
] as const;
it.each(common)("gives the same labels for issues and pull requests with %s", async (...values) => {
  const [, labels, expected] = values;
  const result = { labels: expected, labelCount: labels.length };
  expect((await read(row(7, { labels }))).items[0]).toMatchObject(result);
  const pull = { ...row(7, { labels }), base: { repo: { id: 44 } } };
  expect(await listGitHubPullRequests(source([pull]), 1)).toMatchObject({ items: [result] });
});

it("accepts a label as text and keeps the page after an unusual label", async () => {
  const labels = [
    "plain",
    "a\nb",
    "",
    { name: "no color" },
    { color: "aabbcc" },
    { name: null, color: "aabbcc" },
    null,
    5,
    [],
  ];
  const page = await read(row(7, { labels }), row(8));
  expect(page.items[0]).toMatchObject({
    labels: [
      { name: "plain", color: null },
      { name: "a\uFFFDb", color: null },
      { name: "Untitled label", color: null },
      { name: "no color", color: null },
      { name: "Untitled label", color: "aabbcc" },
      { name: "Untitled label", color: "aabbcc" },
      ...Array(3).fill({ name: "Untitled label", color: null }),
    ],
    labelCount: 9,
  });
  expect(page.items[1]).toEqual({
    number: 8,
    author: null,
    createdAt: null,
    updatedAt: null,
    linkedWork: emptyWork,
    title: "Issue 8",
    state: "open",
    url: "https://github.com/Sample/Project/issues/8",
    labels: [],
    labelCount: 0,
    assignees: [],
    assigneeCount: 0,
  });
});

const people = fifteen.map((i) => user("user-" + i));
const logins = (from: number, to: number) =>
  fifteen.slice(from, to).map((i) => ({ login: "user-" + i, type: "user" }));
it.each([
  ["no assignee", [], [], 0],
  ["a null list", null, [], 0],
  ["one assignee", people.slice(0, 1), logins(0, 1), 1],
  ["15 assignees", people, logins(0, 10), 15],
  ["a bot", [user("check[bot]", "Bot")], [{ login: "check[bot]", type: "bot" }], 1],
  ["a null assignee", [null, ...people.slice(0, 2)], logins(0, 2), 3],
  [
    "unusual logins",
    ["reader@example.com", "a b", "a\nb", "", "x".repeat(96)].map((login) => user(login)),
    [],
    5,
  ],
  ["an incomplete assignee", [{ login: "reader" }, { login: 5, type: "User" }, "reader"], [], 3],
  // An unavailable identity does not use one of the ten places.
  [
    "12 assignees after three without a login",
    [null, {}, 5, ...people.slice(0, 12)],
    logins(0, 10),
    15,
  ],
])("gives the usable assignees and the total for %s", async (_, assignees, expected, count) => {
  const page = await read(row(7, { assignees, assignee: user("single") }), row(8));
  expect(page.items).toMatchObject([
    { number: 7, assignees: expected, assigneeCount: count },
    { number: 8, assignees: [], assigneeCount: 0 },
  ]);
  expect(JSON.stringify(page)).not.toMatch(/single|example\.com/);
});

it("ignores the labels and assignees of pull requests", async () => {
  const details = [
    { labels: [label(1)], assignees: [user("other")] },
    { labels: "wrong", assignees: "wrong" },
    { labels: null, assignees: { login: 5 } },
  ];
  const pulls = details.map((extra, i) => row(20 + i, { ...extra, pull_request: {} }));
  const page = await read(
    pulls[0]!,
    row(7, { labels: [label(0)], assignees: [user("reader")] }),
    ...pulls.slice(1),
    row(6),
  );
  expect(page).toMatchObject({
    items: [
      {
        number: 7,
        labels: [shown(0)],
        labelCount: 1,
        assignees: [{ login: "reader", type: "user" }],
        assigneeCount: 1,
      },
      { number: 6, labelCount: 0, assigneeCount: 0 },
    ],
    filteredPullRequests: 3,
  });
  expect(JSON.stringify(page)).not.toMatch(/label-1|other/);
  expect(await read(...pulls)).toEqual({
    items: [],
    filteredPullRequests: 3,
    hasNext: false,
    limitReached: false,
  });
});

it.each([
  { labels: "wrong" },
  { labels: { name: "one", color: "aabbcc" } },
  { labels: null },
  { assignees: "wrong" },
  { assignees: user("reader") },
])("rejects the page if a list has the wrong type (%#)", async (extra) => {
  await expect(listGitHubIssues(source([row(7), row(8, extra)]), 1)).rejects.toThrow();
});

it("reads only the issue login, account type and dates from the REST page", async () => {
  const createdAt = "2026-02-01T10:00:00Z",
    updatedAt = "2026-03-02T10:01:02.345Z";
  const page = await read(
    row(1, { user: user("user"), created_at: createdAt, updated_at: updatedAt }),
    row(2, {
      user: user("checks[bot]", "Bot"),
      created_at: "2026-02-30T12:00:00Z",
      updated_at: updatedAt,
    }),
  );
  expect(page.items).toMatchObject([
    { author: { login: "user", type: "user" }, createdAt, updatedAt },
    { author: { login: "checks[bot]", type: "bot" }, createdAt: null, updatedAt },
  ]);
});

it.each(["Mannequin", "Organization"])(
  "shows a %s author on issues and pull requests",
  async (type) => {
    const item = row(7, { user: user("example", type) });
    const expected = { author: { login: "example", type: "user" } };
    expect((await read(item)).items[0]).toMatchObject(expected);
    const pull = { ...item, base: { repo: { id: 44 } } };
    expect(await listGitHubPullRequests(source([pull]), 1)).toMatchObject({ items: [expected] });
  },
);

it.each([
  null,
  42,
  "not a time",
  [],
  {},
  user("bad\n"),
  user("a@b"),
  user("a\u202eb"),
  user("x".repeat(101)),
])("keeps issues with deleted or malformed authors and dates (%#)", async (bad) => {
  expect(
    (await read(row(1, { user: bad, created_at: bad, updated_at: bad }))).items[0],
  ).toMatchObject({ author: null, createdAt: null, updatedAt: null });
});
