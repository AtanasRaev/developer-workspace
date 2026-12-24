import { expect, it } from "vitest";
import {
  listGitHubBranches,
  type VerifiedRepository,
} from "@/modules/github-repositories/provider";

const old = "0".repeat(40);
const sha = (i: number) => String(i + 1).padStart(40, "a");
const tip = (name: string, i: number, extra = {}) => ({
  name,
  prefix: "refs/heads/",
  target: {
    oid: sha(i),
    message: "Subject " + i + "\n\nCo-authored-by: Private <private@example.com>",
    committedDate: "2026-01-02T03:04:05Z",
    author: { user: { login: "reader" } },
    ...extra,
  },
});
const distance = (i: number, aheadBy: number, behindBy: number) => ({
  aheadBy,
  behindBy,
  headTarget: { oid: sha(i) },
});
const names = ["main", "ahead", "behind", "topic/both"];
const repository = () => ({
  databaseId: 44,
  base: {
    name: "main",
    c0: distance(0, 0, 0),
    c1: distance(1, 2, 0),
    c2: distance(2, 0, 3),
    c3: distance(3, 4, 5),
  } as Record<string, unknown> | null,
  ...(Object.fromEntries(names.map((name, i) => ["b" + i, tip(name, i)])) as Record<
    "b0" | "b1" | "b2" | "b3",
    unknown
  >),
});
const answer = (change: (value: ReturnType<typeof repository>) => object | void = () => {}) => {
  const value = repository();
  return { data: { repository: change(value) ?? value } };
};

async function read(value: unknown, list = names) {
  const sent: { query: string; variables: Record<string, unknown> }[] = [];
  const source: VerifiedRepository = {
    repositoryId: 44,
    name: "Sample/Project",
    // The commit in the REST list is older. No item can use it.
    get: async () => Response.json(list.map((name) => ({ name, commit: { sha: old } }))),
    async details(stage, body, parse) {
      expect(stage).toBe("branch_details");
      sent.push(body as (typeof sent)[number]);
      return parse(value);
    },
  };
  const result = await listGitHubBranches(source, 1);
  if (result.status !== "listed") throw new Error("Expected a list");
  expect(result.names).toEqual(list);
  expect(result.items.map(({ name }) => name)).toEqual(list);
  expect(JSON.stringify(result)).not.toMatch(/private|0{40}/i);
  return { ...result, sent };
}

it("gives the last commit and both distances of each branch from one answer", async () => {
  const { details, items, sent } = await read(answer());
  expect(details).toBe("available");
  expect(items.map(({ isDefault }) => isDefault)).toEqual([true, false, false, false]);
  expect(items.map(({ comparison }) => comparison)).toEqual([
    { aheadBy: 0, behindBy: 0 },
    { aheadBy: 2, behindBy: 0 },
    { aheadBy: 0, behindBy: 3 },
    { aheadBy: 4, behindBy: 5 },
  ]);
  expect(items[3]!.lastCommit).toEqual({
    sha: sha(3),
    subject: "Subject 3",
    committedAt: "2026-01-02T03:04:05Z",
    author: { login: "reader", type: "user" },
    url: "https://github.com/Sample/Project/commit/" + sha(3),
  });
  expect(sent).toHaveLength(1);
});

it("sends each name as a variable and declares every variable for a short page", async () => {
  const list = ['a"){x}', "50%#&,ü"];
  const { sent } = await read(null, list);
  const [{ query, variables }] = sent as [(typeof sent)[number]];
  expect(query).not.toMatch(/a"|50%|Sample|Project|email|avatar/);
  expect(variables).toMatchObject({
    owner: "Sample",
    name: "Project",
    n0: list[0],
    ref0: "refs/heads/" + list[0],
    use0: true,
    n1: list[1],
    ref1: "refs/heads/" + list[1],
    use1: true,
    use2: false,
    use19: false,
  });
  const declared = [...query.slice(0, query.indexOf("{")).matchAll(/\$(\w+):(\w+)!/g)];
  expect(declared).toHaveLength(62);
  expect(Object.keys(variables)).toHaveLength(62);
  for (const [, name, type] of declared)
    expect(typeof variables[name!]).toBe(type === "Boolean" ? "boolean" : "string");
  const full = Array.from({ length: 20 }, (_, i) => "branch-" + i);
  expect((await read(null, full)).sent[0]!.variables).toMatchObject({
    n19: "branch-19",
    use19: true,
  });
});

it.each([
  [{ user: { login: "check[bot]" } }, { login: "check[bot]", type: "bot" }],
  [{ user: null }, null],
  [null, null],
  [{ user: { login: "private@example.com" } }, null],
])("gives only the linked account of the last commit (%#)", async (author, expected) => {
  const { items } = await read(answer((value) => void (value.b1 = tip("ahead", 1, { author }))));
  expect(items[1]!.lastCommit!.author).toEqual(expected);
});

const path = ["repository", "base", "c1"];
it.each([
  ["no comparison", undefined],
  ["an error without a type", { message: "No common ancestor", path }],
  ["an error with a type", { type: "NOT_FOUND", path }],
  ["an error in one field", { path: [...path, "aheadBy"] }],
])("keeps the other branches after %s", async (_, error) => {
  const value = answer(({ base }) => void (base!.c1 = null));
  const { details, items } = await read({ ...value, ...(error && { errors: [error] }) });
  expect(details).toBe("available");
  expect(items[1]).toMatchObject({ lastCommit: { sha: sha(1) }, comparison: null });
  expect(items[2]!.comparison).toEqual({ aheadBy: 0, behindBy: 3 });
});

const noComparison = ({ base }: ReturnType<typeof repository>) => {
  for (const i of names.keys()) base!["c" + i] = null;
};
it.each([
  undefined,
  "NOT_FOUND",
  "SERVICE_UNAVAILABLE",
  "INTERNAL",
  "TIMEOUT",
  "INSUFFICIENT_SCOPES",
])("withholds the details if every comparison fails with the error type %s", async (type) => {
  const value = answer(noComparison);
  const errors = names.map((_, i) => ({ type, path: ["repository", "base", "c" + i] }));
  for (const body of [value, { ...value, errors }]) {
    const { details, items } = await read(body);
    expect(details).toBe("unavailable");
    expect(items[0]).toEqual({
      name: "main",
      isDefault: null,
      lastCommit: null,
      comparison: null,
    });
  }
  // One good comparison shows that GitHub can compare. The default branch can be on another page.
  const one = answer((repository) => {
    noComparison(repository);
    repository.base!.c2 = distance(2, 0, 3);
  });
  const { details, items } = await read({ ...one, errors: errors.filter((_, i) => i !== 2) });
  expect(details).toBe("available");
  expect(items.map(({ comparison }) => comparison)).toEqual([
    null,
    null,
    { aheadBy: 0, behindBy: 3 },
    null,
  ]);
  expect(items[3]!.lastCommit).toMatchObject({ sha: sha(3) });
});

it("handles a page with only the default branch or only deleted branches", async () => {
  const single = (comparison: unknown, branch: unknown = tip("main", 0)) => ({
    data: { repository: { databaseId: 44, base: { name: "main", c0: comparison }, b0: branch } },
  });
  expect(await read(single(distance(0, 0, 0)), ["main"])).toMatchObject({
    details: "available",
    items: [{ isDefault: true, comparison: { aheadBy: 0, behindBy: 0 } }],
  });
  expect(await read(single(null), ["main"])).toMatchObject({
    details: "unavailable",
    items: [{ isDefault: null, lastCommit: null }],
  });
  // A comparison of another commit is an answer, for example after a push during the query.
  expect(await read(single(distance(9, 0, 0)), ["main"])).toMatchObject({
    details: "available",
    items: [{ lastCommit: { sha: sha(0) }, comparison: null }],
  });
  expect(await read(single(null, null), ["main"])).toMatchObject({
    details: "available",
    items: [{ lastCommit: null, comparison: null }],
  });
});

it("keeps the other branches when one was deleted after the list", async () => {
  const value = answer((repository) => {
    repository.b1 = null;
  });
  const errors = [{ type: "NOT_FOUND", path: ["repository", "b1"] }];
  for (const body of [value, { ...value, errors }]) {
    const { details, items } = await read(body);
    expect(details).toBe("available");
    // Even a remaining comparison has no commit to belong to.
    expect(items[1]).toEqual({
      name: "ahead",
      isDefault: false,
      lastCommit: null,
      comparison: null,
    });
    expect(items[3]!.comparison).toEqual({ aheadBy: 4, behindBy: 5 });
  }
});

it("omits a comparison of another commit than the tip", async () => {
  const { items } = await read(answer(({ base }) => void (base!.c1 = distance(9, 7, 7))));
  expect(items[1]).toMatchObject({ lastCommit: { sha: sha(1) }, comparison: null });
});

it("handles a default branch outside the page and a missing one", async () => {
  const outside = await read(answer(({ base }) => void (base!.name = "trunk")));
  expect(outside.items.map(({ isDefault }) => isDefault)).toEqual([false, false, false, false]);
  expect(outside.items[1]!.comparison).toEqual({ aheadBy: 2, behindBy: 0 });
  const missing = await read(answer((value) => void (value.base = null)));
  expect(missing.details).toBe("available");
  expect(missing.items[0]).toMatchObject({
    isDefault: false,
    lastCommit: { sha: sha(0) },
    comparison: null,
  });
});

const partial = (error: object, change: Parameters<typeof answer>[0]) => ({
  ...answer(change),
  errors: [error],
});
const without = (key: string) => (value: ReturnType<typeof repository>) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const empty = ({ base }: ReturnType<typeof repository>) => void (base!.c1 = null);
const deleted = (value: ReturnType<typeof repository>) => void (value.b1 = null);
it.each([
  ["no answer", null],
  ["null data", { data: null, errors: [{ path: ["repository"] }] }],
  ["null repository", { data: { repository: null }, errors: [{ path: ["repository"] }] }],
  ["another repository", answer((value) => void (value.databaseId = 45))],
  ["another branch", answer((value) => void (value.b1 = tip("behind", 1)))],
  ["a tag", answer((value) => void (value.b1 = { ...tip("ahead", 1), prefix: "refs/tags/" }))],
  ["a missing branch", answer(without("b1"))],
  ["a missing comparison", answer(({ base }) => void delete base!.c1)],
  ["an extra branch", answer((value) => ({ ...value, b4: tip("extra", 4) }))],
  ["an extra comparison", answer(({ base }) => void (base!.c4 = null))],
  [
    "a missing and an extra branch",
    answer((value) => ({ ...without("b1")(value), b4: tip("extra", 4) })),
  ],
  [
    "a missing and an extra comparison",
    answer(({ base }) => {
      delete base!.c1;
      base!.c4 = null;
    }),
  ],
  ["no default branch field", answer(without("base"))],
  ["a tag object", answer((value) => void (value.b1 = { ...tip("ahead", 1), target: {} }))],
  ["an invalid commit", answer((value) => void (value.b1 = tip("ahead", 1, { oid: "short" })))],
  ["an invalid time", answer((value) => void (value.b1 = tip("ahead", 1, { committedDate: "" })))],
  ["no message", answer((value) => void (value.b1 = tip("ahead", 1, { message: null })))],
  ["a negative count", answer(({ base }) => void (base!.c1 = distance(1, -1, 0)))],
  ["a text count", answer(({ base }) => void (base!.c1 = { ...distance(1, 1, 0), behindBy: "0" }))],
  ["an error without a path", partial({ message: "timeout" }, empty)],
  ["an error on the page", partial({ path: ["repository"] }, empty)],
  [
    "an error for a branch with data",
    partial({ type: "NOT_FOUND", path: ["repository", "b2"] }, deleted),
  ],
  ["another error for a deleted branch", partial({ path: ["repository", "b1"] }, deleted)],
  ["an error in a last commit", partial({ path: ["repository", "b1", "target"] }, deleted)],
  ["an error for a comparison with data", partial({ path: ["repository", "base", "c2"] }, empty)],
  ["an error under a branch field", partial({ path: ["repository", "b2", "c1"] }, empty)],
  ["another root", partial({ path: ["other", "base", "c1"] }, empty)],
  ["a resource limit", partial({ type: "RESOURCE_LIMITS_EXCEEDED", path }, empty)],
  ["a refused comparison", partial({ type: "FORBIDDEN", path }, empty)],
  [
    "one good and one bad error",
    { ...answer(empty), errors: [{ path }, { path: ["repository"] }] },
  ],
])("withholds all details after %s", async (_, value) => {
  const { details, items } = await read(value);
  expect(details).toBe("unavailable");
  for (const item of items)
    expect(item).toMatchObject({ isDefault: null, lastCommit: null, comparison: null });
});
