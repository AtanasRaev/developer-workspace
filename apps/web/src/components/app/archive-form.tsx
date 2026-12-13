"use client";

import { ProjectId, ProjectRevision } from "@devws/contracts/project-values";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "./resource-mutation";

export function ArchiveForm({
  resource,
  pagePath,
  apiPath,
  revision,
  archived,
}: {
  resource: "project" | "task";
  pagePath: string;
  apiPath: string;
  revision: number;
  archived: boolean;
}) {
  const { issue, pending, blocked, refresh, submit } = useResourceMutation(
    ProjectId,
    ProjectRevision,
  );

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(
      "PATCH",
      apiPath,
      { revision, archive: !archived },
      `The ${resource} changed. Reload it before you try again.`,
      () => refresh(pagePath),
    );
  }

  return (
    <form
      method="post"
      action={pagePath}
      onSubmit={save}
      className="grid justify-items-start gap-2"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel={`Reload ${resource}`}
        onReload={() => refresh(pagePath)}
      />
      <Button type="submit" variant="outline" disabled={pending || blocked}>
        {archived ? "Restore" : "Archive"} {resource}
      </Button>
    </form>
  );
}
