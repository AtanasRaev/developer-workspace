"use client";

import type { GitHubBranchPage } from "@devws/contracts";
import {
  GITHUB_BRANCH_MAX_PAGE,
  GITHUB_BRANCH_PAGE_SIZE,
  isGitHubBranchName,
} from "@devws/contracts/github-repository-values";
import { useEffect, useId, useRef, useState } from "react";
import { readIssueCode } from "@/components/app/resource-mutation";
import { Button } from "@/components/ui/button";

type BranchList =
  | { page: number; status: "loading" }
  | { page: number; status: "error"; message: string }
  | { page: number; status: "loaded"; data: GitHubBranchPage };

const temporaryFailure = "Branches are temporarily unavailable. Try again later.";

async function errorMessage(response: Response): Promise<string> {
  const reason = await readIssueCode(response);
  switch (reason) {
    case "github_branch_permission":
      return "The GitHub App needs Contents: Read-only permission.";
    case "github_branch_access_lost":
      return "GitHub did not confirm access to this repository.";
    case "github_connection_changed":
    case "github_archived":
    case "github_revision":
    case "github_binding_unavailable":
      return "The repository connection changed. Reload the project to check it.";
  }
  if ([401, 403, 404].includes(response.status)) {
    return "Branches are no longer available for this project.";
  }
  return temporaryFailure;
}

// Keep object-schema evaluation out of the browser so it does not probe for eval under CSP.
function isPage(value: unknown): value is GitHubBranchPage {
  return (
    typeof value === "object" &&
    value !== null &&
    "names" in value &&
    Array.isArray(value.names) &&
    value.names.length <= GITHUB_BRANCH_PAGE_SIZE &&
    value.names.every(isGitHubBranchName) &&
    "hasNext" in value &&
    typeof value.hasNext === "boolean" &&
    "limitReached" in value &&
    typeof value.limitReached === "boolean"
  );
}

export function GitHubBranches({ apiPath, revision }: { apiPath: string; revision: number }) {
  const headingId = useId();
  const [list, setList] = useState<BranchList | null>(null);
  const request = useRef<AbortController | null>(null);
  const pending = list?.status === "loading";
  const page = list?.page ?? 1;
  const data = list?.status === "loaded" ? list.data : null;
  const canGoBack = !pending && page > 1;
  const canGoNext = data?.hasNext === true && page < GITHUB_BRANCH_MAX_PAGE;

  useEffect(() => () => request.current?.abort(), []);

  async function load(targetPage: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setList({ page: targetPage, status: "loading" });
    const query = new URLSearchParams({ revision: String(revision), page: String(targetPage) });
    try {
      const response = await fetch(`${apiPath}/branches?${query}`, {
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
        Branches
      </h3>
      <div>
        <Button
          type="button"
          variant="outline"
          aria-disabled={pending}
          className="aria-disabled:opacity-50"
          onClick={() => void load(list?.status === "error" ? page : 1)}
        >
          {list?.status === "error" ? "Retry loading branches" : "Load branches"}
        </Button>
      </div>
      <p role="status" className="text-sm">
        {pending
          ? "Loading branches…"
          : data
            ? data.names.length
              ? `Branches page ${page}`
              : page === 1
                ? "No branches."
                : "No branches on this page."
            : null}
        {data?.limitReached && " The branch list shows only the first 50 pages."}
      </p>
      {list?.status === "error" && (
        <p role="alert" className="text-sm">
          {list.message}
        </p>
      )}
      {data && data.names.length > 0 && (
        <ul className="grid gap-2">
          {data.names.map((name) => (
            <li key={name} className="min-w-0 text-sm wrap-anywhere">
              <bdi>{name}</bdi>
            </li>
          ))}
        </ul>
      )}
      {list && (
        <nav aria-label="Branch pages" className="flex flex-wrap gap-2">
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
