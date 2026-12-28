import Link from "next/link";
import type { ReactNode } from "react";
import { isGitHubRepositoryName } from "@devws/contracts/github-repository-values";
import type { Action, Project } from "./directory";

export function Menu({
  title,
  alignStart,
  button,
  children,
}: {
  title: string;
  alignStart?: boolean;
  button: ReactNode;
  children: ReactNode;
}) {
  return (
    <details
      className="relative shrink-0 text-sm"
      name="directory-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
    >
      <summary
        aria-label={title}
        className="flex min-h-9 min-w-9 list-none items-center justify-center gap-2 rounded-lg border bg-card px-2 font-medium hover:bg-muted"
      >
        {button}
      </summary>
      <div
        className={
          (alignStart ? "left-0 " : "right-0 ") +
          "absolute z-10 mt-1 grid w-48 rounded-xl border bg-popover p-1 shadow-lg [&>*]:rounded-md [&>*]:p-2 [&>*]:text-left [&>*:hover]:bg-muted [&>[aria-current]]:bg-accent"
        }
        onClickCapture={(e) => {
          const menu = e.currentTarget.closest("details")!;
          menu.open = false;
          menu.querySelector("summary")?.focus();
        }}
      >
        {children}
      </div>
    </details>
  );
}

export function Actions({
  project,
  path,
  manage,
}: {
  project: Project;
  path: string;
  manage?: (kind: Exclude<Action["kind"], "create">) => void;
}) {
  const repo = project.repository;
  return (
    <Menu
      title={"Actions for " + project.name}
      button={
        <span aria-hidden="true" className="tracking-wider">
          •••
        </span>
      }
    >
      <Link href={path + "/" + project.id}>Open project</Link>
      {repo?.status === "connected" && repo.name && isGitHubRepositoryName(repo.name) && (
        <a href={"https://github.com/" + repo.name} target="_blank" rel="noreferrer">
          Open on GitHub
        </a>
      )}
      {manage &&
        (project.archivedAt ? (
          <button className="[@media(scripting:none)]:hidden" onClick={() => manage("restore")}>
            Restore project
          </button>
        ) : (
          <>
            <button className="[@media(scripting:none)]:hidden" onClick={() => manage("edit")}>
              Edit project
            </button>
            <button
              className="text-destructive [@media(scripting:none)]:hidden"
              onClick={() => manage("archive")}
            >
              Archive project
            </button>
          </>
        ))}
    </Menu>
  );
}
