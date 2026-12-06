"use client";

import type { GitHubPullRequestItem, GitHubPullRequestPage } from "@devws/contracts";
import {
  GITHUB_PULL_REQUEST_MAX_PAGE,
  githubPullRequestUrl,
} from "@devws/contracts/github-repository-values";
import { useEffect, useId, useRef, useState } from "react";
import { readIssueCode } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

type ListState =
  | { page: number; status: "loading" }
  | { page: number; status: "error"; message: string }
  | { page: number; status: "loaded"; data: GitHubPullRequestPage };

const temporaryFailure = "Pull requests are temporarily unavailable. Try again later.";

async function errorMessage(response: Response): Promise<string> {
  const reason = await readIssueCode(response);
  switch (reason) {
    case "github_pr_permission":
      return "The GitHub App needs Pull requests: Read-only permission.";
    case "github_pr_access_lost":
      return "GitHub did not confirm access to this repository.";
    case "github_connection_changed":
    case "github_archived":
    case "github_revision":
    case "github_binding_unavailable":
      return "The repository connection changed. Reload the project to check it.";
  }
  if ([401, 403, 404].includes(response.status)) {
    return "Pull requests are no longer available for this project.";
  }
  return temporaryFailure;
}

function isPage(value: unknown): value is GitHubPullRequestPage {
  if (typeof value !== "object" || value === null || !("items" in value) || !("hasNext" in value))
    return false;
  return (
    typeof value.hasNext === "boolean" &&
    Array.isArray(value.items) &&
    value.items.length <= 20 &&
    value.items.every((item: unknown) => {
      if (
        typeof item !== "object" ||
        item === null ||
        !("number" in item) ||
        typeof item.number !== "number" ||
        !("title" in item) ||
        typeof item.title !== "string" ||
        !("draft" in item) ||
        typeof item.draft !== "boolean" ||
        !("url" in item) ||
        typeof item.url !== "string"
      ) {
        return false;
      }
      const name = item.url.split("/").slice(3, 5).join("/");
      return githubPullRequestUrl(name, item.number) === item.url;
    })
  );
}

export function GitHubPullRequests({
  apiPath,
  revision,
  picker,
}: {
  apiPath: string;
  revision: number;
  picker?: {
    disabled: boolean;
    savedUrls: Set<string>;
    onSelect: (number: GitHubPullRequestItem["number"]) => void;
  };
}) {
  const headingId = useId();
  const [list, setList] = useState<ListState | null>(null);
  const request = useRef<AbortController | null>(null);
  const pending = list?.status === "loading";
  const page = list?.page ?? 1;
  const data = list?.status === "loaded" ? list.data : null;
  const canGoBack = !pending && page > 1;
  const canGoNext = data?.hasNext === true && page < GITHUB_PULL_REQUEST_MAX_PAGE;

  useEffect(() => () => request.current?.abort(), []);

  async function load(targetPage: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setList({ page: targetPage, status: "loading" });
    const query = new URLSearchParams({ revision: String(revision), page: String(targetPage) });
    try {
      const response = await fetch(`${apiPath}/pull-requests?${query}`, {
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
      const { data } = await response.json();
      if (!isPage(data)) throw new Error();
      if (!controller.signal.aborted) setList({ page: targetPage, status: "loaded", data });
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
        Open pull requests
      </h3>
      <div>
        <Button
          variant="outline"
          aria-disabled={pending || picker?.disabled}
          className="aria-disabled:opacity-50"
          onClick={() => !picker?.disabled && void load(list?.status === "error" ? page : 1)}
        >
          {list?.status === "error"
            ? "Retry loading pull requests"
            : picker
              ? "Link an open pull request"
              : "Load pull requests"}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {pending
          ? "Loading pull requests…"
          : data
            ? data.items.length
              ? `Pull requests page ${page}`
              : page === 1
                ? "No open pull requests."
                : "No open pull requests on this page."
            : null}
      </p>
      {list?.status === "error" && (
        <p role="alert" className="text-sm">
          {list.message}
        </p>
      )}
      {data && data.items.length > 0 && (
        <ul className="grid gap-2">
          {data.items.map((item) => (
            <li key={item.number} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
              <a
                href={item.url}
                rel="noreferrer"
                referrerPolicy="no-referrer"
                className="min-w-0 wrap-anywhere underline underline-offset-4"
              >
                #{item.number} <bdi>{item.title}</bdi>
              </a>
              {item.draft && <span className="text-muted-foreground">Draft</span>}
              {picker &&
                (picker.savedUrls.has(item.url.toLowerCase()) ? (
                  <span>Already linked</span>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={picker.disabled}
                    onClick={() => picker.onSelect(item.number)}
                  >
                    Link PR #{item.number}
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      )}
      {list && (
        <nav aria-label="Pull request pages" className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            aria-disabled={!canGoBack || picker?.disabled}
            className="aria-disabled:opacity-50"
            onClick={() => canGoBack && !picker?.disabled && void load(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            aria-disabled={!canGoNext || picker?.disabled}
            className="aria-disabled:opacity-50"
            onClick={() => canGoNext && !picker?.disabled && void load(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </section>
  );
}
