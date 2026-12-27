"use client";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";

// A native disclosure keeps links in the normal Tab order.
export function Menu({
  summary,
  onToggle,
  children,
}: {
  summary: ReactNode;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const restore = useEffectEvent(() => {
    // The native disclosure can open before hydration.
    if (menu.current?.open) onToggle(true);
  });
  useEffect(() => {
    restore();
    const element = menu.current!;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    // A disabled control cannot start an action, even if it becomes enabled.
    const presses = new Map<number, Element | null>();
    let last: number;
    function control(event: MouseEvent) {
      return (event.target as Element).closest?.("a,button,summary");
    }
    function dismiss(event: Event) {
      if (!element.contains(event.target as Node)) element.open = false;
    }
    document.addEventListener("focusin", dismiss, options);
    document.addEventListener(
      "pointerdown",
      (event) => {
        dismiss(event);
        last = event.pointerId;
        presses.delete(last);
        const start = control(event);
        if (start && element.contains(start))
          presses.set(last, start.getAttribute("aria-disabled") === "true" ? null : start);
      },
      options,
    );
    document.addEventListener("pointercancel", (event) => presses.delete(event.pointerId), options);
    // A touch can produce a click on a different control after the disclosure closes.
    function activate(event: PointerEvent) {
      if (!event.detail) return;
      const id = event.pointerId ?? last;
      const start = presses.get(id);
      if (presses.delete(id) && (!start || start !== control(event))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    document.addEventListener("click", activate, options);
    document.addEventListener("auxclick", activate, options);
    return () => events.abort();
  }, []);
  return (
    <details
      ref={menu}
      onToggle={(event) => onToggle(event.currentTarget.open)}
      className="relative my-4 text-sm"
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("a[href]") &&
          !event.defaultPrevented
        )
          event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.preventDefault();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      {summary}
      {/* On wide screens the layer is fixed beside the sidebar. */}
      <div className="workspace-list">{children}</div>
    </details>
  );
}
