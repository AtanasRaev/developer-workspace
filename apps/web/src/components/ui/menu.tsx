"use client";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";

// A native disclosure keeps links in the normal Tab order.
export function Menu({
  label,
  summary,
  onToggle,
  children,
}: {
  label: string;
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
    function dismiss(event: Event) {
      const element = menu.current;
      if (element?.open && event.target instanceof Node && !element.contains(event.target))
        element.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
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
      <summary
        aria-label={label}
        className="flex min-h-11 list-none items-center gap-2 rounded-lg border border-input bg-popover px-3 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden"
      >
        {summary}
      </summary>
      {/* On wide screens the layer is fixed beside the sidebar. */}
      <div className="absolute top-full right-0 left-10 z-20 mt-1 grid max-h-[min(50dvh,100dvh-9rem)] auto-rows-max gap-1 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-2 shadow-lg [overflow-anchor:none] lg:fixed lg:top-16 lg:right-auto lg:left-[var(--switch-left,var(--spacing-sidebar))] lg:max-h-[calc(100dvh-5rem)] lg:w-72">
        {children}
      </div>
    </details>
  );
}
