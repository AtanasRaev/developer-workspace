import Link from "next/link";
import type { attachmentList } from "@/modules/github-repositories/attachments";
import { Remove } from "./remove";

export const branchWarning =
  "If someone deletes the branch and creates it again with the same name, the link can point to other work.";
export function Saved({
  list,
  path,
  github,
  active,
}: {
  list: Awaited<ReturnType<typeof attachmentList>>;
  path: string;
  github: string;
  active: boolean;
}) {
  const canRemove = active && (list.rights?.canRemove ?? true);
  const canAdd = active && (list.rights?.canAdd ?? true);
  return (
    <div className="grid min-w-0 gap-2 text-sm wrap-anywhere">
      <h3 className="font-semibold">GitHub attachments</h3>
      {!list.data.length && <p className="text-muted-foreground">No saved attachments.</p>}
      {list.data.map((item) => {
        const url = path + "/github-attachments/" + item.id;
        const label = (
          <bdi>
            {item.repositoryName} ·{" "}
            {item.kind === "ISSUE"
              ? "Issue #" + item.number
              : item.kind === "BRANCH"
                ? "Branch " + item.name
                : "Commit " + item.sha}
          </bdi>
        );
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
            {canRemove && <Remove path={url} confirm={!canAdd || !item.canOpen} />}
          </div>
        );
      })}
      {canAdd && (
        <Link
          href={github}
          prefetch={false}
          className="w-fit text-accent-foreground underline underline-offset-4"
        >
          Link work on GitHub page
        </Link>
      )}
    </div>
  );
}
