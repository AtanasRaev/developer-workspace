"use client";

import type { GitHubIssuePage } from "@devws/contracts";
import {
  GITHUB_ISSUE_MAX_PAGE,
  GITHUB_ISSUE_PAGE_SIZE,
  GITHUB_ISSUE_TITLE_LIMIT,
  githubIssueUrl,
} from "@devws/contracts/github-repository-values";
import { useEffect, useId, useRef, useState } from "react";
import { readIssueCode } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

type IssueList =
  | { page: number; status: "loading" }
  | { page: number; status: "error"; message: string }
  | { page: number; status: "loaded"; data: GitHubIssuePage };

const temporaryFailure = "Issues are temporarily unavailable. Try again later.";

async function errorMessage(response: Response): Promise<string> {
  const reason = await readIssueCode(response);
  switch (reason) {
    case "github_issue_permission":
      return "The GitHub App needs Issues: Read-only permission.";
    case "github_issue_access_lost":
      return "GitHub did not confirm access to this repository.";
    case "github_connection_changed":
    case "github_archived":
    case "github_revision":
    case "github_binding_unavailable":
      return "The repository connection changed. Reload the project to check it.";
  }
  if ([401, 403, 404].includes(response.status)) {
    return "Issues are no longer available for this project.";
  }
  return temporaryFailure;
}

function isItem(value: unknown): value is GitHubIssuePage["items"][number] {
  return (
    typeof value === "object" &&
    value !== null &&
    "number" in value &&
    typeof value.number === "number" &&
    "title" in value &&
    typeof value.title === "string" &&
    value.title.length <= GITHUB_ISSUE_TITLE_LIMIT * 2 &&
    "state" in value &&
    (value.state === "open" || value.state === "closed") &&
    "url" in value &&
    typeof value.url === "string" &&
    githubIssueUrl(value.url.split("/").slice(3, 5).join("/"), value.number) === value.url
  );
}

// Keep object-schema evaluation out of the browser so it does not probe for eval under CSP.
function isPage(value: unknown): value is GitHubIssuePage {
  return (
    typeof value === "object" &&
    value !== null &&
    "items" in value &&
    Array.isArray(value.items) &&
    value.items.length <= GITHUB_ISSUE_PAGE_SIZE &&
    value.items.every(isItem) &&
    "filteredPullRequests" in value &&
    typeof value.filteredPullRequests === "number" &&
    Number.isInteger(value.filteredPullRequests) &&
    value.filteredPullRequests >= 0 &&
    value.filteredPullRequests + value.items.length <= GITHUB_ISSUE_PAGE_SIZE &&
    "hasNext" in value &&
    typeof value.hasNext === "boolean" &&
    "limitReached" in value &&
    typeof value.limitReached === "boolean"
  );
}

export function GitHubIssues({ apiPath, revision }: { apiPath: string; revision: number }) {
  const headingId = useId();
  const [list, setList] = useState<IssueList | null>(null);
  const request = useRef<AbortController | null>(null);
  const pending = list?.status === "loading";
  const page = list?.page ?? 1;
  const data = list?.status === "loaded" ? list.data : null;
  const canGoBack = !pending && page > 1;
  const canGoNext = data?.hasNext === true && page < GITHUB_ISSUE_MAX_PAGE;

  useEffect(() => () => request.current?.abort(), []);

  async function load(targetPage: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setList({ page: targetPage, status: "loading" });
    const query = new URLSearchParams({ revision: String(revision), page: String(targetPage) });
    try {
      const response = await fetch(`${apiPath}/issues?${query}`, {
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
        Issues
      </h3>
      <p className="text-sm text-muted-foreground">
        Live view. Issues can move between pages as issues change.
      </p>
      <div>
        <Button
          type="button"
          variant="outline"
          aria-disabled={pending}
          className="aria-disabled:opacity-50"
          onClick={() => void load(list?.status === "error" ? page : 1)}
        >
          {list?.status === "error" ? "Retry loading issues" : "Load issues"}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {pending
          ? "Loading issues…"
          : data
            ? page === 1 && !data.items.length && data.filteredPullRequests === 0 && !data.hasNext
              ? "No issues."
              : `Issues page ${page}`
            : null}
        {data &&
          !data.items.length &&
          (page > 1 || data.filteredPullRequests > 0 || data.hasNext) &&
          " No issues on this page."}
        {data && !data.items.length && data.hasNext && " More pages are available."}
        {data?.limitReached && " The issue list shows only the first 50 pages."}
      </p>
      {list?.status === "error" && (
        <p role="alert" className="text-sm">
          {list.message}
        </p>
      )}
      {data && data.items.length > 0 && (
        <ul className="grid gap-2">
          {data.items.map(({ number, title, state, url }) => (
            <li key={number} className="grid min-w-0 gap-1 text-sm wrap-anywhere">
              <p>
                <a href={url} referrerPolicy="no-referrer" className="underline underline-offset-4">
                  #{number} <bdi>{title}</bdi>
                </a>
              </p>
              <p className="text-muted-foreground">{state === "open" ? "Open" : "Closed"}</p>
            </li>
          ))}
        </ul>
      )}
      {list && (
        <nav aria-label="Issue pages" className="flex flex-wrap gap-2">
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
