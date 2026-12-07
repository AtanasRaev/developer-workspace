"use client";

import type { GitHubCommitPage } from "@devws/contracts";
import {
  GITHUB_COMMIT_MAX_PAGE,
  GITHUB_COMMIT_PAGE_SIZE,
  GITHUB_COMMIT_SUBJECT_LIMIT,
  githubCommitUrl,
  isGitHubCommitSha,
} from "@devws/contracts/github-repository-values";
import { useEffect, useId, useRef, useState } from "react";
import { readIssueCode } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

type CommitList =
  | { page: number; status: "loading" }
  | { page: number; status: "error"; message: string }
  | { page: number; status: "loaded"; data: GitHubCommitPage };

const utcTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const temporaryFailure = "Commits are temporarily unavailable. Try again later.";

async function errorMessage(response: Response): Promise<string> {
  const reason = await readIssueCode(response);
  switch (reason) {
    case "github_commit_permission":
      return "The GitHub App needs Contents: Read-only permission.";
    case "github_commit_access_lost":
      return "GitHub did not confirm access to this repository.";
    case "github_connection_changed":
    case "github_archived":
    case "github_revision":
    case "github_binding_unavailable":
      return "The repository connection changed. Reload the project to check it.";
  }
  if ([401, 403, 404].includes(response.status)) {
    return "Commits are no longer available for this project.";
  }
  return temporaryFailure;
}

function isItem(value: unknown): value is GitHubCommitPage["items"][number] {
  return (
    typeof value === "object" &&
    value !== null &&
    "sha" in value &&
    isGitHubCommitSha(value.sha) &&
    "subject" in value &&
    typeof value.subject === "string" &&
    value.subject.length <= GITHUB_COMMIT_SUBJECT_LIMIT * 2 &&
    "committedAt" in value &&
    typeof value.committedAt === "string" &&
    Number.isFinite(Date.parse(value.committedAt)) &&
    "url" in value &&
    typeof value.url === "string" &&
    githubCommitUrl(value.url.split("/").slice(3, 5).join("/"), value.sha) === value.url
  );
}

// Keep object-schema evaluation out of the browser so it does not probe for eval under CSP.
function isPage(value: unknown): value is GitHubCommitPage {
  return (
    typeof value === "object" &&
    value !== null &&
    "items" in value &&
    Array.isArray(value.items) &&
    value.items.length <= GITHUB_COMMIT_PAGE_SIZE &&
    value.items.every(isItem) &&
    "hasNext" in value &&
    typeof value.hasNext === "boolean" &&
    "limitReached" in value &&
    typeof value.limitReached === "boolean"
  );
}

export function GitHubCommits({ apiPath, revision }: { apiPath: string; revision: number }) {
  const headingId = useId();
  const [list, setList] = useState<CommitList | null>(null);
  const request = useRef<AbortController | null>(null);
  const pending = list?.status === "loading";
  const page = list?.page ?? 1;
  const data = list?.status === "loaded" ? list.data : null;
  const canGoBack = !pending && page > 1;
  const canGoNext = data?.hasNext === true && page < GITHUB_COMMIT_MAX_PAGE;

  useEffect(() => () => request.current?.abort(), []);

  async function load(targetPage: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setList({ page: targetPage, status: "loading" });
    const query = new URLSearchParams({ revision: String(revision), page: String(targetPage) });
    try {
      const response = await fetch(`${apiPath}/commits?${query}`, {
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) {
        const message = await errorMessage(response);
        if (!controller.signal.aborted) setList({ page: targetPage, status: "error", message });
        return;
      }

      const payload = (await response.json()) as { data?: unknown };
      if (!isPage(payload.data)) throw new Error();
      if (!controller.signal.aborted) {
        setList({ page: targetPage, status: "loaded", data: payload.data });
      }
    } catch {
      if (!controller.signal.aborted) {
        setList({ page: targetPage, status: "error", message: temporaryFailure });
      }
    } finally {
      request.current = null;
    }
  }

  return (
    <section aria-labelledby={headingId} className="grid gap-2">
      <h3 id={headingId} className="text-sm font-semibold">
        Default branch commits
      </h3>
      <p className="text-sm text-muted-foreground">
        Live view. Commits can move between pages as the default branch changes.
      </p>
      <div>
        <Button
          type="button"
          variant="outline"
          aria-disabled={pending}
          className="aria-disabled:opacity-50"
          onClick={() => void load(list?.status === "error" ? page : 1)}
        >
          {list?.status === "error" ? "Retry loading commits" : "Load commits"}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {pending
          ? "Loading commits…"
          : data
            ? data.items.length
              ? `Commits page ${page}`
              : page === 1
                ? "No commits on the default branch."
                : "No commits on this page."
            : null}
        {data?.limitReached && " The commit list shows only the first 50 pages."}
      </p>
      {list?.status === "error" && (
        <p role="alert" className="text-sm">
          {list.message}
        </p>
      )}
      {data && data.items.length > 0 && (
        <ul className="grid gap-2">
          {data.items.map(({ sha, subject, committedAt, url }) => (
            <li key={sha} className="grid min-w-0 gap-1 text-sm wrap-anywhere">
              <p>
                <code>{sha.slice(0, 7)}</code> <bdi>{subject || "No commit subject"}</bdi>
              </p>
              <p className="text-muted-foreground">
                Committed{" "}
                <time dateTime={committedAt}>{utcTime.format(new Date(committedAt))} UTC</time>
              </p>
              <a
                href={url}
                referrerPolicy="no-referrer"
                aria-label={`Open commit on GitHub: ${sha.slice(0, 7)}`}
                className="w-fit underline underline-offset-4"
              >
                Open commit on GitHub
              </a>
            </li>
          ))}
        </ul>
      )}
      {list && (
        <nav aria-label="Commit pages" className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            aria-disabled={!canGoBack}
            className="aria-disabled:opacity-50"
            onClick={() => canGoBack && void load(page - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-disabled={!canGoNext}
            className="aria-disabled:opacity-50"
            onClick={() => canGoNext && void load(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </section>
  );
}
