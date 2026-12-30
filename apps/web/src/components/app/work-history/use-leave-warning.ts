import { useLayoutEffect } from "react";

let unsaved = 0;
const warnings = new Set<string>();

export function signOutWarning() {
  return warnings.values().next().value ?? "Unsaved entries will be lost.";
}
const cleared = new Set<() => void>();

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

export function hasUnsavedEntries() {
  return unsaved > 0;
}

export function onEntriesCleared(close: () => void) {
  cleared.add(close);
  return () => {
    cleared.delete(close);
  };
}

function reload() {
  window.removeEventListener("beforeunload", warn);
  location.reload();
}

export function useLeaveWarning(edited: boolean, warning?: string) {
  useLayoutEffect(() => {
    if (!edited) return;
    if (warning) warnings.add(warning);
    if (++unsaved === 1) window.addEventListener("beforeunload", warn);
    return () => {
      if (warning) warnings.delete(warning);
      if (--unsaved === 0) {
        window.removeEventListener("beforeunload", warn);
        for (const close of cleared) close();
      }
    };
  }, [edited, warning]);

  return reload;
}
