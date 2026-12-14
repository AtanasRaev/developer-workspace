import type { CompletedTimerSessionItem } from "@devws/contracts";
import Link from "next/link";
import { ConnectedPullRequestPicker } from "@/components/app/projects/connected-pull-request-picker";
import { buttonVariants } from "@/components/ui/button";
import { toLocalTime } from "./local-time";
import { RemoveSessionPullRequest } from "./remove-session-pull-request";

export function CompletedTimerSessions({
  items,
  timeZone,
  apiBase,
  pagePath,
  cursors,
  archived,
  connectionRevision,
}: {
  items: CompletedTimerSessionItem[];
  timeZone: string;
  apiBase: string;
  pagePath: string;
  cursors: { entries?: string; sessions?: string; next: string | null };
  archived: boolean;
  connectionRevision: number | null;
}) {
  function href(sessionCursor?: string) {
    const params = new URLSearchParams();
    if (cursors.entries) params.set("cursor", cursors.entries);
    if (sessionCursor) params.set("sessionCursor", sessionCursor);
    const query = params.toString();
    return `${pagePath}${query ? `?${query}` : ""}#completed-timer-sessions`;
  }

  return (
    <section aria-labelledby="completed-timer-sessions" className="grid min-w-0 gap-3">
      <h2 id="completed-timer-sessions" className="font-semibold">
        Completed timer sessions
      </h2>
      <p className="text-sm text-muted-foreground">
        Sessions appear here when a timer stops and saves work.
      </p>
      {items.length > 0 ? (
        <ul aria-label="Completed timer sessions" className="grid min-w-0 gap-3">
          {items.map(({ id, stoppedAt, gitContext, pullRequest }) => {
            const local = toLocalTime(stoppedAt, timeZone);
            const path = `${apiBase}/completed-timer-sessions/${id}/pull-request`;
            const name = pullRequest ? `${pullRequest.repositoryName} #${pullRequest.number}` : "";
            const mergedAt = pullRequest?.mergedAt ?? undefined;
            const mergeTime = mergedAt ? toLocalTime(mergedAt, timeZone) : null;
            return (
              <li key={id} className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
                <p>
                  Stopped{" "}
                  <time dateTime={stoppedAt}>
                    {local.value} UTC{local.offset}
                  </time>
                </p>
                {gitContext && (
                  <p className="wrap-anywhere">
                    {gitContext.state === "detached" ? (
                      "Detached HEAD"
                    ) : (
                      <>
                        Branch <bdi>{gitContext.branch}</bdi>
                        {gitContext.state === "unborn" ? " (unborn)" : ""}
                      </>
                    )}
                  </p>
                )}
                {pullRequest ? (
                  <>
                    {pullRequest.canOpen ? (
                      <a
                        href={`${path}/${pullRequest.id}`}
                        rel="noreferrer"
                        referrerPolicy="no-referrer"
                        className="w-fit max-w-full wrap-anywhere underline underline-offset-4"
                      >
                        Open saved pull request ({name})
                      </a>
                    ) : (
                      <p className="wrap-anywhere">{name} · Saved link destination unavailable</p>
                    )}
                    {pullRequest.mergeStatus === "pending" && <p>Merge marker pending</p>}
                    {pullRequest.mergeStatus === "delayed" && <p>Merge marker delayed</p>}
                    {mergeTime && (
                      <p>
                        Merged{" "}
                        <time dateTime={mergedAt}>
                          {mergeTime.value} UTC{mergeTime.offset}
                        </time>
                      </p>
                    )}
                    {!archived && (
                      <RemoveSessionPullRequest path={path} associationId={pullRequest.id} />
                    )}
                  </>
                ) : connectionRevision !== null ? (
                  <ConnectedPullRequestPicker
                    repositoryPath={`${apiBase}/github-repository`}
                    savePath={path}
                    revision={connectionRevision}
                    target="session"
                  />
                ) : (
                  <p className="text-muted-foreground">No pull request linked.</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No completed timer sessions on this page.</p>
      )}
      {(cursors.sessions || cursors.next) && (
        <nav aria-label="Completed timer session pages" className="flex flex-wrap gap-2">
          {cursors.sessions && (
            <Link href={href()} className={buttonVariants({ variant: "outline" })}>
              First session page
            </Link>
          )}
          {cursors.next && (
            <Link href={href(cursors.next)} className={buttonVariants({ variant: "outline" })}>
              Next session page
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
