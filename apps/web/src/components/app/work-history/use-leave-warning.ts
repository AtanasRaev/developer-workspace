import { useLayoutEffect } from "react";

const entries = new Set<{ warning: string }>();
const listeners = new Set<() => void>();

export function signOutWarnings() {
  return [...new Set(Array.from(entries, (entry) => entry.warning))];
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

function reload() {
  window.removeEventListener("beforeunload", warn);
  location.reload();
}

export function useLeaveWarning(edited: boolean, warning = "Unsaved entries will be lost.") {
  useLayoutEffect(() => {
    if (!edited) return;
    const entry = { warning };
    entries.add(entry);
    if (entries.size === 1) window.addEventListener("beforeunload", warn);
    for (const update of listeners) update();
    return () => {
      entries.delete(entry);
      if (!entries.size) window.removeEventListener("beforeunload", warn);
      for (const update of listeners) update();
    };
  }, [edited, warning]);

  return reload;
}
