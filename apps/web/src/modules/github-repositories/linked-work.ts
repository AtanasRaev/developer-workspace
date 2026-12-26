import "server-only";
import { createHash } from "node:crypto";
import {
  GITHUB_LINKED_WORK_LIMIT as limit,
  GitContext,
  type GitHubLinkedWork,
  type GitHubPullRequestItem,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

export type ListItem =
  { number: number; url: string; draft?: boolean } | { name: string } | { sha: string };

function target(item: ListItem) {
  if ("number" in item && "draft" in item)
    return { kind: "PR" as const, value: String(item.number), key: item.url.toLowerCase() };
  const [kind, value] =
    "number" in item
      ? (["ISSUE", String(item.number)] as const)
      : "name" in item
        ? (["BRANCH", item.name] as const)
        : (["COMMIT", item.sha] as const);
  return { kind, value, key: createHash("sha256").update(value).digest("hex") };
}

export function workPage(items: ListItem[] | undefined, accountId: number) {
  if (!items?.length) return;
  const targets = items.map(target);
  return { targets, kind: targets[0]!.kind, accountId: String(accountId) };
}
export type WorkPage = ReturnType<typeof workPage>;

type Session = Omit<GitHubLinkedWork["sessions"][number], "gitContext"> & {
  state: string | null;
  branch: string | null;
};
export type WorkRow = { tasks: GitHubLinkedWork["tasks"]; sessions: Session[] };

// Correlate with the project and membership in the final readContext statement.
// The sixth visible row determines whether more work exists.
export function linkedWorkSql(page: WorkPage) {
  if (!page) return Prisma.sql`NULL`;
  const values = Prisma.join(
    page.targets.map(
      ({ value, key }, index) => Prisma.sql`(${index}::int, ${value}::text, ${key}::text)`,
    ),
  );
  const owner = Prisma.sql`(w."ownerId" = m."userId" AND m.role = 'OWNER')`;
  const scope = Prisma.sql`l."workspaceId" = p."workspaceId" AND l."projectId" = p.id AND l."removedAt" IS NULL`;
  const repository = Prisma.sql`l."repositoryId" = slot."repositoryId" AND l."accountId" = ${page.accountId}`;
  const attachment = Prisma.sql`${repository} AND l.kind = ${page.kind}::"GitHubAttachmentKind"
    AND l."targetKey" = item.key AND coalesce(l."issueNumber"::text, l."branchName", l."commitSha") = item.value`;
  const pr = page.kind === "PR";
  const taskTable = pr ? Prisma.sql`"TaskPullRequestLink"` : Prisma.sql`"GitHubAttachment"`;
  const sessionTable = pr
    ? Prisma.sql`"CompletedTimerSessionPullRequest"`
    : Prisma.sql`"GitHubAttachment"`;
  const taskRevision = pr ? Prisma.sql`'revision', l.revision,` : Prisma.empty;
  const taskMatch = pr ? Prisma.sql`l.url = item.key` : attachment;
  const sessionMatch = pr
    ? Prisma.sql`${repository} AND l.number = item.value::bigint`
    : attachment;
  return Prisma.sql`(
    SELECT json_agg(json_build_object(
      'tasks', ARRAY(
        SELECT json_build_object('id', t.id, 'title', t.title, 'status', t.status,
          'archived', t."archivedAt" IS NOT NULL, 'linkId', l.id, ${taskRevision}
          'canRemove', ${owner} OR (m.role = 'MEMBER' AND a."userId" IS NOT NULL))
        FROM ${taskTable} l
        JOIN "Task" t ON t.id = l."taskId"
        LEFT JOIN "TeamTaskAssignment" a ON a."workspaceId" = t."workspaceId" AND a."projectId" = t."projectId"
          AND a."taskId" = t.id AND a."userId" = m."userId"
        WHERE ${scope} AND ${taskMatch}
        ORDER BY l.id DESC LIMIT ${limit + 1}
      ),
      'sessions', ARRAY(
        SELECT json_build_object('id', s.id, 'stoppedAt', s."stoppedAt", 'linkId', l.id,
          'state', r."gitCheckoutState", 'branch', r."gitBranch", 'canRemove', true)
        FROM ${sessionTable} l
        JOIN "CompletedTimerSession" s ON s.id = l."sessionId"
        JOIN "ProjectTimerRequest" r ON r."workspaceId" = s."workspaceId" AND r."requestKey" = s."startRequestKey"
        WHERE ${scope} AND ${sessionMatch} AND (${owner} OR r."timerUserId" = m."userId")
        ORDER BY l.id DESC LIMIT ${limit + 1}
      )
    ) ORDER BY item.position)
    FROM (VALUES ${values}) item(position, value, key)
  )`;
}

export function withLinkedWork(
  items: Omit<GitHubPullRequestItem, "linkedWork">[],
  rows: WorkRow[] | null,
): GitHubPullRequestItem[];
export function withLinkedWork<T>(
  items: T[],
  rows: WorkRow[] | null,
): (T & { linkedWork: GitHubLinkedWork })[];
export function withLinkedWork<T>(items: T[], rows: WorkRow[] | null) {
  return items.map((item, index) => {
    const { tasks, sessions } = rows![index]!;
    const linkedWork: GitHubLinkedWork = {
      tasks: tasks.slice(0, limit),
      hasMoreTasks: tasks.length > limit,
      sessions: sessions.slice(0, limit).map(({ state, branch, stoppedAt, ...session }) => ({
        ...session,
        stoppedAt: new Date(stoppedAt).toISOString(),
        gitContext:
          GitContext.safeParse({ state, ...(branch === null ? {} : { branch }) }).data ?? null,
      })),
      hasMoreSessions: sessions.length > limit,
    };
    return { ...item, linkedWork };
  });
}
