"use client";

import { useEffect } from "react";

// The stream can insert a heading in a hidden container before it shows the page.
function focusHeading(id: string) {
  const events = new AbortController();
  const observer = new MutationObserver(move);
  function cancel() {
    observer.disconnect();
    events.abort();
  }
  function move() {
    const heading = document.getElementById(id);
    if (!heading && document.getElementById("main-content")) return cancel();
    if (!heading?.offsetHeight || getComputedStyle(heading).visibility !== "visible") return;
    cancel();
    heading.focus({ preventScroll: true });
    heading.scrollIntoView();
  }
  for (const type of ["focusin", "pointerdown", "keydown", "wheel", "popstate", "pagehide"])
    window.addEventListener(type, cancel, { capture: true, signal: events.signal });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ["hidden", "style", "class"],
  });
  move();
  return cancel;
}

export function OverviewFocus() {
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const values = new URLSearchParams(location.search).getAll("help");
    const id = values[0];
    if (values.length === 1 && (id === "team-workspaces" || id === "get-started"))
      return focusHeading(id);
  }, []);
  return null;
}
