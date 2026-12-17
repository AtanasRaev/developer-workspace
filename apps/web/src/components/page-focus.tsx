"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export function SkipToMain() {
  return (
    <a
      href="#main-content"
      className="sr-only z-50 rounded-md bg-background px-4 py-2 text-foreground underline focus-visible:not-sr-only focus-visible:fixed focus-visible:top-3 focus-visible:left-3 print:hidden"
      onClick={(event) => {
        const main = document.getElementById("main-content");
        if (!main) return;
        // The verification and reset pages read their token from the URL fragment.
        event.preventDefault();
        main.scrollIntoView({ block: "start" });
        main.focus({ preventScroll: true });
      }}
    >
      Skip to main content
    </a>
  );
}

/** Move focus after client navigation. A document load uses the browser's normal focus order. */
export function PageFocus() {
  const pathname = usePathname();
  const previous = useRef(pathname);

  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;

    function focusPage() {
      if (window.location.hash) return true;
      const main = document.querySelector<HTMLElement>("#main-content");
      if (!main) return false;
      main.focus({ preventScroll: true });
      return true;
    }

    if (focusPage()) return;
    // A loading boundary can render before the new main landmark.
    const observer = new MutationObserver(() => {
      if (focusPage()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);

  return null;
}
