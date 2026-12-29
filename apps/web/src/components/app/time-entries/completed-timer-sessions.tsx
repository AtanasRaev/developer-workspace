import { visibleBranch } from "../github/display";
import type { CompletedTimerSessionItem } from "@devws/contracts";
import Link from "next/link";
import { Saved } from "@/components/app/github/saved";
import type { attachmentPage } from "@/modules/github-repositories/attachments";
import { buttonVariants } from "@/components/ui/button";
import { toLocalTime } from "./local-time";
import { Remove } from "../github/remove";

export function CompletedTimerSessions({
  items,
  timeZone,
  apiBase,
  pagePath,
  cursors,
  archived,
  attachments,
  rights,
}: {
  items: CompletedTimerSessionItem[];
  timeZone: string;
  apiBase: string;
  pagePath: string;
  cursors: { entries?: string; sessions?: string; next: string | null };
  archived: boolean;
  attachments: Map<string, Awaited<ReturnType<typeof attachmentPage>>>;
  rights?: { canRemove: boolean; canAdd: boolean };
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
          {items.map((item) => {
            const { id, stoppedAt } = item;
            const projectPath = pagePath.slice(0, pagePath.lastIndexOf("/"));
            const local = toLocalTime(stoppedAt, timeZone);
            return (
              <li data-links key={id} className="grid min-w-0 gap-2 rounded-lg border p-3 text-sm">
                <p data-heading tabIndex={-1}>
                  <Link
                    href={projectPath + "/sessions/" + id}
                    className="underline underline-offset-4"
                  >
                    Stopped{" "}
                    <time dateTime={stoppedAt}>
                      {local.value} UTC{local.offset}
                    </time>
                  </Link>
                </p>
                <SessionLinks
                  item={item}
                  timeZone={timeZone}
                  apiBase={apiBase}
                  projectPath={projectPath}
                  archived={archived}
                  attachments={attachments.get(id)!}
                  rights={rights}
                />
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

export function SessionLinks({
  documentLink,
  item,
  timeZone,
  apiBase,
  projectPath,
  archived,
  attachments,
  rights,
}: {
  documentLink?: boolean;
  item: CompletedTimerSessionItem;
  timeZone: string;
  apiBase: string;
  projectPath: string;
  archived: boolean;
  attachments: Awaited<ReturnType<typeof attachmentPage>>;
  rights?: { canRemove: boolean };
}) {
  const { id, stoppedAt, gitContext, pullRequest } = item;
  const path = `${apiBase}/completed-timer-sessions/${id}/pull-request`;
  const name = pullRequest ? `${pullRequest.repositoryName} #${pullRequest.number}` : "";
  const mergedAt = pullRequest?.mergedAt ?? undefined;
  const mergeTime = mergedAt ? toLocalTime(mergedAt, timeZone) : null;
  return (
    <>
      {" "}
      {gitContext && (
        <p className="wrap-anywhere">
          {gitContext.state === "detached" ? (
            "Detached HEAD"
          ) : (
            <>
              Branch <bdi>{visibleBranch(gitContext.branch)}</bdi>
              {gitContext.state === "unborn" ? " (unborn)" : ""}
            </>
          )}
        </p>
      )}
      {pullRequest ? (
        <>
          {pullRequest.canOpen ? (
            <a
              target="_blank"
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
          {!archived && (rights?.canRemove ?? true) && (
            <Remove
              path={path}
              body={{ associationId: pullRequest.id }}
              label="Remove pull request"
              description={name + " · " + stoppedAt}
              confirm
            />
          )}
        </>
      ) : (
        <p className="text-muted-foreground">No pull request linked.</p>
      )}
      <Saved
        documentLink={documentLink}
        stoppedAt={stoppedAt}
        list={attachments}
        path={apiBase + "/completed-timer-sessions/" + id}
        github={projectPath + "/github"}
        active={!archived}
      />
    </>
  );
}
