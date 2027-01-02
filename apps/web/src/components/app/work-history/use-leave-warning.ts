import { useCallback, useId, useLayoutEffect } from "react";

const entries = new Map<string, "form" | "feedback">();
const listeners = new Set<() => void>();

export function hasLeaveWarnings() {
  return entries.size > 0;
}

export function onWarningsChanged(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

export function clearLeaveWarnings() {
  entries.clear();
  window.removeEventListener("beforeunload", warn);
  for (const update of listeners) update();
}

export const UNKNOWN_RESULT = "The change may already be saved.";

export const LEAVE_WARNING = "Anything that is not saved yet will be lost.";

export function confirmDiscard(question = "Discard?") {
  return window.confirm(LEAVE_WARNING + " " + question);
}

// The browser can dispatch beforeunload in a later task. If the document stays
// open, restore the warning on the next interaction or after one second.
let resumeWarnings: (() => void) | undefined;

function pauseWarnings() {
  const controller = new AbortController();
  const resume = () => {
    controller.abort();
    window.clearTimeout(timer);
    resumeWarnings = undefined;
    if (entries.size) window.addEventListener("beforeunload", warn);
  };
  const timer = window.setTimeout(resume, 1000);
  for (const event of ["keydown", "pointerdown", "input"]) {
    window.addEventListener(event, resume, { capture: true, signal: controller.signal });
  }
  resumeWarnings = resume;
  window.removeEventListener("beforeunload", warn);
}

export function changeDocument(
  ...[action, target]: ["assign" | "replace", string | URL] | ["reload", owner?: string]
) {
  // A form can reload its own values. Other form drafts still need a question.
  const owner = action === "reload" ? target : undefined;
  const protect = [...entries].some(([id, kind]) => kind === "form" && id !== owner);
  resumeWarnings?.();
  if (!protect && entries.size) pauseWarnings();
  if (action === "reload") location.reload();
  else if (action === "replace") location.replace(target);
  else location.assign(target);
}

export function useLeaveWarning(edited: boolean, { feedback = false } = {}) {
  const entry = useId();
  useLayoutEffect(() => {
    if (!edited) return;
    entries.set(entry, feedback ? "feedback" : "form");
    window.addEventListener("beforeunload", warn);
    for (const update of listeners) update();
    return () => {
      entries.delete(entry);
      if (!entries.size) window.removeEventListener("beforeunload", warn);
      for (const update of listeners) update();
    };
  }, [edited, entry, feedback]);

  return useCallback(() => changeDocument("reload", entry), [entry]);
}
