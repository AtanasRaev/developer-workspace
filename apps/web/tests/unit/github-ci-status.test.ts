import { GitHubCiStatus } from "@devws/contracts";
import { expect, it } from "vitest";
import { hasPermission } from "@/modules/github-repositories/app-provider";
import { readCiStatus } from "@/modules/github-repositories/ci-status";
import type { VerifiedRepository } from "@/modules/github-repositories/provider";
import { ciAnswer, ciCommit, ciSha, counts, rollup } from "../setup/github-ci";

type Body = { query: string; variables: Record<string, unknown> };
async function read(value: unknown, shas = [ciSha(0)]) {
  const sent: Body[] = [];
  const source: VerifiedRepository = {
    repositoryId: 44,
    name: "Sample/Project",
    get: () => Promise.reject(new Error("Unexpected REST request")),
    async details(stage, body, parse) {
      expect(stage).toBe("ci_status");
      sent.push(body as Body);
      return parse(value);
    },
  };
  const { ci } = await readCiStatus(source, shas);
  // The route sends the items through this schema.
  if (ci) expect(GitHubCiStatus.shape.items.parse(ci)).toEqual(ci);
  expect(sent).toHaveLength(1);
  return { ci, ...sent[0]! };
}
const one = async (statusCheckRollup: unknown) =>
  (await read(ciAnswer([ciCommit(ciSha(0), statusCheckRollup)]))).ci?.[0]?.ci;

it("combines checks and statuses and never mixes none with another state", async () => {
  expect(await one(rollup("SUCCESS", { SUCCESS: 3 }))).toEqual({
    state: "success",
    counts: counts(3, 3),
  });
  expect(await one(rollup("FAILURE", {}, { SUCCESS: 1, FAILURE: 2 }))).toEqual({
    state: "failure",
    counts: counts(3, 1, 2),
  });
  expect(
    await one(
      rollup("PENDING", { SUCCESS: 4, SKIPPED: 1, QUEUED: 1 }, { SUCCESS: 2, EXPECTED: 1 }),
    ),
  ).toEqual({ state: "pending", counts: counts(9, 6, 0, 2, 1) });
  expect(await one(null)).toEqual({ state: "none", counts: counts(0) });
  // An empty rollup is not the same as no rollup. GitHub decides.
  expect(await one(rollup("EXPECTED"))).toEqual({ state: "pending", counts: counts(0) });
});

it.each([
  ["EXPECTED", "pending"],
  ["PENDING", "pending"],
  ["SUCCESS", "success"],
  ["FAILURE", "failure"],
  ["ERROR", "error"],
])("uses the GitHub state %s even if the counts differ", async (state, expected) => {
  expect(await one(rollup(state, { SUCCESS: 1, FAILURE: 1 }))).toEqual({
    state: expected,
    counts: counts(2, 1, 1),
  });
});

const failed = counts(2, 0, 2);
const pending = counts(2, 0, 0, 2);
const other = counts(2, 0, 0, 0, 2);
// Each value of CheckRunState in the public GraphQL schema.
it.each([
  ["ACTION_REQUIRED", failed],
  ["CANCELLED", failed],
  ["COMPLETED", other],
  ["FAILURE", failed],
  ["IN_PROGRESS", pending],
  ["NEUTRAL", other],
  ["PENDING", pending],
  ["QUEUED", pending],
  ["SKIPPED", other],
  ["STALE", failed],
  ["STARTUP_FAILURE", failed],
  ["SUCCESS", counts(2, 2)],
  ["TIMED_OUT", failed],
  ["WAITING", pending],
])("counts the check state %s", async (state, expected) => {
  expect(await one(rollup("SUCCESS", { [state]: 2 }))).toEqual({
    state: "success",
    counts: expected,
  });
});

// Each value of StatusState in the public GraphQL schema.
it.each([
  ["ERROR", failed],
  ["EXPECTED", pending],
  ["FAILURE", failed],
  ["PENDING", pending],
  ["SUCCESS", counts(2, 2)],
])("counts the status state %s", async (state, expected) => {
  expect((await one(rollup("SUCCESS", {}, { [state]: 2 })))?.counts).toEqual(expected);
});

it.each([
  ["a new check state", rollup("FAILURE", { SUCCESS: 1, SYNTHETIC: 1 })],
  ["a new check state without checks", rollup("FAILURE", { SUCCESS: 1, SYNTHETIC: 0 })],
  ["a new status state", rollup("FAILURE", { SUCCESS: 1 }, { SYNTHETIC: 1 })],
  ["an object key as a state", rollup("FAILURE", { constructor: 1 })],
  ["fewer checks than their total", rollup("FAILURE", { SUCCESS: 1 }, {}, { checkRunCount: 2 })],
  [
    "fewer statuses than their total",
    rollup("FAILURE", {}, { SUCCESS: 1 }, { statusContextCount: 2 }),
  ],
  [
    "totals that agree only together",
    rollup("FAILURE", { SUCCESS: 1 }, { SUCCESS: 2 }, { checkRunCount: 2, statusContextCount: 1 }),
  ],
  ["no check counts", rollup("FAILURE", { SUCCESS: 1 }, {}, { checkRunCountsByState: null })],
  ["no status counts", rollup("FAILURE", {}, { SUCCESS: 1 }, { statusContextCountsByState: null })],
])("keeps the known state without counts after %s", async (_, value) => {
  expect(await one(value)).toEqual({ state: "failure", counts: null });
});

it("accepts a null list for a type that the commit does not have", async () => {
  const none = { checkRunCountsByState: null };
  expect((await one(rollup("SUCCESS", {}, { SUCCESS: 1 }, none)))?.counts).toEqual(counts(1, 1));
});

it("keeps the order of the request and gives null for an ID without a commit", async () => {
  const shas = [ciSha(9), ciSha(1), ciSha(5), ciSha(3)];
  const entries = [
    ciCommit(shas[0]!, rollup("SUCCESS", { SUCCESS: 1 })),
    null,
    { type: "Tree", oid: shas[2] },
    ciCommit(shas[3]!, null),
  ];
  const errors = [{ type: "NOT_FOUND", message: "Unknown", path: ["repository", "c1"] }];
  for (const body of [ciAnswer(entries), { ...ciAnswer(entries), errors }]) {
    const { ci } = await read(body, shas);
    expect(ci).toEqual([
      { sha: shas[0], ci: { state: "success", counts: counts(1, 1) } },
      { sha: shas[1], ci: null },
      { sha: shas[2], ci: null },
      { sha: shas[3], ci: { state: "none", counts: counts(0) } },
    ]);
  }
});

it("sends a fixed document that reads states and counts only", async () => {
  const single = await read(null);
  const shas = Array.from({ length: 20 }, (_, i) => ciSha(i));
  const full = await read(ciAnswer(shas.map((sha) => ciCommit(sha, null))), shas);
  expect(full.ci?.map(({ sha }) => sha)).toEqual(shas);
  expect(full.query).toBe(single.query);
  expect(single.query).not.toMatch(/Sample|Project|c{10}/);
  // Compare all fields, so the query cannot read a name, link or log of a check.
  const fragment = single.query.slice(single.query.indexOf("fragment"));
  expect(new Set(fragment.match(/\w+/g))).toEqual(
    new Set(
      "fragment Ci on GitObject type __typename oid Commit statusCheckRollup state contexts first 1 checkRunCount checkRunCountsByState count statusContextCount statusContextCountsByState".split(
        " ",
      ),
    ),
  );
  expect(single.variables).toMatchObject({
    owner: "Sample",
    name: "Project",
    n0: ciSha(0),
    use0: true,
    use1: false,
    use19: false,
  });
  expect(full.variables).toMatchObject({ n19: ciSha(19), use0: true, use19: true });
  const declared = [
    ...single.query.slice(0, single.query.indexOf("{")).matchAll(/\$(\w+):(\w+)!/g),
  ].map(([, name]) => name);
  expect(declared).toHaveLength(42);
  expect(Object.keys(single.variables).sort()).toEqual(declared.sort());
});

const good = ciCommit(ciSha(0), rollup("SUCCESS", { SUCCESS: 1 }));
const second = ciCommit(ciSha(1), rollup("SUCCESS", { SUCCESS: 1 }));
const missing = ciAnswer([good, null]);
it.each([
  ["no answer", null],
  ["null data", { data: null, errors: [{ path: ["repository"] }] }],
  ["null repository", { data: { repository: null } }],
  ["another repository", ciAnswer([good, second], { databaseId: 45 })],
  ["one commit less", ciAnswer([good])],
  ["one commit more", ciAnswer([good, second, null])],
  ["another field", ciAnswer([good], { c2: null })],
  ["another commit", ciAnswer([good, ciCommit(ciSha(2), null)])],
  ["another tree", ciAnswer([good, { type: "Tree", oid: ciSha(2) }])],
  ["no commit ID", ciAnswer([good, { ...second, oid: undefined }])],
  ["a commit without a rollup field", ciAnswer([good, { type: "Commit", oid: ciSha(1) }])],
  ["an unknown object type", ciAnswer([good, { ...second, type: "Other" }])],
  ["a new rollup state", ciAnswer([good, ciCommit(ciSha(1), rollup("SYNTHETIC"))])],
  [
    "a negative count",
    ciAnswer([good, ciCommit(ciSha(1), rollup("SUCCESS", { SUCCESS: 2, FAILURE: -1 }))]),
  ],
  [
    "no totals",
    ciAnswer([good, ciCommit(ciSha(1), rollup("SUCCESS", {}, {}, { checkRunCount: undefined }))]),
  ],
  ["an error beside complete data", { ...ciAnswer([good, second]), errors: [{ message: "x" }] }],
  [
    "a refused rollup",
    {
      ...ciAnswer([good, ciCommit(ciSha(1), null)]),
      errors: [{ type: "FORBIDDEN", path: ["repository", "c1", "statusCheckRollup"] }],
    },
  ],
  [
    "a missing rollup",
    {
      ...ciAnswer([good, ciCommit(ciSha(1), null)]),
      errors: [{ type: "NOT_FOUND", path: ["repository", "c1", "statusCheckRollup"] }],
    },
  ],
  ["a refused commit", { ...missing, errors: [{ type: "FORBIDDEN", path: ["repository", "c1"] }] }],
  ["an error without a type", { ...missing, errors: [{ path: ["repository", "c1"] }] }],
  [
    "an error in an unknown commit",
    { ...missing, errors: [{ type: "NOT_FOUND", path: ["repository", "c1", "oid"] }] },
  ],
  [
    "an error for a commit with data",
    { ...missing, errors: [{ type: "NOT_FOUND", path: ["repository", "c0"] }] },
  ],
  [
    "an error on the repository",
    { ...missing, errors: [{ type: "NOT_FOUND", path: ["repository"] }] },
  ],
  [
    "an error under another root",
    { ...missing, errors: [{ type: "NOT_FOUND", path: ["other", "c1"] }] },
  ],
  [
    "one accepted and one other error",
    {
      ...missing,
      errors: [{ type: "NOT_FOUND", path: ["repository", "c1"] }, { path: ["repository"] }],
    },
  ],
  [
    "one unknown commit and one error for a commit with data",
    {
      ...missing,
      errors: ["c1", "c0"].map((field) => ({ type: "NOT_FOUND", path: ["repository", field] })),
    },
  ],
])("withholds the complete answer after %s", async (_, value) => {
  expect((await read(value, [ciSha(0), ciSha(1)])).ci).toBeNull();
});

it("needs all three grants for the CI status and one for each list", () => {
  for (let mask = 0; mask < 32; mask++) {
    expect(hasPermission(mask, "ci")).toBe((mask & 26) === 26);
    expect(hasPermission(mask, "pull_requests")).toBe((mask & 1) === 1);
    expect(hasPermission(mask, "contents")).toBe((mask & 2) === 2);
    expect(hasPermission(mask, "issues")).toBe((mask & 4) === 4);
  }
});
