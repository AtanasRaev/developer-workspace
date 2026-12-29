import { ProjectName } from "@devws/contracts/project-values";
import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogWorking } from "@/components/ui/dialog";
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
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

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
    const result = await change(
      api,
      !project
        ? { name: name.data, creationKey: key }
        : {
            revision: project.revision,
            ...(form ? { name: name.data, ...mark } : { archive: kind === "archive" }),
          },
      project?.id,
    );
    if (result.kind === "expired" || result.kind === "denied") {
      deny?.("Checking access…");
      return;
    }
    if (result.kind !== "confirmed") {
      if (!project && (result.kind === "unknown" || result.saved)) saveKey({ key, data });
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
    <Dialog
      ref={modal}
      aria-labelledby="change-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) dismiss();
      }}
    >
      <form className="grid gap-4 text-sm wrap-anywhere" method="post" onSubmit={submit}>
        <h2 className="text-lg font-semibold" id="change-title">
          {title}
        </h2>
        {project ? (
          <div className="text-muted-foreground">
            {form && (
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
          <fieldset disabled={pending || !!attempt} className="grid min-w-0 gap-4">
            <label className="grid gap-2 font-medium">
              Project name
              <Input
                id="create-project-name"
                name="name"
                autoComplete="off"
                defaultValue={project?.name}
                required
                maxLength={200}
              />
            </label>
            <MarkPicker project={project} />
          </fieldset>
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
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={dismiss}>
            Cancel
          </Button>
          {pending ? <DialogWorking /> : <Button type="submit">{labels[kind]}</Button>}
        </div>
      </form>
    </Dialog>
  );
}
