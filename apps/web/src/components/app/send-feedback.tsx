"use client";

import { changeDocument, useLeaveWarning } from "./work-history/use-leave-warning";
import { createPortal } from "react-dom";
import { useRecovery } from "./use-recovery";
import { apiFetch } from "@/lib/api/client";
import {
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MAX_FEEDBACK_PATH_LENGTH,
  FEEDBACK_CATEGORIES,
} from "@devws/contracts/feedback-values";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { ExpiredSession, shouldRedirectOnExpiry } from "./session-keep-alive";
import { useWorkspaceDenial } from "./workspace-access";

const categories = { BUG: "Bug", IDEA: "Idea", OTHER: "Other" };

const myFeedbackPath = "/app/settings/feedback";
const requestTimeoutMs = 15_000;
type FeedbackResult =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "sent" }
  | { kind: "mismatch" }
  | { kind: "unknown" }
  | { kind: "error"; message: string };

const myFeedbackNewTab = (
  <a
    className="underline underline-offset-4"
    href={myFeedbackPath}
    target="_blank"
    rel="noopener"
    aria-label="My feedback (opens in a new tab)"
  >
    My feedback
  </a>
);
const unknownResultWarning = (
  <>Check {myFeedbackNewTab} before you send again. The server may have saved your message.</>
);

const subscribeToHydration = () => () => {};

export default function SendFeedback({ icon }: { icon: React.ReactNode }) {
  const [refused, setRefused] = useState(false);
  if (useContext(ExpiredSession) && !refused) return null;
  return <FeedbackDialog icon={icon} refused={refused} setRefused={setRefused} />;
}

function FeedbackDialog({
  icon,
  refused,
  setRefused,
}: {
  icon: React.ReactNode;
  refused: boolean;
  setRefused: (value: boolean) => void;
}) {
  const router = useRouter();
  const denied = useWorkspaceDenial();
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const expired = useContext(ExpiredSession);
  const dialog = useRef<HTMLDialogElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  // Each controller identifies one request. A retry can use the same submission ID.
  const activeRequest = useRef<AbortController>(null);
  const submissionId = useRef<string>(null);
  const [result, setResult] = useState<FeedbackResult>({ kind: "idle" });
  const [sendEditsAsNew, setSendEditsAsNew] = useState(false);
  const [messageTooLong, setMessageTooLong] = useState(false);
  const [closedWithUnknownResult, setClosedWithUnknownResult] = useState(false);
  // A refusal belongs to the draft, even when the dialog closes or a retry fails.
  const [messageText, setMessageText] = useState("");
  useLeaveWarning(!!messageText, { feedback: true });
  const [open, setOpen] = useState(false);
  const message = useRef<HTMLTextAreaElement>(null);
  const recovery = useRecovery(refused && open, message);
  const showMessage = !refused || (open && recovery.show);
  const pending = result.kind === "pending";

  useEffect(() => {
    return () => {
      const request = activeRequest.current;
      activeRequest.current = null;
      request?.abort();
    };
  }, []);

  useEffect(() => {
    if (result.kind === "idle" || result.kind === "pending" || !dialog.current?.open) return;
    if (document.activeElement?.matches("input, select, textarea")) return;
    notice.current?.focus();
  }, [result]);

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
    const unknown = request !== null || result.kind === "unknown";
    setClosedWithUnknownResult(unknown);
    if (unknown) {
      setResult({ kind: "unknown" });
    } else if (result.kind !== "mismatch") {
      setResult({ kind: "idle" });
    }
    setOpen(false);
    dialog.current?.close();
    const menu = document.getElementById("open-menu");
    const trigger = expired
      ? document.getElementById("feedback-trigger")
      : menu?.offsetWidth
        ? menu
        : document.getElementById("menu-get-started");
    trigger?.focus({ preventScroll: true });
    if (result.kind === "sent" && refused) {
      setRefused(false);
      document.getElementById("session-expired-notice")?.focus();
    }
    if (request) refreshFirstPage();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeRequest.current || !showMessage) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const category = data.get("category");
    const message = data.get("message");
    if (
      typeof message !== "string" ||
      Array.from(message.trim()).length > MAX_FEEDBACK_MESSAGE_LENGTH
    ) {
      return;
    }
    const pagePath = data.has("includePath") ? window.location.pathname : undefined;
    if (pagePath && pagePath.length > MAX_FEEDBACK_PATH_LENGTH) {
      setResult({
        kind: "error",
        message: "The page path is too long. Clear Include current page path and try again.",
      });
      return;
    }
    const controller = new AbortController();
    submissionId.current ??= crypto.randomUUID();
    activeRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), requestTimeoutMs);
    setResult({ kind: "pending" });
    try {
      const response = await apiFetch("/api/v1/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        referrerPolicy: "origin",
        signal: controller.signal,
        body: JSON.stringify({
          category,
          message,
          pagePath,
          submissionId: submissionId.current,
        }),
      });
      if (await denied(response, controller.signal)) return;
      const replay: { data: { message: string; category: string } } | undefined =
        response.status === 200 ? await response.json() : undefined;
      if (!replay && !response.bodyUsed) await response.text();
      if (activeRequest.current !== controller) return;
      if (response.ok) {
        if (
          replay &&
          (replay.data.message !== message.trim() || replay.data.category !== category)
        ) {
          submissionId.current = crypto.randomUUID();
          setSendEditsAsNew(true);
          setResult({ kind: "mismatch" });
        } else {
          form.reset();
          setMessageText("");
          submissionId.current = null;
          setSendEditsAsNew(false);
          setResult({ kind: "sent" });
        }
        refreshFirstPage();
      } else if (response.status === 401) {
        if (shouldRedirectOnExpiry()) return changeDocument("replace", "/sign-in");
        setRefused(true);
        setResult({
          kind: "error",
          message:
            "Your session ended. Copy your message before you close this dialog and sign in again.",
        });
      } else if (response.status === 429) {
        setResult({
          kind: "error",
          message: "You sent too much feedback. Try again in the next minute.",
        });
      } else if (response.status === 400) {
        setResult({ kind: "error", message: "Enter a message and check the category." });
      } else {
        setResult({ kind: "unknown" });
        refreshFirstPage();
      }
    } catch {
      if (activeRequest.current === controller) {
        setResult({ kind: "unknown" });
        refreshFirstPage();
      }
    } finally {
      window.clearTimeout(timeout);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
      }
    }
  }

  const trigger = (
    <button
      id="feedback-trigger"
      type="button"
      disabled={!ready}
      onClick={() => {
        const slot = document.getElementById("feedback-slot");
        slot?.closest("details")?.removeAttribute("open");
        document.getElementById("server-menu")?.hidePopover?.();
        setOpen(true);
        dialog.current?.showModal();
        if (closedWithUnknownResult) notice.current?.focus();
        setClosedWithUnknownResult(false);
      }}
      className="flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-2 text-sm enabled:hover:bg-muted disabled:invisible"
    >
      {icon}
      <span>Send feedback</span>
    </button>
  );
  const slot = ready && !expired ? document.getElementById("feedback-slot") : null;
  return (
    <>
      {slot ? createPortal(trigger, slot) : expired ? trigger : null}
      {closedWithUnknownResult && (
        <p role="alert" className="w-full text-sm text-destructive">
          {unknownResultWarning}
        </p>
      )}
      <Dialog
        ref={dialog}
        aria-labelledby="feedback-dialog-heading"

        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
      >
        <h2 id="feedback-dialog-heading" className="mb-4 text-lg font-semibold">
          Send feedback
        </h2>
        {result.kind === "sent" ? (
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
              <Select
                id="feedback-category"
                name="category"

                defaultValue="BUG"
                disabled={pending}
              >
                {FEEDBACK_CATEGORIES.map((value) => (
                  <option key={value} value={value}>
                    {categories[value]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="feedback-message">Message</Label>
              {recovery.retry}
              <textarea
                ref={message}
                hidden={!showMessage}
                value={showMessage ? messageText : ""}
                id="feedback-message"
                name="message"
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setMessageText(value);
                  setMessageTooLong(Array.from(value.trim()).length > MAX_FEEDBACK_MESSAGE_LENGTH);
                  if (value === "") {
                    setRefused(false);
                    submissionId.current = null;
                    setSendEditsAsNew(false);
                    if (result.kind === "mismatch") setResult({ kind: "idle" });
                  }
                }}
                required
                readOnly={pending}
                rows={5}
                aria-invalid={messageTooLong || undefined}
                aria-describedby={
                  messageTooLong
                    ? "feedback-message-hint feedback-message-length-error"
                    : "feedback-message-hint"
                }
                className="w-full rounded-md border border-input bg-background p-2"
              />
              <div>
                <p id="feedback-message-hint" className="text-sm text-muted-foreground">
                  Use up to {MAX_FEEDBACK_MESSAGE_LENGTH} characters. Keep passwords and other
                  private data out of your message.
                </p>
                <p
                  id="feedback-message-length-error"
                  aria-live="assertive"
                  className="text-sm text-destructive"
                >
                  {messageTooLong &&
                    `Use no more than ${MAX_FEEDBACK_MESSAGE_LENGTH} characters in the message.`}
                </p>
              </div>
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
            {result.kind === "mismatch" && (
              <div>
                <p ref={notice} tabIndex={-1} role="status">
                  The earlier version was already saved. This retry did not send your edits.
                </p>
                {myFeedbackNewTab}
              </div>
            )}
            {(result.kind === "error" || result.kind === "unknown") && (
              <p ref={notice} tabIndex={-1} role="alert" className="text-destructive">
                {result.kind === "unknown" ? unknownResultWarning : result.message}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!showMessage || pending || messageTooLong}>
                {pending ? "Sending…" : sendEditsAsNew ? "Send edits as new feedback" : "Send"}
              </Button>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
