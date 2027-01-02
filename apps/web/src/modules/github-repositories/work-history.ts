import "server-only";
import { GITHUB_ATTACHMENT_LIMIT, GitContext, type AllWorkHistory } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

type Summary = AllWorkHistory["items"][number]["github"];
type PageRow = { workspaceId: string; project: { id: string }; id: string; session: boolean };
type Attachment = { repositoryName: string } & (
  | { kind: "ISSUE"; issueNumber: number }
  | { kind: "BRANCH"; branchName: string }
  | { kind: "COMMIT"; commitSha: string }
);
type Saved = {
  position: number;
  gitCheckoutState: string | null;
  gitBranch: string | null;
  repositoryName: string | null;
  number: bigint | null;
  attachments: Attachment[] | null;
};

function summarize(row: Saved): Summary {
  const { gitCheckoutState: state, gitBranch, attachments, number } = row;
  const start =
    gitBranch && GitContext.safeParse({ state, branch: gitBranch }).success ? gitBranch : null;
  const targets = attachments ?? [];
  // Active attachments are unique per repository, kind and target. The start
  // has no repository, so a matching attached branch already counts it.
  const extra = start && !targets.some((a) => a.kind === "BRANCH" && a.branchName === start);
  const count = targets.length + (extra ? 1 : 0);
  if (number !== null)
    return { kind: "PR", repositoryName: row.repositoryName!, number: Number(number), more: count };
  const more = count - 1;
  const issue = targets.find((a) => a.kind === "ISSUE");
  if (issue)
    return { kind: "ISSUE", repositoryName: issue.repositoryName, number: issue.issueNumber, more };
  const branch = targets.find((a) => a.kind === "BRANCH");
  if (branch)
    return { kind: "BRANCH", repositoryName: branch.repositoryName, name: branch.branchName, more };
  if (start) return { kind: "BRANCH", repositoryName: null, name: start, more };
  const commit = targets.find((a) => a.kind === "COMMIT");
  return commit
    ? { kind: "COMMIT", repositoryName: commit.repositoryName, sha: commit.commitSha, more }
    : null;
}

// Use only the authorized page in the search snapshot. Keep the page position
// with each composite key so that equal IDs cannot share a result.
export async function historyGitHub(db: Prisma.TransactionClient, page: PageRow[]) {
  const keys = page.flatMap((row, index) =>
    row.session
      ? [
          Prisma.sql`(${index}::int, ${row.workspaceId}::uuid, ${row.project.id}::uuid, ${row.id}::uuid)`,
        ]
      : [],
  );
  const result: Summary[] = page.map(() => null);
  if (!keys.length) return result;
  const saved = await db.$queryRaw<Saved[]>`
    SELECT p.position, r."gitCheckoutState", r."gitBranch", pr."repositoryName", pr.number,
      (SELECT json_agg(a) FROM (
        SELECT kind, "repositoryName", "issueNumber", "branchName", "commitSha"
        FROM "GitHubAttachment"
        WHERE "workspaceId" = s."workspaceId" AND "projectId" = s."projectId"
          AND "sessionId" = s.id AND "removedAt" IS NULL
        ORDER BY "createdAt" DESC, id DESC LIMIT ${GITHUB_ATTACHMENT_LIMIT}
      ) a) AS attachments
    FROM (VALUES ${Prisma.join(keys)}) AS p(position, workspace, project, session)
    JOIN "CompletedTimerSession" s ON s."workspaceId" = p.workspace
      AND s."projectId" = p.project AND s.id = p.session
    JOIN "ProjectTimerRequest" r ON r."workspaceId" = s."workspaceId"
      AND r."requestKey" = s."startRequestKey"
    LEFT JOIN "CompletedTimerSessionPullRequest" pr ON pr."workspaceId" = s."workspaceId"
      AND pr."projectId" = s."projectId" AND pr."sessionId" = s.id AND pr."removedAt" IS NULL`;
  for (const row of saved) result[row.position] = summarize(row);
  return result;
}
