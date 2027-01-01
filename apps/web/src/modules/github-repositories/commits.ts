import "server-only";
import {
  GITHUB_COMMIT_SUBJECT_LIMIT,
  GitHubCommitSha,
  githubCommitUrl,
  type GitHubBranchPage,
  type GitHubCommitPage,
} from "@devws/contracts";
import { z } from "zod";
import { person, slots, slotVariables } from "./pull-requests";
import type { VerifiedRepository } from "./provider";

export function commitSubject(message: string): string {
  const firstLineEnd = message.search(/[\n\r\u0085\u2028\u2029]/);
  const firstLine = firstLineEnd < 0 ? message : message.slice(0, firstLineEnd);
  const characters = Array.from(
    firstLine.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, "\uFFFD").trim(),
  );
  if (characters.length <= GITHUB_COMMIT_SUBJECT_LIMIT) return characters.join("");
  return characters.slice(0, GITHUB_COMMIT_SUBJECT_LIMIT - 1).join("") + "…";
}

// The author is the linked GitHub account. The name and email in the Git data are
// free text, so no caller reads them.
export function commitItem(
  repositoryName: string,
  sha: string,
  message: string,
  committedAt: string,
  author: Parameters<typeof person>[0],
): Omit<GitHubCommitPage["items"][number], "linkedWork"> {
  return {
    sha,
    subject: commitSubject(message),
    committedAt,
    author: person(author),
    url: githubCommitUrl(repositoryName, sha)!,
  };
}

// Keep the document fixed. Inactive slots do not select a branch.
const query = `query BranchDetails($owner:String!, $name:String!,
  ${slots.map((i) => `$n${i}:String!, $ref${i}:String!, $use${i}:Boolean!`).join(", ")}) {
  repository(owner:$owner, name:$name) {
    databaseId
    base:defaultBranchRef {
      name
      ${slots.map((i) => `c${i}:compare(headRef:$n${i}) @include(if:$use${i}) { ...Distance }`).join("\n")}
    }
    ${slots.map((i) => `b${i}:ref(qualifiedName:$ref${i}) @include(if:$use${i}) { ...Tip }`).join("\n")}
  }
}
fragment Distance on Comparison { aheadBy behindBy headTarget { oid } }
fragment Tip on Ref {
  name prefix target { ... on Commit { oid message committedDate author { user { login } } } }
}`;
const distance = z.object({
  aheadBy: z.int().nonnegative(),
  behindBy: z.int().nonnegative(),
  headTarget: z.object({ oid: GitHubCommitSha }),
});
const tip = z.object({
  name: z.string(),
  prefix: z.literal("refs/heads/"),
  target: z.object({
    oid: GitHubCommitSha,
    message: z.string(),
    committedDate: z.iso.datetime(),
    author: z.object({ user: z.object({ login: z.string() }).nullable() }).nullable(),
  }),
});
const answer = z.object({
  errors: z.array(z.object({ type: z.string().optional(), path: z.array(z.string()) })).default([]),
  data: z.object({
    repository: z
      .object({
        databaseId: z.int().positive(),
        base: z.object({ name: z.string() }).catchall(distance.nullable()).nullable(),
      })
      .catchall(tip.nullable()),
  }),
});

type Branch = Omit<GitHubBranchPage["items"][number], "linkedWork">;
export function readBranches(
  send: NonNullable<VerifiedRepository["details"]>,
  fullName: string,
  repositoryId: number,
  names: string[],
) {
  const variables = slotVariables(fullName, names);
  for (const i of slots) variables["ref" + i] = "refs/heads/" + variables["n" + i];
  return send("branch_details", { query, variables }, (value): Branch[] | null => {
    const parsed = answer.safeParse(value).data;
    if (!parsed) return null;
    const { repository } = parsed.data;
    const { base } = repository;
    // GitHub can report a deleted branch or a comparison that it cannot make as an
    // error. Accept it only where the answer has null for that one branch.
    const accepted = parsed.errors.every(({ type, path: [root, field, alias] }) => {
      if (root !== "repository" || !field) return false;
      if (alias === undefined) return type === "NOT_FOUND" && repository[field] === null;
      return field === "base" && base?.[alias] === null && !/LIMIT|FORBIDDEN/.test(type ?? "");
    });
    if (
      !accepted ||
      repository.databaseId !== repositoryId ||
      Object.keys(repository).length !== names.length + 2 ||
      (base && Object.keys(base).length !== names.length + 1)
    )
      return null;
    const items: Branch[] = [];
    for (const [i, name] of names.entries()) {
      const branch = repository["b" + i] as z.infer<typeof tip> | null | undefined;
      const compared = base ? (base["c" + i] as z.infer<typeof distance> | null | undefined) : null;
      if (branch === undefined || compared === undefined || (branch && branch.name !== name))
        return null;
      const commit = branch?.target;
      items.push({
        name,
        isDefault: base?.name === name,
        lastCommit: commit
          ? commitItem(
              fullName,
              commit.oid,
              commit.message,
              commit.committedDate,
              // GitHub gives no account type here. Only a bot login has this suffix.
              commit.author?.user && {
                login: commit.author.user.login,
                type: commit.author.user.login.endsWith("[bot]") ? "Bot" : "User",
              },
            )
          : null,
        // A tag with this name or a push during the query can give another commit.
        comparison:
          commit && compared?.headTarget.oid === commit.oid
            ? { aheadBy: compared.aheadBy, behindBy: compared.behindBy }
            : null,
      });
    }
    // Null for every branch looks like a general failure, not like separate branches
    // without a comparison.
    if (
      base &&
      items.some(({ lastCommit }) => lastCommit) &&
      names.every((_, i) => base["c" + i] === null)
    )
      return null;
    return items;
  });
}
