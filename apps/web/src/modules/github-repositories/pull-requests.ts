import "server-only";
import {
  GITHUB_ISSUE_TITLE_LIMIT,
  GITHUB_PULL_REQUEST_PAGE_SIZE,
  type GitHubPullRequestItem,
} from "@devws/contracts";
import { z } from "zod";

export function issueTitle(title: string, fallback = "Untitled issue"): string {
  const characters = Array.from(
    title.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/gu, "\uFFFD").trim(),
  );
  if (characters.length <= GITHUB_ISSUE_TITLE_LIMIT) return characters.join("") || fallback;
  return characters.slice(0, GITHUB_ISSUE_TITLE_LIMIT - 1).join("") + "…";
}

const actor = z.object({ login: z.string(), type: z.string() });
const team = z.object({ slug: z.string().nullish(), name: z.string().nullish() });
const pull = z
  .object({
    number: z.int().positive(),
    title: z.string().min(1).max(256),
    draft: z.boolean().default(false),
    state: z.enum(["open", "closed"]),
    base: z.object({ repo: z.object({ id: z.int().positive() }) }),
    merged_at: z.iso.datetime().nullish(),
    closed_at: z.iso.datetime().nullish(),
    user: actor.nullish(),
    labels: z.array(z.object({ name: z.string(), color: z.unknown() })).default([]),
    requested_reviewers: z.array(actor.nullable()).default([]),
    requested_teams: z.array(team.nullable()).default([]),
  })
  .refine((row) => row.state === "closed" || !row.merged_at);
export const pullRequestsSchema = z.array(pull).max(GITHUB_PULL_REQUEST_PAGE_SIZE);

type Person = NonNullable<GitHubPullRequestItem["author"]>;
type Reviewer = GitHubPullRequestItem["reviewers"][number];
function person(value?: z.infer<typeof actor> | null): Person | null {
  if (!value || !/^[\w-]{1,95}(?:\[bot\])?$/.test(value.login)) return null;
  return { login: value.login, type: value.type === "Bot" ? "bot" : "user" };
}

export function pullRequestItem(row: z.infer<typeof pull>, url: string): GitHubPullRequestItem {
  const reviewers = new Map<string, Reviewer>();
  let omitted = 0;
  function add(who: Person | { type: "team"; login: string } | null) {
    if (!who) {
      omitted++;
      return;
    }
    reviewers.set(who.type + ":" + who.login.toLowerCase(), {
      ...who,
      requested: true,
      result: null,
    });
  }
  for (const user of row.requested_reviewers) add(person(user));
  for (const entry of row.requested_teams) {
    const login = entry?.slug || entry?.name;
    add(
      login && login.length <= 100 && !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(login)
        ? { type: "team", login }
        : null,
    );
  }
  return {
    number: row.number,
    title: row.title,
    draft: row.draft,
    url,
    state: row.merged_at ? "merged" : row.state,
    mergedAt: row.merged_at ?? null,
    closedAt: row.closed_at ?? null,
    author: person(row.user),
    labels: row.labels.slice(0, 10).map(({ name, color }) => ({
      name: issueTitle(name, "Untitled label"),
      color: typeof color === "string" && /^[a-f\d]{6}$/i.test(color) ? color : null,
    })),
    labelCount: row.labels.length,
    reviewers: [...reviewers.values()].slice(0, 10),
    reviewerCount: reviewers.size + omitted,
    review: null,
  };
}
