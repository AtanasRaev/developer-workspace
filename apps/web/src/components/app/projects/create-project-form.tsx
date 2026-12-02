"use client";

import { ProjectId, ProjectName, ProjectRevision } from "@devws/contracts/project-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";

export function CreateProjectForm({
  pagePath,
  workspaceId,
}: {
  pagePath: string;
  workspaceId: string;
}) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const { issue, setIssue, pending, blocked, refresh, submit } = useResourceMutation(
    ProjectId,
    ProjectRevision,
  );
  const attempt = useRef<{ name: string; creationKey: string } | null>(null);
  const disabled = pending || blocked || navigating;

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    if (!attempt.current) {
      const name = ProjectName.safeParse(new FormData(event.currentTarget).get("name"));
      if (!name.success) {
        setIssue({ kind: "invalid", message: "Enter a valid project name." });
        return;
      }
      attempt.current = { name: name.data, creationKey: crypto.randomUUID() };
    }
    const result = await submit(
      "POST",
      `/api/v1/workspaces/${workspaceId}/projects`,
      attempt.current,
      "This request was already saved. Reload the projects to see the result.",
      (project) => startNavigation(() => router.push(`${pagePath}/${project.id}`)),
    );
    if (result === "invalid" || result === "rejected") attempt.current = null;
  }

  return (
    <form
      method="post"
      action={pagePath}
      onSubmit={createProject}
      aria-busy={pending || navigating}
      className="grid gap-3 rounded-lg border border-border p-4"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        reloadLabel="Reload projects"
        onReload={() => {
          attempt.current = null;
          refresh(pagePath);
        }}
        pending={pending}
      />
      <div className="grid gap-2">
        <Label htmlFor="create-project-name">Project name</Label>
        <Input
          id="create-project-name"
          name="name"
          required
          maxLength={ProjectName.maxLength ?? undefined}
          autoComplete="off"
          disabled={disabled}
          readOnly={issue?.kind === "unknown"}
          aria-invalid={issue?.kind === "invalid" || undefined}
        />
      </div>
      <Button type="submit" className="w-fit" disabled={disabled}>
        {pending || navigating ? "Creating…" : "Create project"}
      </Button>
    </form>
  );
}
