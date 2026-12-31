import type { ProjectItem } from "@devws/contracts";
import { directoryReader } from "../directory-read";
import { ProjectName } from "@devws/contracts/project-values";
import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ChangeDialog } from "./change-dialog";
import { Input } from "@/components/ui/input";
import { AccessDenied } from "../workspace-access";
import { MarkPicker } from "./mark-picker";
import { change } from "./change";
import type { Action } from "./directory";

export type Created = { id: string; name: string; message: string };
type Exit = "cancel" | "reload" | "recent" | Created;

const labels = {
  create: "Create project",
  edit: "Save changes",
  archive: "Archive project",
  restore: "Restore project",
};

export function ProjectDialog({
  action,
  path,
  team,
  close: onClose,
}: {
  action: Action;
  path: string;
  team: boolean;
  close: (mode: Exit) => void;
}) {
  const { kind, project } = action;
  const [current, setCurrent] = useState<ProjectItem>();
  const fields = useProjectFields(current ?? project);
  const form = kind === "create" || kind === "edit";
  const title =
    kind === "create"
      ? "New project"
      : kind === "edit"
        ? "Edit project"
        : (kind === "archive" ? "Archive " : "Restore ") + project.name + "?";
  const modal = useRef<HTMLDialogElement>(null);
  const [submission, setSubmission] = useState<"idle" | "pending" | "sent">("idle");
  const pending = submission === "pending";
  const [issue, setIssue] = useState<{ message: string }>();
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    alert.current?.focus();
  }, [issue]);
  const [attempt, saveKey] = useState<{ key: string; data: FormData }>();
  const deny = useContext(AccessDenied);
  function close(mode: Exit) {
    modal.current?.close();
    onClose(mode);
  }

  function dismiss() {
    close(attempt ? "recent" : submission === "idle" ? "cancel" : "reload");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = attempt?.data ?? new FormData(event.currentTarget);
    const name = ProjectName.safeParse(data.get("name"));
    if (form && !name.success) {
      setIssue({ message: "Enter a project name between 1 and 200 characters." });
      return;
    }
    const mark = { icon: data.get("icon") || null, color: data.get("color") || null };
    const api = path.replace("/app/", "/api/v1/");
    setIssue(undefined);
    setSubmission("pending");
    const key = attempt?.key ?? crypto.randomUUID();
    async function readCurrent() {
      try {
        const response = await directoryReader(
          AbortSignal.timeout(10000),
          deny,
        )(api + "/" + project!.id);
        const { data } = await response.json();
        if (!("clientId" in data)) {
          deny?.("Checking access…");
          return;
        }
        setCurrent(data);
        return data as ProjectItem;
      } catch {
        return;
      }
    }
    if (kind === "edit" && !fields.dirty) {
      const saved = await readCurrent();
      if (saved && saved.revision === (current ?? project).revision) return close("reload");
      setSubmission("sent");
      setIssue({
        message: saved
          ? "The project changed elsewhere. Check the current values."
          : "Could not check the project. Reload the projects.",
      });
      return;
    }
    const result = await change(
      api,
      !project
        ? { name: name.data, creationKey: key }
        : {
            revision: (current ?? project).revision,
            ...(form ? fields.patch : { archive: kind === "archive" }),
          },
      project?.id,
    );
    if (result.kind === "expired" || result.kind === "denied") {
      deny?.("Checking access…");
      return;
    }
    if (result.kind !== "confirmed") {
      if (!project && (result.kind === "unknown" || result.saved)) saveKey({ key, data });
      if (kind === "edit" && result.kind === "refused" && result.conflict) await readCurrent();
      setIssue({ message: result.message });
      setSubmission("sent");
      return;
    }
    if (project) {
      close("reload");
      return;
    }
    let message = "Project created.";
    if (mark.icon || mark.color) {
      const second = await change(api, { revision: result.revision, ...mark }, result.id);
      if (second.kind === "expired" || second.kind === "denied") {
        deny?.("Checking access…");
        return;
      }
      if (second.kind !== "confirmed")
        message =
          second.kind === "unknown"
            ? "Project created. We could not confirm that the icon and color were saved."
            : "Project created. The icon and color were not saved.";
    }
    close({ id: result.id, name: name.data!, message });
  }
  return (
    <ChangeDialog
      modal={modal}
      title={title}
      pending={pending}
      dismiss={dismiss}
      submit={submit}
      label={labels[kind]}
    >
      {project ? (
        <div className="text-muted-foreground">
          {form && !current && (
            <p>
              <bdi>{project.name}</bdi>
            </p>
          )}
          <p className="text-xs">
            <bdi>{project.repository?.name ?? "No repository"}</bdi> · <bdi>{project.id}</bdi>
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground">
          {team ? "Visible to all current team members" : "Private to you"}
        </p>
      )}
      {form ? (
        <ProjectFields fields={fields} compare={!!current} disabled={pending || !!attempt} />
      ) : (
        <p>
          {kind === "archive"
            ? "This project will move to Archived and become read-only. All tasks, time entries and repository history will be preserved. You can restore it later."
            : "This project will return to Active with its full history. Restoring this archived project revokes its active tokens."}
        </p>
      )}
      {issue && (
        <div>
          <p tabIndex={-1} role="alert" className="text-destructive" ref={alert}>
            {issue.message}
          </p>
          <Button variant="outline" onClick={dismiss}>
            Reload projects
          </Button>
        </div>
      )}
    </ChangeDialog>
  );
}

type Details = Pick<ProjectItem, "name" | "color" | "icon">;
export function useProjectFields(saved: Details = { name: "", color: null, icon: null }) {
  const [draft, setDraft] = useState<Partial<Details>>({});
  const value = { ...saved, ...draft };
  const patch = {
    ...(value.name.trim() !== saved.name && { name: value.name.trim() }),
    ...(value.icon !== saved.icon && { icon: value.icon }),
    ...(value.color !== saved.color && { color: value.color }),
  };
  function edit(change: Partial<Details>) {
    const next = { ...draft, ...change };
    for (const key of Object.keys(next) as (keyof Details)[]) {
      if (next[key] === saved[key]) delete next[key];
    }
    setDraft(next);
  }
  return {
    value,
    patch,
    saved,
    edit,
    dirty: Object.keys(patch).length > 0,
    reset: () => setDraft({}),
  };
}

export function ProjectFields({
  fields: { value, edit, saved, patch },
  disabled,
  compare,
}: {
  fields: ReturnType<typeof useProjectFields>;
  disabled: boolean;
  compare: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-4">
      <label className="grid gap-2 font-medium">
        Project name
        <Input
          id="create-project-name"
          name="name"
          autoComplete="off"
          value={value.name}
          onChange={(event) => edit({ name: event.target.value })}
          required
          maxLength={200}
        />
      </label>
      {compare && patch.name !== undefined && (
        <p>
          Saved name: <bdi>{saved.name}</bdi>
        </p>
      )}
      <MarkPicker project={value} saved={compare ? saved : undefined} pick={edit} />
    </fieldset>
  );
}
