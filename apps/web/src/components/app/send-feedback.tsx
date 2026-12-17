"use client";

import {
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MAX_FEEDBACK_PATH_LENGTH,
  FEEDBACK_CATEGORIES,
} from "@devws/contracts/feedback-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

const categories = { BUG: "Bug", IDEA: "Idea", OTHER: "Other" };
const selectStyle = "min-h-9 rounded-md border border-input bg-background px-2";
const myFeedbackPath = "/app/settings/feedback";
const requestTimeoutMs = 15_000;
const unknownResult = Symbol();
const unknownResultWarning = (
  <>
    Check{" "}
    <a
      className="underline underline-offset-4"
      href={myFeedbackPath}
      target="_blank"
      rel="noopener"
      aria-label="My feedback (opens in a new tab)"
    >
      My feedback
    </a>{" "}
    before you send again. The server may have saved your message.
  </>
);

export function SendFeedback() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const activeRequest = useRef<AbortController>(null);
  const submissionId = useRef<string>(null);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | typeof unknownResult>("");
  const [closedWithUnknownResult, setClosedWithUnknownResult] = useState(false);

  useEffect(() => {
    return () => {
      const request = activeRequest.current;
      activeRequest.current = null;
      request?.abort();
    };
  }, []);

  useEffect(() => {
    if (error || sent) notice.current?.focus();
  }, [error, sent]);

  function refreshFirstPage() {
    const { pathname, search } = window.location;
    if (pathname === myFeedbackPath && !new URLSearchParams(search).has("cursor")) {
      router.refresh();
    }
  }

  function close() {
    const request = activeRequest.current;
    activeRequest.current = null;
    request?.abort();
    setPending(false);
    setClosedWithUnknownResult(request !== null || error === unknownResult);
    setSent(false);
    setError("");
    dialog.current?.close();
    if (request) refreshFirstPage();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeRequest.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const pagePath = data.has("includePath") ? window.location.pathname : undefined;
    if (pagePath && pagePath.length > MAX_FEEDBACK_PATH_LENGTH) {
      setError("The page path is too long. Clear Include current page path and try again.");
      return;
    }
    const controller = new AbortController();
    submissionId.current ??= crypto.randomUUID();
    activeRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/v1/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        referrerPolicy: "origin",
        signal: controller.signal,
        body: JSON.stringify({
          category: data.get("category"),
          message: data.get("message"),
          pagePath,
          submissionId: submissionId.current,
        }),
      });
      await response.text();
      if (activeRequest.current !== controller) return;
      if (response.ok) {
        form.reset();
        submissionId.current = null;
        setSent(true);
        refreshFirstPage();
      } else if (response.status === 429) {
        setError("You sent too much feedback. Try again in the next minute.");
      } else if (response.status === 400) {
        setError("Enter a message and check the category.");
      } else {
        setError(unknownResult);
        refreshFirstPage();
      }
    } catch {
      if (activeRequest.current === controller) {
        setError(unknownResult);
        refreshFirstPage();
      }
    } finally {
      window.clearTimeout(timeout);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (closedWithUnknownResult) setError(unknownResult);
          setClosedWithUnknownResult(false);
          dialog.current?.showModal();
        }}
        className="shrink-0 cursor-pointer text-sm underline underline-offset-4"
      >
        Send feedback
      </button>
      {closedWithUnknownResult && (
        <p role="alert" className="w-full text-sm text-destructive">
          {unknownResultWarning}
        </p>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="feedback-dialog-heading"
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-lg border bg-background p-5 text-foreground backdrop:bg-black/50"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
      >
        <h2 id="feedback-dialog-heading" className="mb-4 text-lg font-semibold">
          Send feedback
        </h2>
        {sent ? (
          <div className="grid justify-items-start gap-3">
            <p ref={notice} tabIndex={-1} role="status">
              Feedback sent.
            </p>
            <a className="underline underline-offset-4" href={myFeedbackPath}>
              My feedback
            </a>
            <Button type="button" onClick={close}>
              Close
            </Button>
          </div>
        ) : (
          <form method="post" action="/api/v1/feedback" onSubmit={submit} className="grid gap-3">
            <div className="grid gap-2">
              <Label htmlFor="feedback-category">Category</Label>
              <select
                id="feedback-category"
                name="category"
                className={selectStyle}
                defaultValue="BUG"
                disabled={pending}
              >
                {FEEDBACK_CATEGORIES.map((value) => (
                  <option key={value} value={value}>
                    {categories[value]}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="feedback-message">Message</Label>
              <textarea
                id="feedback-message"
                name="message"
                onChange={(event) => {
                  if (event.currentTarget.value === "") submissionId.current = null;
                }}
                required
                readOnly={pending}
                maxLength={MAX_FEEDBACK_MESSAGE_LENGTH}
                rows={5}
                aria-describedby="feedback-message-hint"
                className="w-full rounded-md border border-input bg-background p-2"
              />
              <p id="feedback-message-hint" className="text-sm text-muted-foreground">
                Use up to {MAX_FEEDBACK_MESSAGE_LENGTH} characters. Keep passwords and other private
                data out of your message.
              </p>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                className="mt-1"
                type="checkbox"
                name="includePath"
                defaultChecked
                disabled={pending}
              />
              Include current page path
            </label>
            {error && (
              <p ref={notice} tabIndex={-1} role="alert" className="text-destructive">
                {error === unknownResult ? unknownResultWarning : error}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {pending ? "Sending…" : "Send"}
              </Button>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
