import { visibleBranch } from "./display";
import Link from "next/link";
import type { attachmentPage } from "@/modules/github-repositories/attachments";
import { Remove } from "./remove";

import { branchWarning } from "./status";
export function Saved({
  documentLink,
  list,
  path,
  github,
  active,
  stoppedAt,
}: {
  documentLink?: boolean;
  list: Awaited<ReturnType<typeof attachmentPage>>;
  path: string;
  github: string;
  active: boolean;
  stoppedAt?: string;
}) {
  const canRemove = active && (list.rights?.canRemove ?? true);
  const canAdd = active && (list.rights?.canAdd ?? true);
  const githubLink = {
    href: github,
    className: "w-fit text-accent-foreground underline underline-offset-4",
    children: "Link work on GitHub page",
  };
  return (
    <div data-links className="grid min-w-0 gap-2 text-sm wrap-anywhere">
      <h3 tabIndex={-1} className="font-semibold">
        GitHub attachments
      </h3>
      {!list.data.length && <p className="text-muted-foreground">No saved attachments.</p>}
      {list.data.map((item) => {
        const url = path + "/github-attachments/" + item.id;
        const description =
          item.repositoryName +
          " · " +
          (item.kind === "ISSUE"
            ? "Issue #" + item.number
            : item.kind === "BRANCH"
              ? "Branch " + visibleBranch(item.name)
              : "Commit " + item.sha);
        const label = <bdi>{description}</bdi>;
        return (
          <div key={item.id} className="grid min-w-0 gap-2 rounded-lg border p-3">
            {item.canOpen ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                referrerPolicy="no-referrer"
                className="underline underline-offset-4"
              >
                Open {label}
              </a>
            ) : (
              <p>{label} · Destination unavailable</p>
            )}
            {item.kind === "BRANCH" && (
              <>
                <p>
                  Commit when linked <code>{item.initialTipSha}</code>
                </p>
                <p>{branchWarning}</p>
              </>
            )}
            {canRemove && (
              <Remove
                description={stoppedAt ? description + " · " + stoppedAt : description}
                path={url}
                confirm={!canAdd || !item.canOpen || !list.writableOwner}
              />
            )}
          </div>
        );
      })}
      {canAdd && (documentLink ? <a {...githubLink} /> : <Link {...githubLink} prefetch={false} />)}
    </div>
  );
}
