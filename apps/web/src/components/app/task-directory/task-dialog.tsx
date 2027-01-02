import {
  UNKNOWN_RESULT,
  confirmDiscard,
  useLeaveWarning,
} from "@/components/app/work-history/use-leave-warning";
import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { ProjectSearch, WorkspaceRole } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { ChangeDialog } from "../projects/change-dialog";
import { directoryReader } from "../directory-read";
import { AccessDenied } from "../workspace-access";
import { INVALID_MESSAGES, readTaskFields, TaskInputs } from "../tasks/task-fields";
import type { Option, Task, ProjectOption } from "./query";
import { distinctNames } from "./choices";
import type { Creation, Write } from "./change";

type Issue = { field?: string; message: string };
type Props = {
  task?: Task;
  workspaces: Option[];
  personal: string;
  initialWorkspace: string;
  filter?: ProjectOption | null;
  close: (uncertain: boolean) => void;
  save: (
    write: Write,
    retry: boolean,
  ) => Promise<(Issue & { kind: "unknown" | "refused" }) | undefined>;
};

async function loadOptions(
  workspace: string,
  assign: boolean,
  signal: AbortSignal,
  deny: ((message: string) => void) | null,
) {
  const read = directoryReader(signal, deny);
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
        ...(data as { userId: string; name: string; role: WorkspaceRole }[]).map(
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
  workspaces,
  personal,
  initialWorkspace,
  filter,
  close,
  save,
}: Props) {
  const [dirty, setDirty] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useContext(AccessDenied);
  const [locked, setLocked] = useState<Creation>();
  useLeaveWarning(dirty);
  const [destination, setDestination] = useState<{
    workspace: string;
    project?: string;
    reason?: string;
  }>(() => {
    if (task || filter === undefined) return { workspace: initialWorkspace };
    if (filter?.archived)
      return {
        workspace: "",
        reason: filter.name.replace(/ \(archived\)$/, "") + " is archived. Choose another project.",
      };
    if (!filter?.workspaceId || !workspaces.some((w) => w.id === filter.workspaceId))
      return {
        workspace: "",
        reason:
          "You cannot create tasks in " +
          (filter?.name ?? "this project") +
          ". Choose another project.",
      };
    return { workspace: filter.workspaceId, project: filter.id };
  });
  const { workspace, reason, project } = destination;
  const [options, setOptions] = useState<Option[] | null>();
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<Issue>();
  const [warning, setWarning] = useState(false);
  const warningText = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (warning) warningText.current?.focus();
  }, [warning]);
  const alert = useRef<HTMLParagraphElement>(null);
  const disabled = pending || !!locked;
  const assign = !!task;
  useLayoutEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    loadOptions(workspace, assign, signal, deny)
      .then((items) => {
        if (signal.aborted) return;
        if (
          !assign &&
          filter &&
          !reason &&
          workspace === filter.workspaceId &&
          !items.some((item) => item.id === filter.id)
        ) {
          setDestination({
            workspace: "",
            reason: "You cannot create tasks in " + filter.name + ". Choose another project.",
          });
          return;
        }
        setOptions(items);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOptions(null);
        setIssue({ message: assign ? "Team members unavailable." : "Projects unavailable." });
      });
    return () => controller.abort();
  }, [workspace, assign, retry, deny, reason, filter]);
  useLayoutEffect(() => {
    alert.current?.focus();
  }, [issue]);

  const cannotSubmit = !locked && (!options?.length || (!!reason && !project));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || cannotSubmit) return;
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
      if (write.kind === "create" && error.kind === "unknown") setLocked(write);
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
      dismiss={() => {
        if (
          !dirty ||
          (locked
            ? window.confirm(
                UNKNOWN_RESULT +
                  " Check the task list before you create another task. Discard your task details?",
              )
            : confirmDiscard("Discard your task details?"))
        )
          close(!!locked);
      }}
      submit={submit}
      label={task ? "Save assignment" : locked ? "Try again" : "Create task"}
      pending={pending}
      noValidate
      disabled={cannotSubmit}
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
      {reason && !project && <p role="status">{reason}</p>}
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
                setDestination({ workspace: event.target.value, reason });
              }}
            >
              {!workspace && <option value="">Choose a workspace</option>}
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
            defaultValue={project}
            onChange={(event) => setDestination({ ...destination, project: event.target.value })}
          >
            {((!!reason && !!options?.length) || !workspace) && (
              <option value="">Choose a project</option>
            )}
            {workspace && !options?.length && (
              <option value="">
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
        {!task && workspace && (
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
          onEdit={setDirty}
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
            setLocked(undefined);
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
