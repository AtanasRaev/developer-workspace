import { useCallback, useId, useLayoutEffect } from "react";

const entries = new Set<string>();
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

export function useLeaveWarning(edited: boolean) {
  const entry = useId();
  useLayoutEffect(() => {
    if (!edited) return;
    entries.add(entry);
    if (entries.size === 1) window.addEventListener("beforeunload", warn);
    for (const update of listeners) update();
    return () => {
      entries.delete(entry);
      if (!entries.size) window.removeEventListener("beforeunload", warn);
      for (const update of listeners) update();
    };
  }, [edited, entry]);

  return useCallback(() => {
    // A form can reload its own values. Other drafts still need a question.
    if (entries.size === 1 && entries.has(entry)) window.removeEventListener("beforeunload", warn);
    location.reload();
  }, [entry]);
}
