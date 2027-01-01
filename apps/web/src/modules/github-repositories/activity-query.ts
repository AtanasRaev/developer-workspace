import "server-only";
import {
  GitHubCommitSha,
  githubCommitUrl,
  githubPullRequestUrl,
  type GitHubActivity,
  type GitHubActivityQuery,
} from "@devws/contracts";
import { z } from "zod";
import { commitSubject } from "./commits";
import { issueTitle } from "./pull-requests";
import type { VerifiedRepository } from "./provider";

const query = `query Activity($owner:String!, $name:String!, $from:GitTimestamp!, $to:GitTimestamp!){
 repository(owner:$owner,name:$name){
  databaseId
  open:pullRequests(first:1,states:[OPEN]){totalCount}
  pulls:pullRequests(first:100,orderBy:{field:UPDATED_AT,direction:DESC}){
   pageInfo{hasNextPage}
   nodes{number title createdAt mergedAt author{__typename ... on User{databaseId}}}
  }
  defaultBranchRef{...Branch}
  refs(first:20,refPrefix:"refs/heads/",orderBy:{field:ALPHABETICAL,direction:ASC}){
   pageInfo{hasNextPage}
   nodes{...Branch}
  }
 }
}
fragment Branch on Ref {
 target{... on Commit{
  history(first:20,since:$from,until:$to){
   pageInfo{hasNextPage}
   nodes{oid message committedDate author{user{__typename databaseId}}}
  }
 }}
}`;
const actor = z
  .object({ __typename: z.string(), databaseId: z.int().positive().nullish() })
  .nullable();
const pageInfo = z.object({ hasNextPage: z.boolean() });
const date = z.iso.datetime();
const commit = z.object({
  oid: GitHubCommitSha,
  message: z.string(),
  committedDate: date,
  author: z.object({ user: actor }).nullable(),
});
const branch = z.object({
  target: z.object({ history: z.object({ pageInfo, nodes: z.array(commit).max(20) }) }).nullable(),
});
const pull = z.object({
  number: z.int().positive(),
  title: z.string(),
  createdAt: date,
  mergedAt: date.nullable(),
  author: actor,
});
const answer = z.object({
  errors: z.array(z.never()).max(0).optional(),
  data: z.object({
    repository: z.object({
      databaseId: z.int().positive(),
      open: z.object({ totalCount: z.int().nonnegative() }),
      pulls: z.object({ pageInfo, nodes: z.array(pull).max(100) }),
      defaultBranchRef: branch.nullable(),
      refs: z.object({ pageInfo, nodes: z.array(branch).max(20) }),
    }),
  }),
});

type Read = Extract<GitHubActivity["projects"][number], { status: "read" }>;
export async function activityQuery(
  source: VerifiedRepository,
  userId: number,
  range: GitHubActivityQuery,
) {
  const [owner, name] = source.name.split("/");
  const from = Date.parse(range.from),
    to = Date.parse(range.to);
  const inside = (time: string) => Date.parse(time) >= from && Date.parse(time) < to;
  const mine = (user: z.infer<typeof actor>) =>
    user?.__typename === "User" && user.databaseId === userId;
  const variables = { owner, name, ...range };
  const activity = await source.details?.("activity", { query, variables }, (value) => {
    const repo = answer.safeParse(value).data?.data.repository;
    if (!repo || repo.databaseId !== source.repositoryId) return null;
    const events: Read["events"] = [];
    const incomplete = new Set<Read["incomplete"][number]>();
    const seen = new Set<string>();
    if (repo.refs.pageInfo.hasNextPage) incomplete.add("branches");
    for (const ref of [repo.defaultBranchRef, ...repo.refs.nodes]) {
      if (!ref) continue;
      if (!ref.target) {
        incomplete.add("history");
        continue;
      }
      const { history } = ref.target;
      if (history.pageInfo.hasNextPage) incomplete.add("history");
      for (const { oid, message, committedDate: time, author } of history.nodes) {
        if (!inside(time) || seen.has(oid)) continue;
        seen.add(oid);
        if (!author?.user?.databaseId) incomplete.add("unlinked");
        if (!mine(author?.user ?? null)) continue;
        events.push({
          type: "commit",
          time,
          shortId: oid.slice(0, 7),
          subject: commitSubject(message),
          url: githubCommitUrl(source.name, oid)!,
        });
      }
    }
    if (repo.pulls.pageInfo.hasNextPage) incomplete.add("pull_requests");
    for (const { author, number, title, createdAt, mergedAt } of repo.pulls.nodes) {
      if (!mine(author)) continue;
      const fields = {
        number,
        title: issueTitle(title, "Untitled pull request"),
        url: githubPullRequestUrl(source.name, number)!,
      };
      if (inside(createdAt)) events.push({ ...fields, type: "opened", time: createdAt });
      if (mergedAt && inside(mergedAt)) events.push({ ...fields, type: "merged", time: mergedAt });
    }
    events.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    return { events, openPullRequests: repo.open.totalCount, incomplete: [...incomplete] };
  });
  return { status: "listed", activity } as const;
}
