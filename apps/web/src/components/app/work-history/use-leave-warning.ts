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

export function changeDocument(
  ...[action, target]: ["assign" | "replace", string | URL] | ["reload", owner?: string]
) {
  // A form can reload its own values. Other form drafts still need a question.
  const owner = action === "reload" ? target : undefined;
  const protect = [...entries].some(([id, kind]) => kind === "form" && id !== owner);
  if (!protect) window.removeEventListener("beforeunload", warn);
  try {
    if (action === "reload") location.reload();
    else if (action === "replace") location.replace(target);
    else location.assign(target);
  } finally {
    // Keep the warning if the browser stays on this document.
    if (entries.size) window.addEventListener("beforeunload", warn);
  }
}

export function useLeaveWarning(edited: boolean, { feedback = false } = {}) {
  const entry = useId();
  useLayoutEffect(() => {
    if (!edited) return;
    entries.set(entry, feedback ? "feedback" : "form");
    if (entries.size === 1) window.addEventListener("beforeunload", warn);
    for (const update of listeners) update();
    return () => {
      entries.delete(entry);
      if (!entries.size) window.removeEventListener("beforeunload", warn);
      for (const update of listeners) update();
    };
  }, [edited, entry, feedback]);

  return useCallback(() => changeDocument("reload", entry), [entry]);
}
