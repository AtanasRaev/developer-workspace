"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { apiFetch } from "@/lib/api/client";
import type { AdminFeedbackDetail } from "@devws/contracts";
import {
  EXPECTED_FEEDBACK_UPDATED_AT_HEADER,
  FEEDBACK_STATUSES,
  MAX_FEEDBACK_NOTE_LENGTH,
} from "@devws/contracts/feedback-values";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

type TriageValues = Pick<AdminFeedbackDetail, "status" | "adminNote" | "updatedAt">;

export function TriageForm({ item }: { item: TriageValues & { id: string } }) {
  const notice = useRef<HTMLParagraphElement>(null);
  const ready = useHydrated();
  const [saved, setSaved] = useState<TriageValues>(item);
  const [status, setStatus] = useState(item.status);
  const [adminNote, setAdminNote] = useState(item.adminNote ?? "");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const noteTooLong = Array.from(adminNote).length > MAX_FEEDBACK_NOTE_LENGTH;

  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || noteTooLong) return;
    const nextStatus = status === saved.status ? undefined : status;
    const note = adminNote === "" ? null : adminNote;
    const nextNote = note === saved.adminNote ? undefined : note;
    if (nextStatus === undefined && nextNote === undefined) {
      setResult({ ok: true, message: "There are no changes to save." });
      return;
    }
    setPending(true);
    setResult(undefined);
    try {
      const response = await apiFetch(`/api/v1/admin/feedback/${item.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          [EXPECTED_FEEDBACK_UPDATED_AT_HEADER]: saved.updatedAt,
        },
        body: JSON.stringify({ status: nextStatus, adminNote: nextNote }),
      });
      if (response.status === 401) return changeDocument("replace", "/sign-in");
      if (response.ok) {
        const { data }: { data: AdminFeedbackDetail } = await response.json();
        setSaved(data);
        setStatus(data.status);
        setAdminNote(data.adminNote ?? "");
        setResult({ ok: true, message: "Feedback updated." });
      } else if (response.status === 409) {
        setResult({ ok: false, message: "This feedback was changed elsewhere. Reload the page." });
      } else {
        setResult({ ok: false, message: "The request failed. Refresh the page and try again." });
      }
    } catch {
      setResult({
        ok: false,
        message: "The server did not confirm the change. Check the feedback before you try again.",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      method="post"
      action={`/admin/feedback/${item.id}`}
      onSubmit={submit}
      className="grid justify-items-start gap-2"
    >
      <Label htmlFor="triage-status">Status</Label>
      <select
        id="triage-status"
        name="status"
        value={status}
        onChange={(event) => {
          const value = FEEDBACK_STATUSES.find((status) => status === event.target.value);
          if (value) setStatus(value);
        }}
        disabled={!ready || pending}
        className="min-h-8 rounded-md border border-input bg-background px-2"
      >
        {FEEDBACK_STATUSES.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
      <Label htmlFor="admin-note">Admin note</Label>
      <div className="w-full">
        <textarea
          id="admin-note"
          name="adminNote"
          value={adminNote}
          onChange={(event) => setAdminNote(event.target.value)}
          disabled={!ready}
          readOnly={pending}
          rows={4}
          aria-invalid={noteTooLong || undefined}
          aria-describedby={noteTooLong ? "admin-note-length-error" : undefined}
          className="w-full rounded-md border border-input bg-background p-2"
        />
        <p id="admin-note-length-error" aria-live="assertive" className="text-sm text-destructive">
          {noteTooLong &&
            `Use no more than ${MAX_FEEDBACK_NOTE_LENGTH} characters in the admin note.`}
        </p>
      </div>
      {result && (
        <p ref={notice} tabIndex={-1} role={result.ok ? "status" : "alert"}>
          {result.message}
        </p>
      )}
      <Button type="submit" disabled={!ready || pending || noteTooLong}>
        {pending ? "Saving…" : "Save feedback"}
      </Button>
    </form>
  );
}
