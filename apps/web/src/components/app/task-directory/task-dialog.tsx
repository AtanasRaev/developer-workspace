import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ProjectSearch } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { ChangeDialog } from "../projects/change-dialog";
import { taskReader } from "./read";
import { AccessDenied } from "../workspace-access";
import { INVALID_MESSAGES, readTaskFields, TaskInputs } from "../tasks/task-fields";
import type { Option, Task } from "./query";
import { distinctNames } from "./choices";
import type { Creation, Write } from "./change";

type Issue = { field?: string; message: string };
type Props = {
  task?: Task;
  locked?: Creation;
  unlock: () => void;
  workspaces: Option[];
  personal: string;
  initialWorkspace: string;
  initialProject?: string;
  close: () => void;
  save: (write: Write, retry: boolean) => Promise<Issue | undefined>;
};

async function loadOptions(
  workspace: string,
  assign: boolean,
  signal: AbortSignal,
  deny: ((message: string) => void) | null,
) {
  const read = taskReader(signal, deny);
  const options: Parameters<typeof distinctNames>[0] = [];
  const base = "/api/v1/workspaces/" + workspace;
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ limit: "50" });
    if (cursor) params.set("cursor", cursor);
    const response = await read(base + (assign ? "/members?" + params : "/projects/search"), {
      ...(!assign && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: "exclude", sort: "name", limit: 50, cursor }),
      }),
    });
    const { data, pagination } = await response.json();
    if (assign) {
      options.push(
        ...(data as { userId: string; name: string; role: string }[]).map(
          ({ userId, name, role }) => ({ id: userId, name, role }),
        ),
      );
      cursor = pagination.nextCursor;
    } else {
      const page: ProjectSearch = data;
      options.push(...page.items.map(({ id, name, createdAt }) => ({ id, name, createdAt })));
      cursor = page.nextCursor ?? undefined;
    }
  } while (cursor);
  return distinctNames(options);
}

const selectClass = "h-9 w-full min-w-0 rounded-lg border bg-background px-2";
export function TaskDialog({
  task,
  locked,
  unlock,
  workspaces,
  personal,
  initialWorkspace,
  initialProject,
  close,
  save,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useContext(AccessDenied);
  const [original] = useState(locked);
  const [workspace, setWorkspace] = useState(locked?.workspaceId ?? initialWorkspace);
  const [options, setOptions] = useState<Option[] | null>();
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<Issue | undefined>(
    locked ? { message: "We could not confirm that the task was created." } : undefined,
  );
  const [warning, setWarning] = useState(false);
  const warningText = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (warning) warningText.current?.focus();
  }, [warning]);
  const alert = useRef<HTMLParagraphElement>(null);
  const disabled = pending || !!locked;
  const assign = !!task;
  useLayoutEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    loadOptions(workspace, assign, signal, deny)
      .then((items) => {
        if (!signal.aborted) setOptions(items);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOptions(null);
        setIssue({ message: assign ? "Team members unavailable." : "Projects unavailable." });
      });
    return () => controller.abort();
  }, [workspace, assign, retry, deny]);
  useLayoutEffect(() => {
    alert.current?.focus();
  }, [issue]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (!locked && !options?.length)) return;
    const form = event.currentTarget;
    const selected = locked ? locked.projectId : (new FormData(form).get("choice") as string);
    let write: Write;
    if (locked) write = locked;
    else if (task) write = { kind: "assign", task, userId: selected || null };
    else {
      const result = readTaskFields(form);
      if ("invalid" in result) {
        setIssue({ field: result.invalid, message: INVALID_MESSAGES[result.invalid] });
        return;
      }
      write = {
        kind: "create",
        workspaceId: workspace,
        projectId: selected,
        body: { ...result.fields, creationKey: crypto.randomUUID() },
      };
    }
    setIssue(undefined);
    setWarning(false);
    setPending(true);
    const error = await save(write, !!locked);
    if (error) {
      setPending(false);
      const field = error.field;
      if (field && Object.hasOwn(INVALID_MESSAGES, field))
        setIssue({ field, message: INVALID_MESSAGES[field as keyof typeof INVALID_MESSAGES] });
      else setIssue({ message: error.message });
    }
  }

  const error = issue && (
    <p id="field-issue" tabIndex={-1} role="alert" ref={alert} className="text-destructive">
      {issue.message}
    </p>
  );
  const team = workspaces.find((item) => item.id === workspace);
  const choices = task ? options?.filter((item) => item.id !== task.assignee?.userId) : options;
  return (
    <ChangeDialog
      modal={modal}
      title={task ? "Assign task" : "New task"}
      dismiss={close}
      submit={submit}
      label={task ? "Save assignment" : locked ? "Try again" : "Create task"}
      pending={pending}
      noValidate
      disabled={!locked && !options?.length}
    >
      {warning && (
        <p
          role="alert"
          tabIndex={-1}
          ref={warningText}
          className="rounded-lg border p-3 font-medium"
        >
          The first task may already exist. Check the list before you create another.
        </p>
      )}
      {task && <p className="font-medium">{task.title}</p>}
      <fieldset disabled={disabled} className="grid min-w-0 gap-3">
        {!task && (
          <label className="grid min-w-0 gap-1 font-medium">
            Workspace
            <select
              className={selectClass}
              value={workspace}
              onChange={(event) => {
                setIssue(undefined);
                setOptions(undefined);
                setWorkspace(event.target.value);
              }}
            >
              {workspaces.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="grid min-w-0 gap-1 font-medium">
          {task ? "Assign to" : "Project"}
          <select
            key={workspace + !!options}
            name="choice"
            className={selectClass}
            disabled={!options?.length}
            defaultValue={task ? undefined : (locked?.projectId ?? initialProject)}
          >
            {locked && !options?.some((item) => item.id === locked.projectId) && (
              <option value={locked.projectId}>
                Original project · {locked.projectId.slice(-8)}
              </option>
            )}
            {!locked && !options?.length && (
              <option>
                {options === undefined
                  ? "Loading…"
                  : options === null
                    ? "Unavailable"
                    : task
                      ? "No members"
                      : "No active projects"}
              </option>
            )}
            {task?.assignee && <option value="">Unassigned</option>}
            {choices?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {!locked && options === null && (
          <Button
            variant="outline"
            onClick={() => {
              setOptions(undefined);
              setIssue(undefined);
              setRetry(retry + 1);
            }}
          >
            Try again
          </Button>
        )}
        {!task && (
          <p className="rounded-lg bg-muted p-3 text-muted-foreground">
            {workspace === personal ? (
              "Private. Only you can see this task."
            ) : (
              <>
                Shared with everyone in the Team <bdi>{team?.name}</bdi>. This task starts
                unassigned.
              </>
            )}
          </p>
        )}
      </fieldset>
      {!task && (
        <TaskInputs
          task={original?.body}
          disabled={disabled}
          invalidField={issue?.field}
          error={error}
        />
      )}
      {!issue?.field && error}
      {locked && !pending && (
        <Button
          variant="outline"
          onClick={() => {
            unlock();
            setIssue(undefined);
            setWarning(true);
          }}
        >
          Start a new task
        </Button>
      )}
    </ChangeDialog>
  );
}
