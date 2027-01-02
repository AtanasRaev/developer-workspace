"use client";
import { type ReactNode, useEffect, useEffectEvent, useRef } from "react";

// A native disclosure keeps links in the normal Tab order.
export function Menu({
  summary,
  onToggle,
  label = "Workspace choices",
  children,
}: {
  summary: ReactNode;
  label?: string;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const lastPress = useRef<{ link: Element; time: number } | null>(null);
  const restore = useEffectEvent(() => {
    // The native disclosure can open before hydration.
    if (menu.current?.open) onToggle?.(true);
  });
  useEffect(() => {
    restore();
    const element = menu.current!;
    const events = new AbortController();
    const { signal } = events;
    const options = { capture: true, passive: true, signal };
    function dismiss(event: Event) {
      if (!element.contains(event.target as Node)) element.open = false;
    }
    document.addEventListener("focusin", dismiss, options);
    if (!element.parentElement?.classList.contains("sidebar-content"))
      document.addEventListener("pointerdown", dismiss, options);
    // Chromium can send a tap to a different control after the list changes.
    const controls = "a,button,summary";
    function start(event: TouchEvent) {
      for (const { target, identifier, clientX, clientY } of event.changedTouches) {
        const origin = target as HTMLElement;
        const control = origin.closest(controls);
        // Chromium can assign a touch in a gap to a nearby link.
        const blocked =
          control?.ariaDisabled === "true" ||
          document.elementFromPoint(clientX, clientY)?.closest(controls) !== control;
        function finish(end: TouchEvent) {
          const touch = Array.from(end.changedTouches).find((t) => t.identifier === identifier);
          if (!touch) return;
          origin.removeEventListener("touchend", finish);
          origin.removeEventListener("touchcancel", finish);
          if (end.type === "touchcancel") return;
          const hit = document.elementFromPoint(touch.clientX, touch.clientY);
          if (blocked || hit?.closest(controls) !== control) end.preventDefault();
        }
        origin.addEventListener("touchend", finish, { signal });
        origin.addEventListener("touchcancel", finish, { passive: true, signal });
      }
    }
    element.addEventListener("touchstart", start, options);
    return () => events.abort();
  }, []);
  return (
    <details
      ref={menu}
      onToggle={({ currentTarget }) => {
        onToggle?.(currentTarget.open);
        // A fixed phone menu can cover the summary that opened it.
        if (currentTarget.open && currentTarget.querySelector("summary:focus-visible")) {
          const list = currentTarget.querySelector<HTMLElement>(".menu-list")!;
          if (getComputedStyle(list).position === "fixed" && matchMedia("(width < 64rem)").matches)
            list.focus({ preventScroll: true });
        }
      }}
      className="workspace-menu relative my-4 text-sm"
      onAuxClick={(event) => {
        if (
          event.currentTarget.open &&
          (event.button === 1 || event.button === 2) &&
          event.target instanceof HTMLElement &&
          event.target.matches("summary")
        ) {
          event.currentTarget.open = false;
          event.target.focus();
        }
      }}
      onClick={(event) => {
        if (event.defaultPrevented || !(event.target instanceof Element)) return;
        const link = event.target.closest("a[href]");
        if (!link) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
          event.currentTarget.open = false;
          return;
        }
        if (!event.detail) {
          // Keep the opener available if the user cancels the document change.
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus({ preventScroll: true });
          return;
        }
        // Keep the list and the narrow popover over the page until pagehide.
        // Otherwise a second tap can follow a different link behind this one.
        event.stopPropagation();
        const previous = lastPress.current;
        if (previous?.link === link && event.timeStamp - previous.time < 500) {
          event.preventDefault();
          return;
        }
        lastPress.current = { link, time: event.timeStamp };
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
      <div
        className={label === "Workspace choices" ? "menu-list workspace-list" : "menu-list"}
        role="group"
        aria-label={label}
        tabIndex={-1}
      >
        {children}
      </div>
    </details>
  );
}
