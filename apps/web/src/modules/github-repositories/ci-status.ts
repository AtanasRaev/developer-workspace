import "server-only";
import { GitHubCommitSha, type GitHubCiStatus } from "@devws/contracts";
import { z } from "zod";
import type { Connection } from "./connection";
import type { VerifiedRepository } from "./provider";
import { slots, slotVariables } from "./pull-requests";

// Keep the document fixed. Inactive slots do not select a commit. The counts cover all
// contexts. GitHub requires a page size, but the query reads no single check.
const query = `query CiStatus($owner:String!, $name:String!,
  ${slots.map((i) => `$n${i}:GitObjectID!, $use${i}:Boolean!`).join(", ")}) {
  repository(owner:$owner, name:$name) {
    databaseId
    ${slots.map((i) => `c${i}:object(oid:$n${i}) @include(if:$use${i}) { ...Ci }`).join("\n")}
  }
}
fragment Ci on GitObject {
  type:__typename oid
  ... on Commit {
    statusCheckRollup {
      state
      contexts(first:1) {
        checkRunCount checkRunCountsByState { state count }
        statusContextCount statusContextCountsByState { state count }
      }
    }
  }
}`;

type Ci = NonNullable<GitHubCiStatus["items"][number]["ci"]>;
type Counts = NonNullable<Ci["counts"]>;

// The rollup of GitHub decides the state. The server never derives it from the counts.
const states = {
  EXPECTED: "pending",
  PENDING: "pending",
  SUCCESS: "success",
  FAILURE: "failure",
  ERROR: "error",
} as const;
// All values of CheckRunState and StatusState. docs/api.md describes this mapping.
const results = new Map<string, Exclude<keyof Counts, "total">>([
  ["SUCCESS", "passed"],
  ["FAILURE", "failed"],
  ["ERROR", "failed"],
  ["ACTION_REQUIRED", "failed"],
  ["CANCELLED", "failed"],
  ["STALE", "failed"],
  ["STARTUP_FAILURE", "failed"],
  ["TIMED_OUT", "failed"],
  ["EXPECTED", "pending"],
  ["IN_PROGRESS", "pending"],
  ["PENDING", "pending"],
  ["QUEUED", "pending"],
  ["WAITING", "pending"],
  ["COMPLETED", "skippedOrNeutral"],
  ["NEUTRAL", "skippedOrNeutral"],
  ["SKIPPED", "skippedOrNeutral"],
]);

const count = z.int().nonnegative();
const byState = z.array(z.object({ state: z.string(), count })).nullable();
const contexts = z.object({
  checkRunCount: count,
  checkRunCountsByState: byState,
  statusContextCount: count,
  statusContextCountsByState: byState,
});
const object = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("Commit"),
    oid: GitHubCommitSha,
    statusCheckRollup: z
      .object({ state: z.enum(["EXPECTED", "PENDING", "SUCCESS", "FAILURE", "ERROR"]), contexts })
      .nullable(),
  }),
  z.object({ type: z.enum(["Blob", "Tag", "Tree"]), oid: GitHubCommitSha }),
]);
const answer = z.object({
  errors: z.array(z.object({ type: z.string().optional(), path: z.array(z.string()) })).default([]),
  data: z.object({
    repository: z.object({ databaseId: z.int().positive() }).catchall(object.nullable()),
  }),
});

function countResults(value: z.infer<typeof contexts>): Counts | null {
  const counts = {
    total: value.checkRunCount + value.statusContextCount,
    passed: 0,
    failed: 0,
    pending: 0,
    skippedOrNeutral: 0,
  };
  for (const [rows, total] of [
    [value.checkRunCountsByState, value.checkRunCount],
    [value.statusContextCountsByState, value.statusContextCount],
  ] as const) {
    let sum = 0;
    for (const { state, count } of rows ?? []) {
      const result = results.get(state);
      if (!result) return null;
      counts[result] += count;
      sum += count;
    }
    // Never show incomplete counts as complete.
    if (sum !== total) return null;
  }
  return counts;
}

function commitCi(value: z.infer<typeof object> | null): Ci | null {
  // GitHub does not know this ID, or it is not the ID of a commit.
  if (value?.type !== "Commit") return null;
  const rollup = value.statusCheckRollup;
  if (!rollup)
    return {
      state: "none",
      counts: { total: 0, passed: 0, failed: 0, pending: 0, skippedOrNeutral: 0 },
    };
  return { state: states[rollup.state], counts: countResults(rollup.contexts) };
}

// The pilot has no GraphQL access. Null means that the CI status is not known.
export async function readCiStatus(source: Connection | VerifiedRepository, shas: string[]) {
  if (!("details" in source) || !source.details) return { status: "listed", ci: null } as const;
  const { name, repositoryId } = source;
  const variables = slotVariables(name, shas);
  const ci = await source.details("ci_status", { query, variables }, (value) => {
    const parsed = answer.safeParse(value).data;
    if (!parsed) return null;
    const { repository } = parsed.data;
    // Accept an error only for an unknown commit, where the answer has null.
    const accepted = parsed.errors.every(
      ({ type, path: [root, field, ...rest] }) =>
        root === "repository" &&
        field !== undefined &&
        !rest.length &&
        type === "NOT_FOUND" &&
        repository[field] === null,
    );
    if (
      !accepted ||
      repository.databaseId !== repositoryId ||
      Object.keys(repository).length !== shas.length + 1
    )
      return null;
    const items: GitHubCiStatus["items"] = [];
    for (const [i, sha] of shas.entries()) {
      const entry = repository["c" + i] as z.infer<typeof object> | null | undefined;
      if (entry === undefined || (entry && entry.oid !== sha)) return null;
      items.push({ sha, ci: commitCi(entry) });
    }
    return items;
  });
  return { status: "listed", ci } as const;
}
