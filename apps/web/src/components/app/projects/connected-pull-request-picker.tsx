"use client";

import type { CreateConnectedPullRequestLinkInput } from "@devws/contracts";
import { ManualLinkId, ManualLinkRevision } from "@devws/contracts/manual-link-values";
import { useRef, useState } from "react";
import { GitHubPullRequests } from "@/components/app/projects/github-pull-requests";
import { MutationFeedback, useResourceMutation } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

export function ConnectedPullRequestPicker({
  repositoryPath,
  savePath,
  revision,
  savedUrls = [],
  target,
}: {
  repositoryPath: string;
  savePath: string;
  revision: number;
  savedUrls?: string[];
  target: "task" | "session";
}) {
  const saving = useRef(false);
  const [attempt, setAttempt] = useState<CreateConnectedPullRequestLinkInput | null>(null);
  const [notice, setNotice] = useState("");
  const { issue, pending, blocked, refresh, submit } = useResourceMutation(
    ManualLinkId,
    ManualLinkRevision,
  );

  async function save(payload: CreateConnectedPullRequestLinkInput) {
    if (saving.current) return;
    saving.current = true;
    setNotice("");
    setAttempt(payload);
    const outcome = await submit(
      "POST",
      savePath,
      payload,
      target === "task"
        ? "The task or repository connection changed. Reload the task."
        : "The session or repository connection changed. Reload Time.",
      () => {
        setNotice("Pull request linked.");
        refresh();
      },
      (_status, code) => {
        switch (code) {
          case "session_pr_exists":
            return {
              kind: "conflict",
              message: "This session already has a pull request. Reload the page to see it.",
            };
          case "link_duplicate":
            return {
              kind: "conflict",
              message:
                "This pull request is already linked. Reload the task to see the saved link.",
            };
          case "link_limit":
            return "The task already has 20 links. Remove one before adding another.";
          case "github_pr_unavailable":
            return "This pull request is no longer available as an open pull request. Load the list again.";
          case "github_pr_permission":
            return "The GitHub App needs Pull requests: Read-only permission.";
          case "github_pr_access_lost":
            return "GitHub did not confirm access to this repository.";
          case "link_create_removed":
            return "This request already added a link that was later removed.";
        }
      },
    );
    saving.current = false;
    if (outcome !== "unknown") setAttempt(null);
  }

  return (
    <div className="grid min-w-0 gap-2">
      <GitHubPullRequests
        key={revision}
        apiPath={repositoryPath}
        revision={revision}
        picker={{
          disabled: pending || blocked || attempt !== null,
          savedUrls: new Set(savedUrls),
          onSelect: (number) =>
            void save({
              number,
              connectionRevision: revision,
              creationKey: crypto.randomUUID(),
            }),
        }}
      />
      <p role="status" className="text-sm">
        {pending ? "Saving pull request…" : notice}
      </p>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel={target === "task" ? "Reload task" : "Reload Time"}
        onReload={() => {
          setAttempt(null);
          refresh();
        }}
        reloadOnUnknown
      />
      {issue?.kind === "unknown" && attempt && (
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => void save(attempt)}
        >
          Retry linking pull request
        </Button>
      )}
    </div>
  );
}
