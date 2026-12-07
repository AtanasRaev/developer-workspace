"use client";

import { ManualLinkId, ManualLinkRevision } from "@devws/contracts/manual-link-values";
import { MutationFeedback, useResourceMutation } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

export function RemoveSessionPullRequest({
  path,
  associationId,
}: {
  path: string;
  associationId: string;
}) {
  const { issue, pending, blocked, refresh, submit } = useResourceMutation(
    ManualLinkId,
    ManualLinkRevision,
  );
  return (
    <div className="grid gap-2">
      <Button
        className="w-fit"
        variant="outline"
        type="button"
        disabled={pending || blocked}
        onClick={() =>
          void submit(
            "DELETE",
            path,
            { associationId },
            "The project changed. Reload Time to see its current state.",
            () => refresh(),
          )
        }
      >
        {pending ? "Removing pull request…" : "Remove pull request"}
      </Button>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload Time"
        onReload={() => refresh()}
      />
    </div>
  );
}
