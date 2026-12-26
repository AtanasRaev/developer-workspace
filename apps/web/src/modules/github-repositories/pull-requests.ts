import "server-only";
import {
  GITHUB_ISSUE_TITLE_LIMIT,
  GITHUB_PULL_REQUEST_PAGE_SIZE,
  GitHubCommitSha,
  GitHubPullRequestItem,
} from "@devws/contracts";
import { z } from "zod";
import type { VerifiedRepository } from "./provider";

export function issueTitle(title: string, fallback = "Untitled issue"): string {
  const characters = Array.from(
    title.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/gu, "\uFFFD").trim(),
  );
  if (characters.length <= GITHUB_ISSUE_TITLE_LIMIT) return characters.join("") || fallback;
  return characters.slice(0, GITHUB_ISSUE_TITLE_LIMIT - 1).join("") + "…";
}

const loginPattern = /^[\w-]{1,95}(?:\[bot\])?$/;
export const actor = z.object({ login: z.string(), type: z.string() });
const team = z.object({
  slug: z.string().nullish(),
  name: z.string().nullish(),
  privacy: z.unknown().optional(),
});
type Label = { name: string; color?: unknown };
// GitHub can give an issue label as plain text. An unusual entry must not hide the page.
const issueLabel = z
  .union([
    z.string().transform((name): Label => ({ name })),
    z.object({ name: z.string().catch(""), color: z.unknown().optional() }),
  ])
  .catch({ name: "" });
const timestamp = z.iso.datetime().nullable().catch(null);
const timestamps = { created_at: timestamp, updated_at: timestamp };
const branch = GitHubPullRequestItem.shape.headBranch.catch(null);
const issueDetails = z.object({
  ...timestamps,
  user: actor
    .extend({ type: z.enum(["User", "Bot"]) })
    .nullable()
    .catch(null),
  labels: z.array(issueLabel).default([]),
  assignees: z.array(actor.nullable().catch(null)).nullish(),
});
const pull = z
  .object({
    number: z.int().positive(),
    title: z.string().min(1).max(256),
    draft: z.boolean().default(false),
    state: z.enum(["open", "closed"]),
    ...timestamps,
    base: z.object({ ref: branch, repo: z.object({ id: z.int().positive() }) }),
    merged_at: z.iso.datetime().nullish(),
    closed_at: z.iso.datetime().nullish(),
    // A missing repository or an invalid ref must not discard the other fields.
    head: z
      .object({
        ref: branch,
        sha: GitHubCommitSha.nullable().catch(null),
        repo: z.object({ id: z.int().positive() }).nullable().catch(null),
      })
      .nullable()
      .catch(null),
    user: actor.nullish(),
    labels: z.array(z.object({ name: z.string(), color: z.unknown() })).default([]),
    requested_reviewers: z.array(actor.nullable()).default([]),
    requested_teams: z.array(team.nullable()).default([]),
  })
  .refine((row) => row.state === "closed" || !row.merged_at);
export const pullRequestsSchema = z.array(pull).max(GITHUB_PULL_REQUEST_PAGE_SIZE);

type Person = NonNullable<GitHubPullRequestItem["author"]>;
type Reviewer = GitHubPullRequestItem["reviewers"][number];
export function person(value?: z.infer<typeof actor> | null): Person | null {
  if (!value || !loginPattern.test(value.login)) return null;
  return { login: value.login, type: value.type === "Bot" ? "bot" : "user" };
}

function labelFields(labels: Label[]) {
  return {
    labels: labels.slice(0, 10).map(({ name, color }) => ({
      name: issueTitle(name, "Untitled label"),
      color: typeof color === "string" && /^[a-f\d]{6}$/i.test(color) ? color : null,
    })),
    labelCount: labels.length,
  };
}

export function issueFields(row: unknown) {
  const { labels, assignees, user, created_at, updated_at } = issueDetails.parse(row);
  const people = assignees ?? [];
  return {
    createdAt: created_at,
    updatedAt: updated_at,
    author: person(user),
    ...labelFields(labels),
    // An unavailable identity counts, but has no entry.
    assignees: people
      .map(person)
      .filter((entry) => entry !== null)
      .slice(0, 10),
    assigneeCount: people.length,
  };
}

export function pullRequestItem(
  row: z.infer<typeof pull>,
  url: string,
  result?: z.infer<typeof opinion>,
): Omit<GitHubPullRequestItem, "linkedWork"> {
  const reviewers = new Map<string, Reviewer>();
  let omitted = 0;
  function add(
    who: Person | { type: "team"; login: string } | null,
    state: Reviewer["result"] = null,
  ) {
    if (!who) {
      omitted++;
      return;
    }
    // The GraphQL Bot login can omit the REST suffix.
    const login = who.type === "bot" ? who.login.replace(/\[bot\]$/, "") : who.login;
    const key = who.type + ":" + login.toLowerCase();
    const previous = reviewers.get(key);
    reviewers.set(key, {
      ...(previous ?? who),
      requested: previous?.requested ?? state === null,
      result: state,
    });
  }
  for (const user of row.requested_reviewers) add(person(user));
  for (const entry of row.requested_teams) {
    // GitHub shows a secret team only to its members and the organization owners.
    const login = entry?.privacy === "secret" ? null : entry?.slug || entry?.name;
    add(
      login && login.length <= 100 && !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(login)
        ? { type: "team", login }
        : null,
    );
  }
  const opinions = result?.latestOpinionatedReviews;
  for (const node of opinions?.nodes ?? []) add(person(node.author), node.state);
  return {
    number: row.number,
    title: row.title,
    draft: row.draft,
    url,
    state: row.merged_at ? "merged" : row.state,
    mergedAt: row.merged_at ?? null,
    closedAt: row.closed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    headBranch: row.head?.ref ?? null,
    baseBranch: row.base.ref,
    isFork: row.head?.repo ? row.head.repo.id !== row.base.repo.id : null,
    headSha: row.head?.sha ?? null,
    author: person(row.user),
    ...labelFields(row.labels),
    reviewers: [...reviewers.values()].slice(0, 10),
    reviewerCount: reviewers.size + omitted,
    review: result
      ? {
          decision: result.reviewDecision,
          totalCount: result.latestOpinionatedReviews.totalCount,
          approvals: result.latestOpinionatedReviews.nodes.filter(
            (node) => node.state === "APPROVED",
          ).length,
          changesRequested: result.latestOpinionatedReviews.nodes.filter(
            (node) => node.state === "CHANGES_REQUESTED",
          ).length,
        }
      : null,
  };
}

// One slot for each entry of a page. The review, branch and CI queries have the same size.
export const slots = Array.from({ length: GITHUB_PULL_REQUEST_PAGE_SIZE }, (_, i) => i);
// GitHub requires a value for each declared variable, also in an inactive slot.
export function slotVariables(fullName: string, values: (string | number)[]) {
  const [owner, name] = fullName.split("/");
  const variables: Record<string, unknown> = { owner, name };
  for (const i of slots) {
    variables["n" + i] = values[i] ?? values[0];
    variables["use" + i] = i < values.length;
  }
  return variables;
}

// Keep the document fixed. Inactive slots do not select a pull request.
const query = `query PullReviews($owner:String!, $name:String!,
  ${slots.map((i) => `$n${i}:Int!, $use${i}:Boolean!`).join(", ")}) {
  repository(owner:$owner, name:$name) {
    databaseId
    ${slots.map((i) => `pr${i}:pullRequest(number:$n${i}) @include(if:$use${i}) { ...Reviews }`).join("\n")}
  }
}
fragment Reviews on PullRequest {
  number reviewDecision
  latestOpinionatedReviews(first:100) {
    totalCount nodes { state author { login type:__typename } }
  }
}`;
const opinion = z.object({
  number: z.int().positive(),
  reviewDecision: GitHubPullRequestItem.shape.review.unwrap().shape.decision,
  latestOpinionatedReviews: z
    .object({
      totalCount: z.int().nonnegative(),
      nodes: z
        .array(
          z.object({
            state: GitHubPullRequestItem.shape.reviewers.element.shape.result.unwrap(),
            // An unusual author is an unavailable identity. The opinion still counts.
            author: actor
              .extend({ type: z.enum(["User", "Bot", "Mannequin"]) })
              .nullable()
              .catch(null),
          }),
        )
        .max(100),
    })
    .refine(({ totalCount, nodes }) => totalCount === nodes.length),
});
const answer = z.object({
  errors: z.never().optional(),
  data: z.object({ repository: z.object({ databaseId: z.int().positive() }).catchall(opinion) }),
});

export async function readReviews(
  send: NonNullable<VerifiedRepository["details"]>,
  fullName: string,
  repositoryId: number,
  numbers: number[],
) {
  const variables = slotVariables(fullName, numbers);
  return send("reviews", { query, variables }, (value) => {
    const repository = answer.safeParse(value).data?.data.repository;
    if (
      !repository ||
      repository.databaseId !== repositoryId ||
      Object.keys(repository).length !== numbers.length + 1
    )
      return null;
    const results = [];
    for (const [i, number] of numbers.entries()) {
      const entry = repository["pr" + i];
      if (entry?.number !== number) return null;
      results.push(entry);
    }
    return results;
  });
}
