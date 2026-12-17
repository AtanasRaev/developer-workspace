"use client";

import type { InvoicePickerItem } from "@devws/contracts";
import { ProjectId } from "@devws/contracts/project-values";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";
import { formatDuration } from "../time-entries/duration";

function readId(data: unknown) {
  if (typeof data !== "object" || data === null || !("id" in data)) {
    throw new Error("Missing invoice ID.");
  }
  return ProjectId.parse(data.id);
}

export function InvoicePickerForm({
  listPath,
  endpoint,
  clientId,
  entries,
}: {
  listPath: string;
  endpoint: string;
  clientId: string;
  entries: InvoicePickerItem[];
}) {
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation(readId);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entryIds = new FormData(event.currentTarget).getAll("entryId");
    const selected = entries.filter((entry) => entryIds.includes(entry.id));
    if (selected.length === 0 || new Set(selected.map((entry) => entry.currency)).size !== 1) {
      setIssue({ kind: "invalid", message: "Select one or more entries in one currency." });
      return;
    }
    void submit(
      "POST",
      endpoint,
      { clientId, entryIds },
      "The client or the entry selection changed. Reload the invoice picker.",
      (id) => refresh(`${listPath}/${id}`),
    );
  }

  return (
    <form
      action={`${listPath}/new`}
      method="post"
      className="grid gap-3"
      onSubmit={save}
      aria-busy={pending}
    >
      <noscript>{SAVE_NO_SCRIPT}</noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload entries"
        onReload={() => refresh()}
        reloadOnUnknown
      />
      <fieldset disabled={pending || blocked || issue?.kind === "unknown"} className="grid gap-2">
        <legend className="mb-2 font-medium">Select entries in one currency</legend>
        {entries.map((entry) => (
          <label key={entry.id} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
            <input type="checkbox" name="entryId" value={entry.id} className="mt-1" />
            <span className="min-w-0 wrap-anywhere">
              <time dateTime={entry.startsAt}>{entry.startsAt.replace(".000Z", "Z")}</time>
              {" · "}
              {formatDuration(entry.durationSeconds)}
              {" · "}
              {entry.currency}
              <span className="block text-xs text-muted-foreground">Entry {entry.id}</span>
            </span>
          </label>
        ))}
        <Button type="submit" className="w-fit">
          {pending ? "Saving…" : "Create draft"}
        </Button>
      </fieldset>
    </form>
  );
}

export function DraftInvoiceActions({
  endpoint,
  pagePath,
  listPath,
}: {
  endpoint: string;
  pagePath: string;
  listPath: string;
}) {
  const { issue, pending, blocked, refresh, submit } = useApiMutation(readId);
  const [action, setAction] = useState<"finalize" | "discard" | null>(null);
  const prompt = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const finalize = useRef<HTMLButtonElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const restore = useRef<typeof action>(null);

  useEffect(() => {
    if (action) {
      cancel.current?.focus();
    } else if (restore.current) {
      const trigger = restore.current === "finalize" ? finalize : discard;
      restore.current = null;
      trigger.current?.focus();
    }
  }, [action]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    void submit(
      action === "finalize" ? "PATCH" : "DELETE",
      endpoint,
      { action },
      "The invoice changed. Reload to check its status.",
      () => {
        setAction(null);
        refresh(action === "discard" ? listPath : undefined);
      },
    );
  }

  return (
    <form
      action={pagePath}
      method="post"
      className="grid gap-3 print:hidden"
      onSubmit={save}
      aria-busy={pending}
    >
      <noscript>{SAVE_NO_SCRIPT}</noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload invoices"
        onReload={() => refresh(listPath)}
      />
      {action ? (
        <p id={prompt}>
          {action === "finalize"
            ? "Assign an invoice number and lock the draft?"
            : "Discard this draft and release its time entries?"}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {action ? (
          <>
            <Button type="submit" aria-describedby={prompt} disabled={pending || blocked}>
              {pending
                ? "Saving…"
                : action === "finalize"
                  ? "Confirm finalization"
                  : "Confirm discard"}
            </Button>
            <Button
              ref={cancel}
              type="button"
              variant="outline"
              disabled={pending}
              aria-describedby={prompt}
              onClick={() => {
                restore.current = action;
                setAction(null);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              ref={finalize}
              type="button"
              disabled={pending || blocked}
              onClick={(event) => {
                event.preventDefault();
                setAction("finalize");
              }}
            >
              Finalize invoice
            </Button>
            <Button
              ref={discard}
              type="button"
              variant="outline"
              disabled={pending || blocked}
              onClick={(event) => {
                event.preventDefault();
                setAction("discard");
              }}
            >
              Discard draft
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
