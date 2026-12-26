"use client";

import type { CreateTeamWorkspaceInput } from "@devws/contracts";
import { TeamWorkspaceName, WorkspaceId } from "@devws/contracts/workspace-values";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

export function TeamWorkspacesHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // The browser can look for the fragment before the overview finishes streaming.
    if (window.location.hash === "#team-workspaces") {
      heading.current?.focus();
      heading.current?.scrollIntoView();
    }
  }, []);
  return (
    <h2 ref={heading} id="team-workspaces" tabIndex={-1} className="font-semibold">
      Team workspaces
    </h2>
  );
}

export function CreateTeamWorkspaceForm() {
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    if (typeof data !== "object" || data === null || !("id" in data)) {
      throw new Error("Missing workspace ID.");
    }
    return WorkspaceId.parse(data.id);
  });
  const attempt = useRef<CreateTeamWorkspaceInput | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [created, setCreated] = useState(false);

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked) return;
    const form = event.currentTarget;
    setCreated(false);

    if (!attempt.current) {
      const name = TeamWorkspaceName.safeParse(new FormData(form).get("name"));
      if (!name.success) {
        setIssue({ kind: "invalid", message: "Enter a valid team workspace name." });
        return;
      }
      attempt.current = { name: name.data, creationKey: crypto.randomUUID() };
    }
    const result = await submit(
      "POST",
      "/api/v1/workspaces",
      attempt.current,
      "This request was already saved. Reload the workspaces to see the result.",
      () => {
        attempt.current = null;
        form.reset();
        setCreated(true);
        refresh("/app");
      },
    );
    if (result === "invalid" || result === "rejected") attempt.current = null;
  }

  return (
    <form
      ref={formRef}
      method="post"
      action="/app"
      onSubmit={createWorkspace}
      aria-busy={pending}
      className="grid gap-3 rounded-lg border border-border p-4"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        reloadLabel="Reload workspaces"
        onReload={() => {
          attempt.current = null;
          formRef.current?.reset();
          refresh("/app");
        }}
        pending={pending}
      />
      <div className="grid gap-2">
        <Label htmlFor="team-workspace-name">Team workspace name</Label>
        <Input
          id="team-workspace-name"
          name="name"
          required
          maxLength={TeamWorkspaceName.maxLength ?? undefined}
          autoComplete="off"
          disabled={pending || blocked}
          readOnly={issue?.kind === "unknown"}
          aria-invalid={issue?.kind === "invalid" || undefined}
        />
      </div>
      <Button type="submit" className="w-fit" disabled={pending || blocked}>
        {pending
          ? "Saving…"
          : issue?.kind === "unknown"
            ? "Retry creation"
            : "Create team workspace"}
      </Button>
      <p role="status" className="text-sm">
        {created ? "Team workspace created." : ""}
      </p>
    </form>
  );
}
