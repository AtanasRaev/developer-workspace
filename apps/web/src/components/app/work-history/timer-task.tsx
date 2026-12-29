import { Input } from "@/components/ui/input";
import {
  WORK_DESCRIPTION_LIMIT,
  WORK_DESCRIPTION_LINE,
} from "@devws/contracts/work-description-values";
import { type Ref, useImperativeHandle, useContext, useMemo, useRef, useState } from "react";
import type { TaskSearch, TimerSnapshot, SearchTasksInput } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { DirectorySearch } from "../directory-search";
import { directoryReader } from "../directory-read";
import { useDirectory } from "../use-directory";
import { AccessDenied } from "../workspace-access";

type Task = NonNullable<TimerSnapshot["task"]>;
type Props = {
  workspaceId: string;
  projectId: string;
  task: Task | null;
  choose: (task: Task | null) => void;
  checkAccess: (signal: AbortSignal) => Promise<void>;
};

function Search({ workspaceId, projectId, choose, checkAccess }: Props) {
  const deny = useContext(AccessDenied);
  const [text, setText] = useState("");
  const request = useMemo(
    () => ({
      first: { items: [] as Task[], nextCursor: null as string | null, total: 0 },
      search: { text },
      initialState: "loading" as const,
    }),
    [text],
  );
  const { page, state, more, retry } = useDirectory(request, async (signal, previous) => {
    const read = directoryReader(signal, deny);
    const input: SearchTasksInput = {
      workspaceId,
      projectId,
      archived: "exclude",
      text: text.trim() || undefined,
      sort: "updated",
      limit: 20,
      cursor: previous?.nextCursor ?? undefined,
    };
    await checkAccess(signal);
    const response = await read("/api/v1/tasks/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const { data }: { data: TaskSearch } = await response.json();
    const counts = data.countsByStatus;
    return {
      items: data.items.filter(
        (item) =>
          item.workspace.id === workspaceId &&
          item.project.id === projectId &&
          !item.project.archived &&
          !item.archivedAt,
      ),
      nextCursor: data.nextCursor,
      total: counts ? counts.TODO + counts.IN_PROGRESS + counts.DONE : previous!.total,
    };
  });
  const list = useRef<HTMLDivElement>(null);
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0">
        <DirectorySearch label="Search timer tasks" ready text={text} search={setText} />
      </div>
      <div tabIndex={-1} ref={list} className="grid max-h-56 min-w-0 gap-1 overflow-y-auto">
        {page.items.map(({ id, title }) => (
          <Button
            variant="outline"
            className="justify-start text-left"
            key={id}
            onClick={() => choose({ id, title })}
          >
            {title}
          </Button>
        ))}
        {state === "invalid" && <p role="status">Enter 2 to 100 characters to search.</p>}
        {state === "error" ? (
          <Button
            variant="outline"
            onClick={() => {
              list.current?.focus();
              retry();
            }}
          >
            Retry task search
          </Button>
        ) : state === "loading" || state === "more" ? (
          <p role="status">Loading tasks…</p>
        ) : page.nextCursor ? (
          <Button
            variant="outline"
            onClick={() => {
              list.current?.focus();
              more();
            }}
          >
            More tasks
          </Button>
        ) : !page.items.length && state !== "invalid" ? (
          <p role="status">No tasks found.</p>
        ) : null}
      </div>
    </div>
  );
}

export function TimerTask(props: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  function choose(task: Task | null) {
    button.current?.focus();
    setOpen(false);
    props.choose(task);
  }
  return (
    <div className="grid min-w-0 gap-1">
      <span>Task · Optional</span>
      <div className="flex min-w-0 flex-wrap gap-1">
        <Button
          ref={button}
          variant="outline"
          aria-expanded={open}
          disabled={!props.projectId}
          onClick={() => setOpen(!open)}
        >
          {props.task?.title ?? "Select task"}
          <Icon name="down" />
        </Button>
        {props.task && (
          <Button variant="outline" onClick={() => choose(null)}>
            Remove task
          </Button>
        )}
      </div>
      {open && <Search {...props} choose={choose} />}
    </div>
  );
}

export type DescriptionField = { focus: () => void; validate: () => boolean };

function descriptionError(value: string) {
  const count = [...value.trim()].length;
  if (count > WORK_DESCRIPTION_LIMIT)
    return `Use up to ${WORK_DESCRIPTION_LIMIT} characters. Your description has ${count}.`;
  if (!WORK_DESCRIPTION_LINE.test(value))
    return "Use one line without tabs or other control characters.";
}

export function WorkDescription({
  ref,
  value,
  change,
  hint,
  readOnly,
}: {
  ref: Ref<DescriptionField>;
  value: string;
  change: (value: string) => void;
  hint?: string;
  readOnly?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();
  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus(),
      validate() {
        const message = descriptionError(value);
        setError(message);
        if (message) inputRef.current?.focus();
        return !message;
      },
    }),
    [value],
  );
  return (
    <label className="grid min-w-0 flex-1 basis-56 gap-1">
      Description · Optional
      <Input
        aria-label="Description · Optional"
        ref={inputRef}
        readOnly={readOnly}
        autoComplete="off"
        placeholder="What did you work on?"
        value={value}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? "timer-description-error timer-description" : "timer-description"}
        onChange={(event) => {
          if (error) setError(descriptionError(event.target.value));
          change(event.target.value);
        }}
      />
      {error && (
        <span id="timer-description-error" role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
      <span id="timer-description" className="text-xs text-muted-foreground">
        One line, up to {WORK_DESCRIPTION_LIMIT} characters. {hint && <span>{hint}</span>}
      </span>
    </label>
  );
}
