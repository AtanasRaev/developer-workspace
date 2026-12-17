"use client";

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
  const [saved, setSaved] = useState<TriageValues>(item);
  const [status, setStatus] = useState(item.status);
  const [adminNote, setAdminNote] = useState(item.adminNote ?? "");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();

  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const nextStatus = status === saved.status ? undefined : status;
    const note = adminNote.trim() || null;
    const nextNote = note === saved.adminNote ? undefined : note;
    if (nextStatus === undefined && nextNote === undefined) {
      setResult({ ok: true, message: "There are no changes to save." });
      return;
    }
    setPending(true);
    setResult(undefined);
    try {
      const headers = new Headers({ "Content-Type": "application/json" });
      if (nextStatus !== undefined)
        headers.set(EXPECTED_FEEDBACK_UPDATED_AT_HEADER, saved.updatedAt);
      const response = await fetch(`/api/v1/admin/feedback/${item.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: nextStatus, adminNote: nextNote }),
      });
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
      setResult({ ok: false, message: "The request failed. Try again." });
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
        disabled={pending}
        className="min-h-8 rounded-md border border-input bg-background px-2"
      >
        {FEEDBACK_STATUSES.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
      <Label htmlFor="admin-note">Admin note</Label>
      <textarea
        id="admin-note"
        name="adminNote"
        value={adminNote}
        onChange={(event) => setAdminNote(event.target.value)}
        readOnly={pending}
        maxLength={MAX_FEEDBACK_NOTE_LENGTH}
        rows={4}
        className="w-full rounded-md border border-input bg-background p-2"
      />
      {result && (
        <p ref={notice} tabIndex={-1} role={result.ok ? "status" : "alert"}>
          {result.message}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save feedback"}
      </Button>
    </form>
  );
}
