import { useId } from "react";
import { visible } from "./display";
import type { ReactNode } from "react";
import type { GitHubLinkedWork, GitHubPullRequestItem } from "@devws/contracts";
import { Avatar, Badge } from "@/components/ui/surfaces";
import { linkable, title, updated, type Row, type View, type CI } from "./model";

export const columns = {
  "pull-requests": [
    "Pull request",
    "Author",
    "Reviewers",
    "Review status",
    "CI",
    "DevAxis work",
    "Updated",
  ],
  commits: ["Commit message", "Hash", "Author", "CI", "DevAxis work", "Time"],
  branches: ["Branch", "Last commit", "Behind / Ahead", "DevAxis work", "Updated"],
  issues: ["Issue", "Author", "Assignees", "Labels", "DevAxis work", "Updated"],
};
const paths = {
  "pull-requests":
    "M6 8a3 3 0 1 1 0-6 3 3 0 1 1 0 6v8a3 3 0 1 0 0 6 3 3 0 1 0 0-6M18 16V9q0-4-4-4h-2m3-3-3 3 3 3M18 16a3 3 0 1 1 0 6 3 3 0 1 1 0-6",
  commits: "M2 12h5a5 5 0 1 0 10 0 5 5 0 1 0-10 0m10 0h5",
  branches: "M6 2v14a3 3 0 1 0 0 6 3 3 0 1 0 0-6q12 0 12-8a3 3 0 1 1 0-6 3 3 0 1 1 0 6",
  issues: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
};
export function Glyph({ view }: { view: View }) {
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 24 24"
    >
      <path d={paths[view]} />
    </svg>
  );
}
const unknown = "Not available";
export function Timestamp({ date }: { date?: string | null }) {
  return date ? (
    <time dateTime={date} title={new Date(date).toUTCString()}>
      {date.slice(0, 10)}{" "}
      <span className="block text-xs text-muted-foreground">{date.slice(11, 16)} UTC</span>
    </time>
  ) : (
    unknown
  );
}
export function Session({
  session,
}: {
  session: Pick<GitHubLinkedWork["sessions"][number], "gitContext" | "stoppedAt">;
}) {
  const git = session.gitContext;
  return (
    <>
      Stopped <Timestamp date={session.stoppedAt} />
      Branch{" "}
      <bdi>
        {!git
          ? unknown
          : git.state === "detached"
            ? "Detached HEAD"
            : visible(git.branch) + (git.state === "unborn" ? " (unborn)" : "")}
      </bdi>
    </>
  );
}
type Person = { type: string; login: string; requested?: boolean; result?: string | null };
function People({
  items,
  total = items.length,
  detail,
}: {
  items: Person[];
  total?: number;
  detail: boolean;
}) {
  const shown = items.slice(0, detail ? 10 : 2);
  return total ? (
    <div className="grid gap-1">
      {shown.map((person, i) => (
        <div className="flex flex-wrap items-center gap-1" key={i}>
          <span className="[&>span]:size-6 [&>span]:text-xs">
            <Avatar name={visible(person.login)} />
          </span>
          <bdi>{visible(person.login)}</bdi>
          {person.type !== "user" && <span>({person.type})</span>}
          {detail && "requested" in person && (
            <span>
              {person.requested ? "Requested · " : ""}
              {person.result?.toLowerCase().replaceAll("_", " ") ?? unknown}
            </span>
          )}
        </div>
      ))}
      {total > shown.length && <span>+{total - shown.length}</span>}
    </div>
  ) : (
    "None"
  );
}
function Labels({ row }: { row: Pick<GitHubPullRequestItem, "labels" | "labelCount"> }) {
  return row.labelCount !== 0 ? (
    <div className="flex flex-wrap gap-1">
      {row.labelCount == null && unknown}
      {row.labels.map((label, i) => (
        <Badge key={i}>
          <bdi>{visible(label.name)}</bdi>
        </Badge>
      ))}
      {row.labelCount > row.labels.length && "+" + (row.labelCount - row.labels.length)}
    </div>
  ) : (
    "None"
  );
}
const states = {
  success: "Passed",
  pending: "Pending",
  failure: "Failed",
  error: "Error",
  none: "No checks",
};
const colors = {
  success: "text-success",
  pending: "text-warning",
  failure: "text-destructive",
  error: "text-destructive",
  none: "text-muted-foreground",
};
function Checks({ ci, detail }: { ci?: CI; detail: boolean }) {
  return ci === undefined ? (
    "Loading…"
  ) : !ci ? (
    "CI unknown"
  ) : (
    <>
      <span className={colors[ci.state]}>{states[ci.state]}</span>
      {detail && (
        <p>
          {ci.counts
            ? `${ci.counts.passed} passed · ${ci.counts.failed} failed · ${ci.counts.pending} pending · ${ci.counts.skippedOrNeutral} skipped or neutral`
            : "Counts not available"}
        </p>
      )}
    </>
  );
}
function Review({ row, detail }: { row: GitHubPullRequestItem; detail: boolean }) {
  const review = row.review;
  return (
    <>
      {review?.decision
        ? {
            APPROVED: "Approved",
            CHANGES_REQUESTED: "Changes requested",
            REVIEW_REQUIRED: "Review required",
          }[review.decision]
        : unknown}
      {detail && review && (
        <p>
          {review.approvals} {review.approvals === 1 ? "approval" : "approvals"} ·{" "}
          {review.changesRequested}{" "}
          {review.changesRequested === 1 ? "change request" : "change requests"} ·{" "}
          {review.totalCount} {review.totalCount === 1 ? "review" : "reviews"}
        </p>
      )}
    </>
  );
}
export function Fields({
  row,
  ci,
  view,
  open,
  repository,
  busy,
}: {
  row: Row;
  ci?: CI;
  view: View;
  repository: string | null;
  busy?: boolean;
  open?: (link: boolean, trigger: HTMLElement) => void;
}) {
  const detail = !open;
  const heading = useId();
  const { tasks, sessions, hasMoreTasks, hasMoreSessions } = row.linkedWork;
  const main = (
    <div className="grid min-w-0 gap-1">
      <div className="flex items-start gap-2 font-semibold">
        <span className="mt-0.5 text-accent-foreground">
          <Glyph view={view} />
        </span>
        {open ? (
          <button
            className="min-w-0 text-left hover:underline"
            aria-disabled={busy}
            onClick={(event) => open(false, event.currentTarget)}
          >
            <bdi id={heading}>{visible(title(row))}</bdi>
          </button>
        ) : (
          <bdi>{visible(title(row))}</bdi>
        )}
      </div>
      {"number" in row && (
        <div className="flex flex-wrap gap-2 text-xs">
          <span className={row.state === "open" ? "text-success" : "text-accent-foreground"}>
            {row.state === "open" ? "Open" : row.state === "merged" ? "Merged" : "Closed"}
          </span>
          {"draft" in row && (
            <>
              {row.draft && <span>Draft</span>}
              <code>
                <bdi>{visible(row.headBranch ?? unknown)}</bdi> →{" "}
                <bdi>{visible(row.baseBranch ?? unknown)}</bdi>
              </code>
              {row.isFork === null ? "Fork unknown" : row.isFork ? "Fork" : null}
            </>
          )}
        </div>
      )}
      {"name" in row && (
        <span>
          {row.isDefault === null
            ? "Default status unknown"
            : row.isDefault
              ? "Default branch"
              : ""}
        </span>
      )}
      {"url" in row && (
        <a
          href={row.url}
          target="_blank"
          rel="noreferrer"
          referrerPolicy="no-referrer"
          aria-label={
            "sha" in row
              ? "Open commit on GitHub: " + row.sha.slice(0, 7)
              : "Open on GitHub: " + visible(title(row))
          }
          className="w-fit text-xs text-accent-foreground hover:underline"
        >
          {"sha" in row ? "Open commit on GitHub" : "Open on GitHub"}{" "}
          <span aria-hidden="true">↗</span>
        </a>
      )}
    </div>
  );
  const work =
    open && !linkable(row, repository) && !tasks.length && !sessions.length ? (
      <span>
        {"draft" in row && row.state !== "open"
          ? "Only open pull requests can have new links."
          : "Linking unavailable"}
      </span>
    ) : open ? (
      <button
        className="grid gap-1 text-left text-accent-foreground hover:underline"
        aria-describedby={heading}
        aria-disabled={busy}
        onClick={(event) => open(true, event.currentTarget)}
      >
        {tasks.slice(0, 1).map((t) => (
          <bdi key={t.id}>{visible(t.title)}</bdi>
        ))}
        {(tasks.length > 1 || hasMoreTasks) && <span>More tasks</span>}
        {sessions.length > 0 && (
          <span>
            {sessions.length}
            {hasMoreSessions ? "+" : ""}{" "}
            {sessions.length === 1 && !hasMoreSessions ? "session" : "sessions"}
          </span>
        )}
        <span className="font-medium">
          {tasks.length || sessions.length ? "Manage links" : "Link work"}
        </span>
      </button>
    ) : null;
  const date = (
    <>
      {view === "commits" && <span className="sr-only">Committed </span>}
      <Timestamp date={updated(row)} />
    </>
  );
  const author =
    "author" in row && row.author ? <People items={[row.author]} detail={detail} /> : unknown;
  const checks = <Checks ci={ci} detail={detail} />;
  const fields: ReactNode[] =
    "draft" in row
      ? [
          main,
          author,
          !row.review && !row.reviewerCount ? (
            unknown
          ) : (
            <People
              key="reviewers"
              items={row.reviewers}
              total={row.reviewerCount}
              detail={detail}
            />
          ),
          <Review key="decision" row={row} detail={detail} />,
          checks,
          work,
          date,
        ]
      : "sha" in row
        ? [
            main,
            <code key="sha">{detail ? row.sha : row.sha.slice(0, 7)}</code>,
            author,
            checks,
            work,
            date,
          ]
        : "name" in row
          ? [
              main,
              row.lastCommit ? (
                <div key="commit">
                  <bdi>{visible(row.lastCommit.subject || "No commit subject")}</bdi>{" "}
                  <code>{row.lastCommit.sha.slice(0, 7)}</code> · {checks}
                </div>
              ) : (
                unknown
              ),
              row.comparison ? (
                <span key="counts" className="font-mono">
                  <span className="text-warning">{row.comparison.behindBy}</span> /{" "}
                  <span className="text-info">{row.comparison.aheadBy}</span>
                </span>
              ) : (
                unknown
              ),
              work,
              date,
            ]
          : [
              main,
              author,
              <People
                key="assignees"
                items={row.assignees}
                total={row.assigneeCount}
                detail={detail}
              />,
              <Labels key="labels" row={row} />,
              work,
              date,
            ];
  return (
    <>
      {fields.map(
        (field, i) =>
          field && (
            <div key={i}>
              <p
                className={
                  detail
                    ? "mb-1 text-xs text-muted-foreground"
                    : "mb-1 text-xs text-muted-foreground @min-[52rem]:sr-only"
                }
              >
                {columns[view][i]}
              </p>
              {field}
            </div>
          ),
      )}
      {detail && "createdAt" in row && (
        <p>
          Created <Timestamp date={row.createdAt} />
        </p>
      )}
      {detail && "draft" in row && (
        <>
          <p>Labels</p>
          <Labels row={row} />
          <p>Head commit {row.headSha ?? unknown}</p>
          {row.state === "merged" && (
            <p>
              Merged <Timestamp date={row.mergedAt} />
            </p>
          )}
          {row.state !== "open" && (
            <p>
              Closed <Timestamp date={row.closedAt} />
            </p>
          )}
        </>
      )}
      {detail && "name" in row && (
        <>
          <p>Comparison with the default branch</p>
          {row.lastCommit && (
            <>
              <p>
                Author <bdi>{visible(row.lastCommit.author?.login ?? unknown)}</bdi>
              </p>
              <a
                href={row.lastCommit.url}
                target="_blank"
                rel="noreferrer"
                referrerPolicy="no-referrer"
                className="underline"
              >
                Open last commit on GitHub ↗
              </a>
            </>
          )}
        </>
      )}
    </>
  );
}
