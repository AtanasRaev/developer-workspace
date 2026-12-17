"use client";

import type { AdminFeedbackDetail } from "@devws/contracts";
import { FEEDBACK_STATUSES, MAX_FEEDBACK_NOTE_LENGTH } from "@devws/contracts/feedback-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

export function TriageForm({
  feedbackId,
  status,
  adminNote,
}: Pick<AdminFeedbackDetail, "status" | "adminNote"> & { feedbackId: string }) {
  const router = useRouter();
  const notice = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();

  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const nextStatus = data.get("status");
    const nextNote = String(data.get("adminNote") ?? "").trim() || null;
    if (nextStatus === status && nextNote === adminNote) {
      setResult({ ok: true, message: "There are no changes to save." });
      return;
    }
    setPending(true);
    setResult(undefined);
    try {
      const response = await fetch(`/api/v1/admin/feedback/${feedbackId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus === status ? undefined : nextStatus,
          adminNote: nextNote === adminNote ? undefined : nextNote,
        }),
      });
      await response.text();
      if (response.ok) {
        setResult({ ok: true, message: "Feedback updated." });
        router.refresh();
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
      action={`/admin/feedback/${feedbackId}`}
      onSubmit={submit}
      className="grid justify-items-start gap-2"
    >
      <Label htmlFor="triage-status">Status</Label>
      <select
        id="triage-status"
        name="status"
        defaultValue={status}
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
        defaultValue={adminNote ?? ""}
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
