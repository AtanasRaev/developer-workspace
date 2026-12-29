import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ProjectSearch, TaskAssignee } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { ChangeDialog } from "../projects/change-dialog";
import { taskReader } from "./read";
import { AccessDenied } from "../workspace-access";
import { INVALID_MESSAGES, readTaskFields, TaskInputs } from "../tasks/task-fields";
import type { Option, Task } from "./query";
import type { Write } from "./change";

type Issue = { field?: string; message: string };
type Props = {
  task?: Task;
  workspaces: Option[];
  personal: string;
  initialWorkspace: string;
  initialProject?: string;
  close: () => void;
  save: (write: Write) => Promise<Issue | undefined>;
};

async function loadOptions(
  workspace: string,
  assign: boolean,
  signal: AbortSignal,
  deny: ((message: string) => void) | null,
) {
  const read = taskReader(signal, deny);
  const options: Option[] = [];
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
      options.push(...(data as TaskAssignee[]).map(({ userId, name }) => ({ id: userId, name })));
      cursor = pagination.nextCursor;
    } else {
      const page: ProjectSearch = data;
      options.push(...page.items.map(({ id, name }) => ({ id, name })));
      cursor = page.nextCursor ?? undefined;
    }
  } while (cursor);
  return options;
}

const selectClass = "h-9 w-full min-w-0 rounded-lg border bg-background px-2";
export function TaskDialog({
  task,
  workspaces,
  personal,
  initialWorkspace,
  initialProject,
  close,
  save,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useContext(AccessDenied);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [options, setOptions] = useState<Option[] | null>();
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<Issue>();
  const alert = useRef<HTMLParagraphElement>(null);
  const key = useRef<string>(null);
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
    if (pending || !options?.length) return;
    const form = event.currentTarget;
    const selected = new FormData(form).get("choice") as string;
    let write: Write;
    if (task) write = { kind: "assign", task, userId: selected || null };
    else {
      const result = readTaskFields(form);
      if ("invalid" in result) {
        setIssue({ field: result.invalid, message: INVALID_MESSAGES[result.invalid] });
        return;
      }
      key.current ??= crypto.randomUUID();
      write = {
        kind: "create",
        workspaceId: workspace,
        projectId: selected,
        body: { ...result.fields, creationKey: key.current },
      };
    }
    setIssue(undefined);
    setPending(true);
    const error = await save(write);
    if (error) {
      setPending(false);
      setIssue(error);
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
      label={task ? "Save assignment" : "Create task"}
      pending={pending}
      noValidate
      disabled={!options?.length}
    >
      {task && <p className="font-medium">{task.title}</p>}
      <fieldset disabled={pending} className="grid min-w-0 gap-3">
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
            defaultValue={task ? undefined : initialProject}
          >
            {!options?.length && (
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
        {options === null && (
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
      {!task && <TaskInputs disabled={pending} invalidField={issue?.field} error={error} />}
      {!issue?.field && error}
    </ChangeDialog>
  );
}
