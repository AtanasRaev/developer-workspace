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
      className="my-4 text-sm"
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
      <div className="mt-1 grid max-h-[50dvh] gap-1 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-2 shadow-lg">
        {children}
      </div>
    </details>
  );
}
