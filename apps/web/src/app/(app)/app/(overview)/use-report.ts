import { useCallback, useRef } from "react";

// The report can disappear while a stop invalidates the old totals. Keep only
// the open and focused controls, scoped to the selected day or month.
export function useReport() {
  const open = useRef(new Set<string>());
  const focus = useRef<string | undefined>(undefined);
  return useCallback((root: HTMLDivElement | null) => {
    if (!root) return;
    const heading = root.closest("section")?.querySelector("h2");
    const rows = root.querySelectorAll<HTMLElement>("[data-row]");
    for (const row of rows) {
      const key = row.dataset.row!;
      if (open.current.has(key) && row.parentElement instanceof HTMLDetailsElement)
        row.parentElement.open = true;
      // Blocks moves focus to the heading while the control is absent.
      if (key === focus.current && document.activeElement === heading) row.focus();
    }
    focus.current = undefined;
    open.current.clear();
    return () => {
      for (const row of root.querySelectorAll<HTMLElement>("[data-row]")) {
        const key = row.dataset.row!;
        if (row === document.activeElement) focus.current = key;
        if (row.parentElement instanceof HTMLDetailsElement && row.parentElement.open)
          open.current.add(key);
      }
    };
  }, []);
}
