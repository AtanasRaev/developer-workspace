"use client";

import { apiFetch } from "@/lib/api/client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { workspaceDenied } from "./projects/workspace-denied";

type IssueKind = "conflict" | "invalid" | "rejected" | "unknown";

interface MutationIssue {
  kind: IssueKind;
  message: string;
}

interface MutationResult {
  id: string;
  revision: number;
}

interface Parser<T> {
  parse(value: unknown): T;
}

const UNKNOWN_RESULT = "The server did not confirm the change. Retry to check the result.";

export const SAVE_NO_SCRIPT = "Turn on JavaScript to save changes.";

function readMutationResult(
  data: unknown,
  id: Parser<string>,
  revision: Parser<number>,
): MutationResult {
  // The API validates the full object. The browser only needs the ID and revision, so it
  // validates those fields without constructing a Zod object that probes for eval.
  if (typeof data !== "object" || data === null || !("id" in data) || !("revision" in data)) {
    throw new Error("Missing response ID or revision.");
  }
  return { id: id.parse(data.id), revision: revision.parse(data.revision) };
}

export async function readIssueCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("error" in body)) return;
    const { error } = body;
    if (typeof error !== "object" || error === null || !("details" in error)) return;
    const detail: unknown = Array.isArray(error.details) ? error.details[0] : undefined;
    if (typeof detail === "object" && detail !== null && "code" in detail) {
      return typeof detail.code === "string" ? detail.code : undefined;
    }
  } catch {
    return undefined;
  }
}

type Options = {
  unknownMessage?: string;
  rejectedMessage?: string;
  timeout?: number;
  onUnauthorized?: () => void;
  onWorkspaceDenied?: () => void;
};

export function useResourceMutation(
  id: Parser<string>,
  revision: Parser<number>,
  options?: Options,
) {
  return useApiMutation((data) => readMutationResult(data, id, revision), options);
}

export function useApiMutation<Result>(
  parseData: (data: unknown) => Result,
  {
    unknownMessage = UNKNOWN_RESULT,
    rejectedMessage = "You cannot make this change.",
    timeout,
    onUnauthorized,
    onWorkspaceDenied,
  }: Options = {},
) {
  const router = useRouter();
  const running = useRef(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<MutationIssue | null>(null);
  const [refreshing, startTransition] = useTransition();
  const blocked = issue?.kind === "conflict";

  function refresh(path?: string) {
    startTransition(() => {
      if (path) router.replace(path);
      router.refresh();
      setIssue(null);
    });
  }

  async function submit(
    method: "POST" | "PATCH" | "DELETE",
    path: string,
    body: object,
    conflictMessage: string,
    onSuccess: (saved: Result) => void,
    describeIssue?: (
      status: 400 | 409,
      code: string | undefined,
    ) => string | MutationIssue | null | undefined,
    signal?: AbortSignal,
  ): Promise<IssueKind | undefined> {
    if (running.current || refreshing || blocked) return;
    running.current = true;
    setSaving(true);
    setIssue(null);

    let outcome: MutationIssue;
    try {
      const deadline = timeout && AbortSignal.timeout(timeout);
      const response = await apiFetch(path, {
        signal: deadline ? (signal ? AbortSignal.any([signal, deadline]) : deadline) : signal,
        method,
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (signal?.aborted) return;
      if (response.ok) {
        const envelope: unknown = await response.json();
        if (typeof envelope !== "object" || envelope === null || !("data" in envelope)) {
          throw new Error("Missing response data.");
        }
        if (!signal?.aborted) onSuccess(parseData(envelope.data));
        return;
      }

      if (response.status === 401) {
        if (onUnauthorized) onUnauthorized();
        else startTransition(() => router.replace("/sign-in"));
        return "rejected";
      }
      if (response.status === 400 || response.status === 409) {
        const detail = describeIssue?.(response.status, await readIssueCode(response));
        // A null result means the page already shows the refusal.
        if (detail === null) return "invalid";
        if (typeof detail === "string") {
          outcome = { kind: "invalid", message: detail };
        } else if (detail) {
          outcome = detail;
        } else if (response.status === 409) {
          outcome = { kind: "conflict", message: conflictMessage };
        } else {
          outcome = { kind: "invalid", message: "Check the values and try again." };
        }
      } else if (response.status === 403 || response.status === 404) {
        if (onWorkspaceDenied && (await workspaceDenied(response))) {
          if (!signal?.aborted) onWorkspaceDenied();
          return "rejected";
        }
        outcome = { kind: "rejected", message: rejectedMessage };
      } else {
        outcome = { kind: "unknown", message: unknownMessage };
      }
    } catch {
      if (signal?.aborted) return;
      outcome = { kind: "unknown", message: unknownMessage };
    } finally {
      running.current = false;
      setSaving(false);
    }

    setIssue(outcome);
    return outcome.kind;
  }

  return { issue, setIssue, pending: saving || refreshing, blocked, refresh, submit };
}

export function MutationFeedback({
  issue,
  reloadLabel,
  onReload,
  pending,
  alertId,
  reloadOnUnknown = false,
}: {
  issue: MutationIssue | null;
  reloadLabel: string;
  onReload: () => void;
  pending: boolean;
  alertId?: string;
  reloadOnUnknown?: boolean;
}) {
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (issue) alertRef.current?.focus();
  }, [issue]);

  if (!issue) return null;
  return (
    <div className="grid gap-2">
      <Alert id={alertId} ref={alertRef} role="alert" tabIndex={-1}>
        {issue.message}
      </Alert>
      {issue.kind === "conflict" || (reloadOnUnknown && issue.kind === "unknown") ? (
        <Button type="button" variant="outline" onClick={onReload} disabled={pending}>
          {reloadLabel}
        </Button>
      ) : null}
    </div>
  );
}
