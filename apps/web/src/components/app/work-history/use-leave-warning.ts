import { useLayoutEffect } from "react";

let unsaved = 0;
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

export function useLeaveWarning(edited: boolean) {
  useLayoutEffect(() => {
    if (!edited) return;
    if (++unsaved === 1) window.addEventListener("beforeunload", warn);
    return () => {
      if (--unsaved === 0) {
        window.removeEventListener("beforeunload", warn);
        for (const close of cleared) close();
      }
    };
  }, [edited]);

  return reload;
}
