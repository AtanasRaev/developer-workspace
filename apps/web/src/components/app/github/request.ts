import { requestStatus } from "@/lib/api/connection-status";
import { apiFetch } from "@/lib/api/client";
export class Failure {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly denial?: string,
  ) {}
}
export async function readFailure(
  res: Response,
  project?: string,
  signal?: AbortSignal,
): Promise<Failure> {
  const { status } = res;
  const body = await res.json().catch(() => null);
  const code = body?.error?.code;
  const detail = body?.error?.details?.[0]?.code;
  // A 401 also ends access when the response body could not be decoded.
  if (status === 401) return new Failure(status, code, "You are signed out. Sign in again.");
  if (code === "WORKSPACE_NOT_FOUND" || (code === "NOT_FOUND" && !project))
    return new Failure(status, code, "Checking access…");
  if (code === "NOT_FOUND" && project) {
    // The API deliberately gives the same answer for a missing record and a
    // missing project. Check the project once without repeating the write.
    const check = await apiFetch(project, {
      signal,
      redirect: "error",
      cache: "no-store",
      credentials: "same-origin",
    }).catch(() => null);
    if (check && !check.ok) {
      const failure = await readFailure(check);
      if (failure.denial) return failure;
    }
  }
  return new Failure(status, typeof detail === "string" ? detail : undefined);
}

export async function request<T>(
  path: string,
  options: {
    method?: "DELETE" | "POST";
    body?: object;
    signal?: AbortSignal;
    itemProject?: string;
    list?: boolean;
  } = {},
) {
  const { method, body, signal } = options;
  const res = await apiFetch(path, {
    method,
    signal,
    redirect: "error",
    cache: "no-store",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const failure = await readFailure(res, options.itemProject, signal);
    if (
      !signal?.aborted &&
      options.list &&
      (invalidatesConnection(failure) || failure.code?.endsWith("_permission"))
    )
      requestStatus();
    throw failure;
  }
  const result = await res.json();
  if (result?.data == null) throw new Error();
  return result as {
    data: T;
    pagination?: { nextCursor: string | null };
    rights?: { canAdd: boolean; canRemove: boolean };
  };
}

export function invalidatesConnection(error: unknown) {
  return (
    error instanceof Failure &&
    (error.code?.endsWith("_access_lost") ||
      error.code === "github_revision" ||
      error.code === "github_connection_changed" ||
      error.code === "github_binding_unavailable")
  );
}

export function message(error: unknown, fallback: string) {
  if (!(error instanceof Failure)) return fallback;
  if (error.status === 429) return "Request limit reached. Try again later.";
  if (error.status === 401) return "You are signed out. Sign in again.";
  if ([403, 404].includes(error.status))
    return "This action is no longer allowed. Reload the page.";
  switch (error.code) {
    case "github_binding_unavailable":
      return "This GitHub connection is unavailable.";
    case "github_archived":
    case "link_archived":
      return "This project is archived. You cannot change its links.";
    case "github_pr_permission":
      return "The GitHub App needs Pull requests: Read-only permission.";
    case "github_commit_permission":
    case "github_branch_permission":
      return "The GitHub App needs Contents: Read-only permission.";
    case "github_issue_permission":
      return "The GitHub App needs Issues: Read-only permission.";
    case "github_confirmation_changed":
      return "The repository changed. Start again to confirm the new details.";
    case "github_repository_already_connected":
      return "This repository is already connected to another project in this workspace.";
    case "github_revision":
    case "github_connection_changed":
    case "link_stale":
      return "The connection or link changed. Reload the page.";
    case "github_branch_unavailable":
      return "The branch is no longer available. Try the default branch.";
    case "github_pr_unavailable":
      return "This pull request is no longer available as an open pull request.";
    case "github_attachment_unavailable":
    case "attachment_target_mismatch":
      return "The GitHub item is no longer available.";
    case "github_owner_unsupported":
      return "This GitHub owner name cannot be saved.";
    case "link_limit":
    case "attachment_limit":
      return "Limit reached. Remove a link before you add another.";
    case "session_pr_exists":
      return "This session is already linked to a pull request.";
    case "attachment_exists":
    case "link_duplicate":
      return "Already linked.";
    case "link_create_removed":
    case "attachment_create_removed":
      return "This link was saved and then removed.";
  }
  if (error.code?.endsWith("_access_lost"))
    return "GitHub did not confirm access to this repository.";
  return fallback;
}

export function refreshAfterChange(error: unknown) {
  return error instanceof Failure && [401, 403, 404, 409].includes(error.status);
}

export function changeMessage(error: Failure, method: "POST" | "DELETE", retry: boolean) {
  if (retry && method === "DELETE" && error.status === 404)
    return "This link is no longer available. The first removal may have succeeded.";
  return message(error, "The link could not be changed.");
}
