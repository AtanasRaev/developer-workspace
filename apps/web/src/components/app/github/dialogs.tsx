import { visible } from "./display";
import { branchWarning } from "./status";
import type { CompletedTimerSessionItem, TaskListItem } from "@devws/contracts";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SidePanel } from "@/components/ui/surfaces";
import { TASK_STATUS_LABELS } from "../tasks/task-labels";
import { Fields, Session } from "./fields";
import { commitBranch, linkable, target, title, type Row, type View, type CI } from "./model";
import { Remove } from "./remove";
import type { Changes } from "./changes";
import { request, message } from "./request";

type Props = {
  row: Row;
  api: string;
  userId: string;
  owner: boolean;
  revision: number;
  repository: string | null;
  changes: Changes;
};
type Choice = TaskListItem | CompletedTimerSessionItem;
type Result = { item: Choice; text: string; retry?: boolean; error?: boolean };
function taskDescription(item: Choice) {
  return "title" in item ? visible(item.title) : item.stoppedAt;
}
function WorkName({ item }: { item: Choice }) {
  return "title" in item ? (
    <>
      <bdi>{visible(item.title)}</bdi> · {TASK_STATUS_LABELS[item.status]}{" "}
      {item.archivedAt && " · Archived"}
    </>
  ) : (
    <Session session={item} />
  );
}
function Picker({
  api,
  owner,
  userId,
  row,
  revision,
  changes,
  removed,
}: Props & { removed: string[] }) {
  const [kind, pick] = useState<"tasks" | "completed-timer-sessions">("tasks");
  const [cursors, page] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const { pending, outcome, send } = changes;
  const cursor = cursors.at(-1);
  const path = api + "/" + kind + (cursor ? "?" + new URLSearchParams({ cursor }) : "");
  const [loaded, show] = useState<{
    path: string;
    items: Choice[];
    next?: string | null;
    error?: string;
  }>();
  const data = loaded?.path === path ? loaded : null;
  const pr = "draft" in row;
  const tasks = kind === "tasks";
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const result = await request<Choice[]>(path, { signal });
        if (signal.aborted) return;
        const items =
          result.rights && !result.rights.canAdd
            ? []
            : result.data.filter(
                (item) => owner || !("title" in item) || item.assignee?.userId === userId,
              );
        show({ path, items, next: result.pagination?.nextCursor });
      } catch (e) {
        if (!signal.aborted)
          show({ path, items: [], error: message(e, "Work is temporarily unavailable.") });
      }
    }
    void load();
    return () => controller.abort();
  }, [path, owner, userId]);
  async function save(item: Choice, retry = false) {
    const task = "title" in item;
    const path =
      api +
      (task ? "/tasks/" : "/completed-timer-sessions/") +
      encodeURIComponent(item.id) +
      (pr ? (task ? "/pull-request-links/from-github" : "/pull-request") : "/github-attachments");
    const result = await send(
      retry && outcome?.retry
        ? outcome.retry
        : {
            path,
            method: "POST",
            body: {
              ...target(row),
              connectionRevision: revision,
              creationKey: crypto.randomUUID(),
            },
            description: visible(title(row) + " · " + (task ? item.title : item.stoppedAt)),
            retryLabel: pr ? "Retry linking pull request" : "Retry linking item",
          },
    );
    if (result)
      setResults((previous) => ({
        ...previous,
        [item.id]: { item, text: result.text, error: result.error, retry: !!result.retry },
      }));
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap gap-2">
        {(["tasks", "completed-timer-sessions"] as const).map((value) => (
          <Button
            key={value}
            aria-pressed={kind === value}
            variant={kind === value ? "default" : "outline"}
            onClick={() => {
              if (value !== kind) {
                show(undefined);
                pick(value);
                page([]);
              }
            }}
          >
            {value === "tasks" ? "Tasks" : "Completed sessions"}
          </Button>
        ))}
      </div>
      {!data ? (
        <p role="status">Loading work…</p>
      ) : data.error ? (
        <p role="alert">{data.error}</p>
      ) : !data.items.length ? (
        <p>No {tasks ? "tasks" : "completed sessions"} available on this page.</p>
      ) : (
        <ul className="divide-y">
          {data.items.map((item) => {
            const linked = (tasks ? row.linkedWork.tasks : row.linkedWork.sessions).some(
              (link) => link.id === item.id && !removed.includes(link.linkId),
            );
            const occupied =
              pr &&
              "pullRequest" in item &&
              item.pullRequest &&
              !removed.includes(item.pullRequest.id);
            return (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span className="min-w-0">
                  <WorkName item={item} />
                </span>
                {linked
                  ? "Already linked"
                  : occupied
                    ? "This session already has a pull request."
                    : results[item.id] && !results[item.id]!.error
                      ? "Already linked"
                      : !results[item.id] && (
                          <Button
                            disabled={!!pending || !!outcome?.retry}
                            variant="outline"
                            aria-description={taskDescription(item)}
                            onClick={() => void save(item)}
                          >
                            Link {tasks ? "task" : "session"}
                          </Button>
                        )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={!cursor || !data}
          onClick={() => {
            show(undefined);
            page(cursors.slice(0, -1));
          }}
        >
          Previous
        </Button>
        Page {cursors.length + 1}
        <Button
          variant="outline"
          disabled={!data?.next}
          onClick={() => {
            if (data?.next) {
              show(undefined);
              page([...cursors, data.next]);
            }
          }}
        >
          Next
        </Button>
      </div>
      {pending?.method === "POST" && <p role="status">Saving link…</p>}
      {Object.values(results).map(({ item, error, text, retry }) => (
        <div key={item.id} className="grid gap-2 rounded-lg border p-3">
          <WorkName item={item} />
          <p
            role={error ? "alert" : "status"}
            tabIndex={-1}
            ref={(node) => {
              if (error) node?.focus();
            }}
          >
            {text}
          </p>
          {retry && (
            <Button disabled={!!pending} onClick={() => void save(item, retry)}>
              Retry linking {pr ? "pull request" : "item"}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export default function Dialogs({
  link,
  close,
  view,
  ci,
  commits,
  ...props
}: Props & {
  link: boolean;
  view: View;
  ci?: CI;
  close: () => void;
  commits: (branch: string) => void;
}) {
  const { row, api } = props;
  const [editing, edit] = useState(link);
  const [removed, remove] = useState<string[]>([]);

  const dialog = useRef<HTMLDialogElement>(null);
  const { tasks, sessions, hasMoreTasks, hasMoreSessions } = row.linkedWork;
  const pr = "draft" in row;
  const canLink = linkable(row, props.repository);
  const Container = editing ? Dialog : SidePanel;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, [editing]);
  function dismiss() {
    // Restore the page before a reload removes the row that opened the dialog.
    dialog.current?.close();
    close();
  }
  return (
    <Container
      {...(!editing ? { side: "right" as const } : {})}
      ref={dialog}
      aria-labelledby="github-detail"
      className="w-[30rem] max-w-[94vw] p-5 text-sm wrap-anywhere"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="github-detail" className="text-lg font-semibold">
            {editing ? "Link DevAxis work" : "GitHub details"}
          </h2>
          <Button variant="outline" onClick={dismiss}>
            Close
          </Button>
        </div>
        {editing ? (
          <strong>
            <bdi>{visible(title(row))}</bdi>
          </strong>
        ) : (
          <Fields row={row} repository={props.repository} view={view} ci={ci} />
        )}
        {"name" in row && (
          <>
            <p>{branchWarning}</p>
            {!editing && commitBranch(row.name) && (
              <Button
                onClick={() => {
                  dismiss();
                  commits(row.name);
                }}
              >
                Open commits
              </Button>
            )}
          </>
        )}
        {pr && (
          <p>
            Only open pull requests can have new links. Each completed session can have one pull
            request.
          </p>
        )}
        <div data-links className="grid gap-3">
          <h3 tabIndex={-1} className="font-semibold">
            Linked work
          </h3>
          {[...tasks, ...sessions]
            .filter((item) => !removed.includes(item.linkId))
            .map((item) => {
              const task = "title" in item;
              const path =
                api +
                (task ? "/tasks/" : "/completed-timer-sessions/") +
                encodeURIComponent(item.id);
              const id = encodeURIComponent(item.linkId);
              const revision =
                "revision" in item && typeof item.revision === "number" ? item.revision : undefined;
              return (
                <div key={item.linkId} className="grid gap-2 rounded-lg border p-3">
                  {task ? (
                    <p>
                      <bdi>{visible(item.title)}</bdi> · {TASK_STATUS_LABELS[item.status]}{" "}
                      {item.archived && " · Archived"}
                    </p>
                  ) : (
                    <Session session={item} />
                  )}
                  {item.canRemove && (!pr || !task || revision !== undefined) && (
                    <Remove
                      path={
                        path +
                        (pr
                          ? task
                            ? "/pull-request-links/" + id
                            : "/pull-request"
                          : "/github-attachments/" + id)
                      }
                      body={
                        pr
                          ? task
                            ? { revision: revision! }
                            : { associationId: item.linkId }
                          : undefined
                      }
                      description={task ? visible(item.title) : item.stoppedAt}
                      changes={props.changes}
                      label="Remove link"
                      confirm={!canLink}
                      onRemoved={() => {
                        remove((ids) => [...ids, item.linkId]);
                      }}
                    />
                  )}
                </div>
              );
            })}
        </div>
        {hasMoreTasks && <p>More tasks are linked.</p>}
        {hasMoreSessions && <p>More sessions are linked.</p>}
        {!tasks.length && !sessions.length && <p>No linked work.</p>}
        {canLink &&
          (editing ? (
            <Picker {...props} removed={removed} />
          ) : (
            <Button onClick={() => edit(true)}>Link DevAxis work</Button>
          ))}
      </div>
    </Container>
  );
}
